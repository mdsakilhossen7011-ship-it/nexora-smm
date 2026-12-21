"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlProfileRealAdsRoutes } = require("../server/mysql-profile-realads-routes");
const { registerMysqlAuthRoutes } = require("../server/mysql-auth-routes");
const { z } = require("zod");

function setup(pool) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set("GET " + path, handlers); },
    post(path, ...handlers) { routes.set("POST " + path, handlers); },
    patch(path, ...handlers) { routes.set("PATCH " + path, handlers); }
  };
  const pass = (_req, _res, next) => next();
  const testPool = { ...pool, connect: pool.connect || (async () => { throw new Error("Unexpected database connection"); }) };
  registerMysqlAuthRoutes(app, {
    pool: testPool,
    z,
    bcrypt: {},
    newToken: () => "test-session-token",
    hashToken: token => token,
    cookieOptions: {},
    auth: { createRequireAuth: () => pass, extractSessionToken: () => null }
  });
  registerMysqlProfileRealAdsRoutes(app, { pool: testPool, requireAuth: pass, requireAdmin: pass });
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

test("registers profile, customer Real Ads, and admin Real Ads endpoints", () => {
  const routes = setup({ async query() { return { rows: [], rowCount: 0 }; }, async connect() {} });
  for (const key of [
    "GET /api/me", "PATCH /api/me", "POST /api/real-ads/orders",
    "GET /api/real-ads/orders", "GET /api/admin/real-ads/orders",
    "PATCH /api/admin/real-ads/orders/:id"
  ]) assert.ok(routes.has(key), "missing " + key);
});

test("profile reads wallet and completed-order data for the authenticated user", async () => {
  const pool = { async query(sql, params) {
    assert.match(sql, /FROM users u JOIN wallet_accounts/);
    assert.deepEqual(params, ["u-1"]);
    return { rows: [{ id: "u-1", full_name: "Test User", balance_minor: "1234" }], rowCount: 1 };
  }};
  const handler = setup(pool).get("GET /api/me").at(-1);
  const res = response();
  await handler({ user: { id: "u-1" } }, res, error => { throw error; });
  assert.equal(res.body.user.balance_minor, "1234");
  assert.equal(res.headers["Cache-Control"], "no-store");
});

test("profile update validates input and updates only the signed-in account", async () => {
  const calls = [];
  const pool = { async query(sql, params) {
    calls.push({ sql, params });
    if (sql.startsWith("UPDATE")) return { rows: [], rowCount: 1 };
    return { rows: [{ id: "u-1", full_name: "Updated User" }], rowCount: 1 };
  }};
  const handler = setup(pool).get("PATCH /api/me").at(-1);
  const res = response();
  await handler({ user: { id: "u-1" }, body: { fullName: "Updated User", phone: "" } }, res, error => { throw error; });
  assert.deepEqual(calls[0].params, ["Updated User", null, "u-1"]);
  assert.equal(res.body.user.full_name, "Updated User");
});

test("Real Ads accepts only secure Facebook URLs and does not touch wallet", async () => {
  const calls = [];
  const pool = { async query(sql, params) {
    calls.push({ sql, params });
    if (sql.startsWith("INSERT")) return { rows: [], rowCount: 1 };
    return { rows: [{ id: params[0], status: "pending" }], rowCount: 1 };
  }};
  const handler = setup(pool).get("POST /api/real-ads/orders").at(-1);
  const invalid = response();
  await handler({ user: { id: "u-1" }, body: { videoUrl: "https://example.com/video", budgetBdt: 500 } }, invalid, error => { throw error; });
  assert.equal(invalid.statusCode, 400);
  const valid = response();
  await handler({ user: { id: "u-1" }, body: { videoUrl: "https://www.facebook.com/watch?v=123", budgetBdt: 500, note: "test" } }, valid, error => { throw error; });
  assert.equal(valid.statusCode, 201);
  assert.match(calls[0].sql, /^INSERT INTO real_ads_orders/);
  assert.equal(calls.length, 2);
  assert.equal(calls.some(x => /wallet_accounts|wallet_ledger/.test(x.sql)), false);
});

test("admin Real Ads status changes are transactional and audited", async () => {
  const calls = [];
  const client = {
    async begin() { calls.push("BEGIN"); },
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.startsWith("UPDATE")) return { rows: [], rowCount: 1 };
      if (sql.startsWith("SELECT")) return { rows: [{ id: "ad-1", status: "approved" }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    async commit() { calls.push("COMMIT"); },
    async rollback() { calls.push("ROLLBACK"); },
    release() { calls.push("RELEASE"); }
  };
  const handler = setup({ async query() {}, async connect() { return client; } }).get("PATCH /api/admin/real-ads/orders/:id").at(-1);
  const res = response();
  await handler({ user: { id: "admin-1" }, params: { id: "ad-1" }, body: { status: "approved", adminNote: "Reviewed" } }, res, error => { throw error; });
  assert.equal(res.body.order.status, "approved");
  assert.ok(calls.some(x => typeof x === "object" && x.sql.startsWith("INSERT INTO audit_logs")));
  assert.ok(calls.includes("COMMIT"));
  assert.equal(calls.includes("ROLLBACK"), false);
});
