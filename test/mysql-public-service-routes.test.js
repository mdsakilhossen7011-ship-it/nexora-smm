"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlPublicServiceRoutes } = require("../server/mysql-public-service-routes");

function setup(responses) {
  const routes = new Map();
  const calls = [];
  const headers = {};
  const app = { get(path, handler) { routes.set(path, handler); } };
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      return responses.shift() || { rows: [], rowCount: 0 };
    }
  };
  registerMysqlPublicServiceRoutes(app, { pool, asyncRoute: handler => handler });
  const res = {
    body: null,
    set(name, value) { headers[name] = value; return this; },
    json(body) { this.body = body; return this; }
  };
  return { routes, calls, headers, res };
}

test("service catalog preserves BDT pricing until dual-write mode", async () => {
  const service = {
    id: "s1", category: "instagram", name: "Followers", price_per_1000_minor: "500",
    price_usd_minor: "400", provider_refill: 1, provider_cancel: 0
  };
  const { routes, calls, headers, res } = setup([
    { rows: [{ migration_state: "prepared" }], rowCount: 1 },
    { rows: [service], rowCount: 1 }
  ]);
  await routes.get("/api/services")({}, res, error => { throw error; });
  assert.equal(res.body.services[0].price_per_1000_minor, "500");
  assert.equal(res.body.services[0].price_currency, "BDT");
  assert.equal(res.body.services[0].provider_refill, true);
  assert.equal(res.body.services[0].provider_cancel, false);
  assert.equal(headers["Cache-Control"], "no-store");
  assert.match(calls[1].sql, /WHERE enabled=TRUE/);
  assert.doesNotMatch(calls[1].sql, /\$1/);
});

test("dual-write catalog uses USD prices but keeps Free Fire in BDT", async () => {
  const services = [
    { id: "s1", category: "instagram", price_per_1000_minor: "500", price_usd_minor: "400" },
    { id: "s2", category: "free_fire", price_per_1000_minor: "700", price_usd_minor: "600" }
  ];
  const { routes, res } = setup([
    { rows: [{ migration_state: "dual_write" }], rowCount: 1 },
    { rows: services, rowCount: 2 }
  ]);
  await routes.get("/api/services")({}, res, error => { throw error; });
  assert.deepEqual(res.body.services.map(x => [x.price_per_1000_minor, x.price_currency]), [["400", "USD"], ["700", "BDT"]]);
});

test("recent completed Free Fire orders are capped and return cache headers", async () => {
  const createdAt = new Date(Date.now() - 120000);
  const { routes, calls, headers, res } = setup([
    { rows: [{ service_name: "Diamond Pack", created_at: createdAt }], rowCount: 1 }
  ]);
  await routes.get("/api/public/recent-orders")({}, res, error => { throw error; });
  assert.equal(res.body.orders[0].service_name, "Diamond Pack");
  assert.match(res.body.orders[0].time_label, /min ago$/);
  assert.equal(headers["Cache-Control"], "public, max-age=30");
  assert.match(calls[0].sql, /INTERVAL 24 HOUR/);
  assert.match(calls[0].sql, /LIMIT 8/);
});
