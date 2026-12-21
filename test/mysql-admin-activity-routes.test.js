"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlAdminActivityRoutes } = require("../server/mysql-admin-activity-routes");

function setup(pool) {
  const routes = new Map();
  const app = { get(path, ...handlers) { routes.set("GET " + path, handlers); } };
  const pass = (_req, _res, next) => next();
  registerMysqlAdminActivityRoutes(app, { pool, requireAuth: pass, requireAdmin: pass });
  return routes;
}
function response() {
  return {
    headers: {}, body: null,
    set(name, value) { this.headers[name] = value; return this; },
    json(body) { this.body = body; return this; }
  };
}

test("admin activity route registers", () => {
  const routes = setup({ async query() { return { rows: [], rowCount: 0 }; } });
  assert.ok(routes.has("GET /api/admin/activity"));
});

test("activity search is parameterized, bounded and disables caching", async () => {
  let call;
  const pool = { async query(sql, params) {
    call = { sql, params };
    return { rows: [{ id: "log-1", action: "customer_api_key_created" }], rowCount: 1 };
  }};
  const handler = setup(pool).get("GET /api/admin/activity").at(-1);
  const res = response();
  await handler({ query: { search: " sakil ", action: "created" } }, res, error => { throw error; });
  assert.match(call.sql, /LEFT JOIN users/);
  assert.match(call.sql, /LIMIT 200/);
  assert.deepEqual(call.params, ["%sakil%", "%sakil%", "%sakil%", "%sakil%", "%sakil%", "%sakil%", "%created%", "%created%"]);
  assert.equal(res.body.logs.length, 1);
  assert.equal(res.headers["Cache-Control"], "no-store");
});

test("empty activity filters become NULL parameters", async () => {
  let params;
  const pool = { async query(_sql, values) { params = values; return { rows: [], rowCount: 0 }; } };
  const handler = setup(pool).get("GET /api/admin/activity").at(-1);
  await handler({ query: {} }, response(), error => { throw error; });
  assert.deepEqual(params, [null, null, null, null, null, null, null, null]);
});
