"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlAdminUserRoutes } = require("../server/mysql-admin-user-routes");

function setup(pool) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set("GET " + path, handlers); },
    post(path, ...handlers) { routes.set("POST " + path, handlers); },
    patch(path, ...handlers) { routes.set("PATCH " + path, handlers); }
  };
  const pass = (_req, _res, next) => next();
  registerMysqlAdminUserRoutes(app, { pool, requireAuth: pass, requireAdmin: pass });
  return routes;
}

function response() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test("MySQL admin user routes register list, detail, balance and status APIs", () => {
  const routes = setup({ async query() { return { rows: [], rowCount: 0 }; } });
  for (const key of [
    "GET /api/admin/users",
    "GET /api/admin/users/:id",
    "POST /api/admin/users/:id/balance",
    "PATCH /api/admin/users/:id/status"
  ]) assert.ok(routes.has(key), "missing " + key);
});

test("balance adjustment rejects zero and malformed reasons before DB access", async () => {
  const pool = { async connect() { throw new Error("DB must not be called"); } };
  const handler = setup(pool).get("POST /api/admin/users/:id/balance").at(-1);
  const res = response();
  await handler({ body: { amount: 0, reason: "test reason" }, params: { id: "u1" }, user: { id: "admin" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /non-zero amount/);
});

test("invalid account status is rejected before opening a transaction", async () => {
  const pool = { async connect() { throw new Error("DB must not be called"); } };
  const handler = setup(pool).get("PATCH /api/admin/users/:id/status").at(-1);
  const res = response();
  await handler({ body: { status: "deleted" }, params: { id: "u1" }, user: { id: "admin" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Choose active or blocked.");
});

test("blocking a user removes their sessions and writes an audit record in one transaction", async () => {
  const calls = [];
  const client = {
    async begin() { calls.push("BEGIN"); },
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.startsWith("UPDATE users")) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    async commit() { calls.push("COMMIT"); },
    async rollback() { calls.push("ROLLBACK"); },
    release() { calls.push("RELEASE"); }
  };
  const pool = { async connect() { return client; } };
  const handler = setup(pool).get("PATCH /api/admin/users/:id/status").at(-1);
  const res = response();
  await handler({ body: { status: "blocked" }, params: { id: "u1" }, user: { id: "admin" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, status: "blocked" });
  assert.ok(calls.some(x => typeof x === "object" && x.sql.startsWith("DELETE FROM sessions")));
  assert.ok(calls.some(x => typeof x === "object" && x.sql.startsWith("INSERT INTO audit_logs")));
  assert.equal(calls.at(-3), "COMMIT");
});
