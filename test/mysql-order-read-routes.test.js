"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlOrderReadRoutes } = require("../server/mysql-order-read-routes");

function setup(responses) {
  const routes = new Map();
  const calls = [];
  const app = {
    get(path, ...handlers) { routes.set("GET " + path, handlers); },
    post(path, ...handlers) { routes.set("POST " + path, handlers); }
  };
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      return responses.shift() || { rows: [], rowCount: 0 };
    }
  };
  const supplierCalls = [];
  const syncCalls = [];
  registerMysqlOrderReadRoutes(app, {
    pool,
    requireAuth(_req, _res, next) { return next(); },
    asyncRoute: handler => handler,
    async smmCoderRequest(action, body) {
      supplierCalls.push({ action, body });
      if (action === "refill") return { refill: 987 };
      return [{ order: "provider-1", cancel: 1 }];
    },
    async syncSmmCoderOrder(id, userId) { syncCalls.push(["smmcoder", id, userId]); },
    async syncFFResellerOrder(id, userId) { syncCalls.push(["ffreseller", id, userId]); }
  });
  return { routes, calls, supplierCalls, syncCalls };
}

function response() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test("registers MySQL order list, refill and cancellation endpoints", () => {
  const { routes } = setup([]);
  for (const key of ["GET /api/orders", "POST /api/orders/:id/refill", "POST /api/orders/:id/cancel"]) {
    assert.equal(typeof routes.get(key)?.at(-1), "function", key);
  }
});

test("order listing refreshes supplier states then returns MySQL rows", async () => {
  const orderRows = [{ id: "o1", status: "processing", provider_refill: 1, provider_cancel: 0 }];
  const { routes, calls, syncCalls } = setup([
    { rows: [{ id: "o1" }, { id: "o2" }], rowCount: 2 },
    { rows: [{ provider_service_id: "smmcoder:123" }], rowCount: 1 },
    { rows: [{ provider_service_id: "ffreseller:456" }], rowCount: 1 },
    { rows: orderRows, rowCount: 1 }
  ]);
  const res = response();
  await routes.get("GET /api/orders").at(-1)({ user: { id: "user-1" } }, res, error => { throw error; });
  assert.deepEqual(syncCalls, [["smmcoder", "o1", "user-1"], ["ffreseller", "o2", "user-1"]]);
  assert.deepEqual(res.body, { orders: [{ ...orderRows[0], provider_refill: true, provider_cancel: false }] });
  assert.deepEqual(calls[0].params, ["user-1"]);
  assert.match(calls[0].sql, /WHERE o\.user_id=\?/);
  assert.deepEqual(calls[3].params, ["user-1"]);
  assert.doesNotMatch(calls[3].sql, /\$1/);
});

test("refill requires an eligible completed SMMCoder order", async () => {
  const { routes, supplierCalls } = setup([
    { rows: [{ id: "o1", provider_order_id: "provider-1", status: "completed", provider_service_id: "smmcoder:123", provider_refill: 1 }], rowCount: 1 }
  ]);
  const res = response();
  await routes.get("POST /api/orders/:id/refill").at(-1)({ params: { id: "o1" }, user: { id: "user-1" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.refill, 987);
  assert.deepEqual(supplierCalls, [{ action: "refill", body: { order: "provider-1" } }]);
});

test("cancel requires an eligible processing SMMCoder order", async () => {
  const { routes, supplierCalls } = setup([
    { rows: [{ id: "o1", provider_order_id: "provider-1", status: "processing", provider_service_id: "smmcoder:123", provider_cancel: 1 }], rowCount: 1 }
  ]);
  const res = response();
  await routes.get("POST /api/orders/:id/cancel").at(-1)({ params: { id: "o1" }, user: { id: "user-1" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.ok, true);
  assert.deepEqual(supplierCalls, [{ action: "cancel", body: { orders: "provider-1" } }]);
});
