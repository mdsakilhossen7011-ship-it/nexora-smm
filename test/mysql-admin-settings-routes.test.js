"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlAdminSettingsRoutes } = require("../server/mysql-admin-settings-routes");

function setup(pool) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set("GET " + path, handlers); },
    put(path, ...handlers) { routes.set("PUT " + path, handlers); }
  };
  const pass = (_req, _res, next) => next();
  registerMysqlAdminSettingsRoutes(app, { pool, requireAuth: pass, requireAdmin: pass });
  return routes;
}

function response() {
  return {
    statusCode: 200, body: null, headers: {},
    status(code) { this.statusCode = code; return this; },
    set(name, value) { this.headers[name] = value; return this; },
    json(body) { this.body = body; return this; }
  };
}

test("MySQL admin settings routes register maintenance, currency, platform currency and system APIs", () => {
  const routes = setup({ async query() { return { rows: [], rowCount: 0 }; } });
  for (const key of [
    "GET /api/admin/maintenance", "PUT /api/admin/maintenance",
    "GET /api/admin/currency", "PUT /api/admin/currency",
    "GET /api/platform-currency", "GET /api/admin/platform-currency", "PUT /api/admin/platform-currency",
    "GET /api/admin/system"
  ]) assert.ok(routes.has(key), "missing " + key);
});

test("maintenance enable requires a meaningful reason before database access", async () => {
  const pool = { async connect() { throw new Error("DB must not be called"); } };
  const handler = setup(pool).get("PUT /api/admin/maintenance").at(-1);
  const res = response();
  await handler({ body: { enabled: true, message: "no" }, user: { id: "admin" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /at least 5 characters/);
});

test("maintenance setting and audit entry are committed atomically", async () => {
  const calls = [];
  const client = {
    async begin() { calls.push("BEGIN"); },
    async query(sql, params) { calls.push({ sql, params }); return { rows: [], rowCount: 1 }; },
    async commit() { calls.push("COMMIT"); },
    async rollback() { calls.push("ROLLBACK"); },
    release() { calls.push("RELEASE"); }
  };
  const pool = { async connect() { return client; } };
  const handler = setup(pool).get("PUT /api/admin/maintenance").at(-1);
  const res = response();
  await handler({ body: { enabled: true, message: "Scheduled database maintenance" }, user: { id: "admin" } }, res, error => { throw error; });
  assert.deepEqual(res.body, { ok: true, enabled: true, message: "Scheduled database maintenance" });
  assert.ok(calls.some(x => typeof x === "object" && x.sql.startsWith("INSERT INTO site_settings")));
  assert.ok(calls.some(x => typeof x === "object" && x.sql.startsWith("INSERT INTO audit_logs")));
  assert.equal(calls.at(-2), "COMMIT");
});

test("invalid exchange rate is rejected before opening a transaction", async () => {
  const pool = { async connect() { throw new Error("DB must not be called"); } };
  const handler = setup(pool).get("PUT /api/admin/currency").at(-1);
  const res = response();
  await handler({ body: { usdToBdtRate: 0 }, user: { id: "admin" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /valid USD to BDT rate/);
});

test("public platform currency endpoint returns safe defaults before preparation", async () => {
  const pool = { async query() { const error = new Error("table missing"); error.code = "ER_NO_SUCH_TABLE"; throw error; } };
  const handler = setup(pool).get("GET /api/platform-currency").at(-1);
  const res = response();
  await handler({}, res, error => { throw error; });
  assert.deepEqual(res.body, { currency: {
    wallet_currency: "BDT", target_currency: "USD", usd_to_bdt_rate: 128,
    migration_state: "not_prepared", live: false
  }});
  assert.equal(res.headers["Cache-Control"], "no-store");
});

test("public platform currency endpoint returns prepared settings when available", async () => {
  const pool = { async query() { return { rows: [{
    wallet_currency: "BDT", target_currency: "USD", usd_to_bdt_rate: "130",
    migration_state: "prepared"
  }], rowCount: 1 }; } };
  const handler = setup(pool).get("GET /api/platform-currency").at(-1);
  const res = response();
  await handler({}, res, error => { throw error; });
  assert.deepEqual(res.body.currency, {
    wallet_currency: "BDT", target_currency: "USD", usd_to_bdt_rate: 130,
    migration_state: "prepared", live: false
  });
});
