"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlAdminCurrencyPreviewRoute } = require("../server/mysql-admin-currency-preview-route");

function setup(pool) {
  let route;
  const pass = (_req, _res, next) => next();
  const app = { get(path, ...handlers) { route = { path, handlers }; } };
  registerMysqlAdminCurrencyPreviewRoute(app, { pool, requireAuth: pass, requireAdmin: pass });
  return route;
}
function response() {
  return {
    statusCode: 200, body: null, headers: {},
    status(code) { this.statusCode = code; return this; },
    set(key, value) { this.headers[key] = value; return this; },
    json(value) { this.body = value; return this; }
  };
}

test("registers preview behind authentication and admin guards", () => {
  const route = setup({ async query() { return { rows: [], rowCount: 0 }; } });
  assert.equal(route.path, "/api/admin/platform-currency/preview");
  assert.equal(route.handlers.length, 3);
});

test("returns 503 when currency preparation is absent", async () => {
  const pool = { async query() { return { rows: [], rowCount: 0 }; } };
  const route = setup(pool), res = response();
  await route.handlers[2]({}, res, error => { throw error; });
  assert.equal(res.statusCode, 503);
  assert.match(res.body.error, /preparation migration/);
});

test("computes preview estimates and reports cutover blockers without writes", async () => {
  const calls = [];
  const rows = [
    [{ usd_to_bdt_rate: "128", wallet_currency: "BDT", target_currency: "USD", migration_state: "prepared" }],
    [{ accounts: 2, balance_bdt_minor: "12800", spent_bdt_minor: "6400" }],
    [{ accounts: 1, balance_bdt_minor: "6400" }],
    [{ total: 4, enabled: 3, unclassified_supplier_costs: 1, missing_usd_prices: 0, bdt_supplier_costs: 2, usd_supplier_costs: 1 }],
    [{ total: 5, unsettled: 2, processing: 1, pending: 1, other_unsettled: 0, historical_bdt_orders: 5 }],
    [{ pending_deposits: 1 }],
    [{ pending_withdrawals: 0 }]
  ];
  const pool = { async query(sql, params) {
    calls.push({ sql, params });
    return { rows: rows[calls.length - 1], rowCount: 1 };
  }};
  const route = setup(pool), res = response();
  await route.handlers[2]({}, res, error => { throw error; });
  assert.equal(calls.length, 7);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(res.body.wallets.balance_usd_minor_estimate, "100");
  assert.equal(res.body.wallets.total_spent_usd_minor_estimate, "50");
  assert.equal(res.body.commissions.balance_usd_minor_estimate, "50");
  assert.equal(res.body.blockers.unclassified_enabled_supplier_costs, 1);
  assert.equal(res.body.blockers.unsettled_orders, 2);
  assert.equal(res.body.blockers.pending_deposits, 1);
  assert.equal(res.body.cutover_ready, false);
  assert.ok(calls.every(call => !/^\\s*(INSERT|UPDATE|DELETE|REPLACE)/i.test(call.sql)));
});
