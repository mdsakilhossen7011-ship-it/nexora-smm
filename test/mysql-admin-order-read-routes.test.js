"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlAdminOrderReadRoutes } = require("../server/mysql-admin-order-read-routes");

function setup(pool) {
  const routes = new Map();
  const app = { get(path, ...handlers) { routes.set("GET " + path, handlers); } };
  const pass = (_req, _res, next) => next();
  registerMysqlAdminOrderReadRoutes(app, { pool, requireAuth: pass, requireAdmin: pass });
  return routes;
}
function response() {
  return {
    statusCode: 200, headers: {}, body: null,
    status(code) { this.statusCode = code; return this; },
    set(name, value) { this.headers[name] = value; return this; },
    json(body) { this.body = body; return this; }
  };
}

test("registers admin order list and detail endpoints", () => {
  const routes = setup({ async query() { return { rows: [], rowCount: 0 }; } });
  assert.ok(routes.has("GET /api/admin/orders"));
  assert.ok(routes.has("GET /api/admin/orders/:id"));
});

test("admin order list applies status and search filters with bounded results", async () => {
  const pool = { async query(sql, params) {
    assert.match(sql, /LIMIT 200/);
    assert.match(sql, /CAST\(o\.id AS CHAR\)/);
    assert.deepEqual(params, ["processing", "processing", "%alice%", "%alice%", "%alice%", "%alice%", "%alice%", "%alice%"]);
    return { rows: [{ id: "order-1", status: "processing" }], rowCount: 1 };
  }};
  const handler = setup(pool).get("GET /api/admin/orders").at(-1);
  const res = response();
  await handler({ query: { status: "processing", search: "alice" } }, res, error => { throw error; });
  assert.equal(res.body.orders[0].id, "order-1");
  assert.equal(res.headers["Cache-Control"], "no-store");
});

test("admin order detail returns 404 for unknown orders", async () => {
  const pool = { async query(_sql, params) {
    assert.deepEqual(params, ["missing"]);
    return { rows: [], rowCount: 0 };
  }};
  const handler = setup(pool).get("GET /api/admin/orders/:id").at(-1);
  const res = response();
  await handler({ params: { id: "missing" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.error, "Order not found.");
});
