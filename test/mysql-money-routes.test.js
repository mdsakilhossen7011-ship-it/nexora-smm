"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlMoneyRoutes } = require("../server/mysql-money-routes");

function setup(pool) {
  const routes = new Map();
  const app = {
    post(path, ...handlers) { routes.set("POST " + path, handlers); },
    get(path, ...handlers) { routes.set("GET " + path, handlers); },
    put(path, ...handlers) { routes.set("PUT " + path, handlers); }
  };
  const pass = (_req, _res, next) => next();
  registerMysqlMoneyRoutes(app, { pool, requireAuth: pass, requireAdmin: pass });
  return routes;
}

function response() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    set(name, value) { this.headers[name] = value; return this; },
    json(body) { this.body = body; return this; }
  };
}

test("MySQL deposit route rejects fractional BDT mobile-wallet deposits before DB writes", async () => {
  const pool = { async query() { throw new Error("DB must not be called for invalid input"); } };
  const routes = setup(pool);
  const handler = routes.get("POST /api/money-requests/deposit").at(-1);
  const res = response();
  await handler({ body: {
    method: "bkash", amount: 100.5, trxId: "TXN-123456",
    accountNumber: "01700000000"
  }, user: { id: "user-1" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Mobile wallet deposits must be whole BDT amounts.");
});

test("MySQL withdrawal route validates payout method and Bangladesh mobile number", async () => {
  const pool = { async query() { throw new Error("DB must not be called for invalid input"); } };
  const routes = setup(pool);
  const handler = routes.get("POST /api/money-requests/withdraw").at(-1);
  const res = response();
  await handler({ body: {
    method: "bitcoin", amount: 100, accountNumber: "not-a-number"
  }, user: { id: "user-1" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Enter a valid withdrawal amount and payout number.");
});


test("MySQL deposit route rejects an invalid Bangladesh sender number", async () => {
  const pool = { async query() { throw new Error("DB must not be called for invalid input"); } };
  const routes = setup(pool);
  const handler = routes.get("POST /api/money-requests/deposit").at(-1);
  const res = response();
  await handler({ body: {
    method: "bkash", amount: 100, trxId: "TXN-123456",
    accountNumber: "0170000000X"
  }, user: { id: "user-1" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Enter a valid sender mobile number.");
});

test("MySQL route registration preserves all existing money API paths", () => {
  const routes = setup({ async query() { return { rows: [], rowCount: 0 }; } });
  for (const key of [
    "POST /api/money-requests/deposit",
    "POST /api/money-requests/withdraw",
    "POST /api/admin/money-requests/:id/review",
    "GET /api/public/money-limits",
    "GET /api/public/payment-settings",
    "GET /api/money-requests",
    "GET /api/wallet/ledger",
    "GET /api/admin/money-limits",
    "PUT /api/admin/money-limits",
    "GET /api/admin/payment-settings",
    "PUT /api/admin/payment-settings",
    "GET /api/admin/crypto-payment-settings",
    "PUT /api/admin/crypto-payment-settings"
  ]) assert.ok(routes.has(key), "missing route " + key);
});
