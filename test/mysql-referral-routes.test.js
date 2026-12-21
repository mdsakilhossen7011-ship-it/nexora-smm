"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlReferralRoutes } = require("../server/mysql-referral-routes");

function setup({ responses = [] } = {}) {
  const routes = new Map();
  const calls = [];
  const app = {
    get(path, ...handlers) { routes.set("GET " + path, handlers[handlers.length - 1]); },
    patch(path, ...handlers) { routes.set("PATCH " + path, handlers[handlers.length - 1]); }
  };
  const client = {
    async begin() { calls.push({ sql: "BEGIN", params: [] }); },
    async commit() { calls.push({ sql: "COMMIT", params: [] }); },
    async rollback() { calls.push({ sql: "ROLLBACK", params: [] }); },
    release() { calls.push({ sql: "RELEASE", params: [] }); },
    async query(sql, params = []) {
      calls.push({ sql, params });
      return responses.shift() || { rows: [], rowCount: 0 };
    }
  };
  const pool = {
    async query(sql, params = []) { calls.push({ sql, params }); return responses.shift() || { rows: [], rowCount: 0 }; },
    async connect() { return client; }
  };
  registerMysqlReferralRoutes(app, { pool, asyncRoute: handler => handler });
  const res = {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  return { routes, calls, res };
}

test("registers user referral and admin growth endpoints", () => {
  const { routes } = setup();
  for (const route of [
    "GET /api/referrals/me", "GET /api/referrals/leaderboard",
    "GET /api/admin/growth", "PATCH /api/admin/growth/settings"
  ]) assert.equal(routes.has(route), true, route);
});

test("current referral endpoint is scoped to the authenticated user", async () => {
  const { routes, calls, res } = setup({ responses: [{ rows: [{ referral_code: "ABC", referred_count: 2 }], rowCount: 1 }] });
  await routes.get("GET /api/referrals/me")({ user: { id: "user-1" } }, res);
  assert.deepEqual(res.body, { referral_code: "ABC", referred_count: 2 });
  assert.deepEqual(calls[0].params, ["user-1"]);
});

test("leaderboard returns only users with referrals and caps at ten", async () => {
  const { routes, calls, res } = setup({ responses: [{ rows: [{ username: "top", referrals: 4 }], rowCount: 1 }] });
  await routes.get("GET /api/referrals/leaderboard")({}, res);
  assert.deepEqual(res.body.leaders, [{ username: "top", referrals: 4 }]);
  assert.match(calls[0].sql, /HAVING COUNT\(child\.id\)>0.*LIMIT 10/);
});

test("invalid growth commission is rejected before database writes", async () => {
  const { routes, calls, res } = setup();
  await routes.get("PATCH /api/admin/growth/settings")({
    body: { commissionPercent: 51, enabled: true }, user: { id: "admin-1" }
  }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test("growth commission upserts settings and writes an audit record", async () => {
  const { routes, calls, res } = setup({
    responses: [
      { rows: [], rowCount: 1 },
      { rows: [{ commission_percent: "7.50", enabled: true }], rowCount: 1 },
      { rows: [], rowCount: 1 }
    ]
  });
  await routes.get("PATCH /api/admin/growth/settings")({
    body: { commissionPercent: 7.5, enabled: true }, user: { id: "admin-1" }
  }, res);
  assert.equal(res.body.settings.commission_percent, "7.50");
  assert.match(calls.find(call => /ON DUPLICATE KEY UPDATE/.test(call.sql)).sql, /ON DUPLICATE KEY UPDATE/);
  assert.match(calls.find(call => /INSERT INTO audit_logs/.test(call.sql)).sql, /INSERT INTO audit_logs/);
  assert.equal(calls.at(-2).sql, "COMMIT");
  assert.equal(calls.at(-1).sql, "RELEASE");
});
