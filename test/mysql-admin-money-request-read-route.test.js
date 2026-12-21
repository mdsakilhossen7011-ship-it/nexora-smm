"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlAdminMoneyRequestReadRoute } = require("../server/mysql-admin-money-request-read-route");

test("registers admin money request list behind both auth guards", async () => {
  let route;
  const middleware = (_req, _res, next) => next();
  const app = { get(path, ...handlers) { route = { path, handlers }; } };
  const rows = [{ id: "r1", username: "customer", email: "customer@example.test" }];
  const calls = [];
  const pool = { async query(sql, params) { calls.push({ sql, params }); return { rows, rowCount: rows.length }; } };
  registerMysqlAdminMoneyRequestReadRoute(app, { pool, requireAuth: middleware, requireAdmin: middleware });
  assert.equal(route.path, "/api/admin/money-requests");
  assert.equal(route.handlers.length, 3);
  const handler = route.handlers[2];
  const response = { headers: {}, body: null, set(k,v) { this.headers[k]=v; return this; }, json(v) { this.body=v; return this; } };
  await handler({}, response, error => { throw error; });
  assert.deepEqual(response.body, { requests: rows });
  assert.equal(response.headers["Cache-Control"], "no-store");
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /ORDER BY m\.created_at DESC LIMIT 200/);
  assert.deepEqual(calls[0].params, []);
});
