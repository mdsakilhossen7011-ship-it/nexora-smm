"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlAdminOrderActionRoutes } = require("../server/mysql-admin-order-action-routes");

function setup(pool) {
  const routes = new Map();
  const app = { post(path, ...handlers) { routes.set("POST " + path, handlers); } };
  const pass = (_req, _res, next) => next();
  registerMysqlAdminOrderActionRoutes(app, { pool, requireAuth: pass, requireAdmin: pass });
  return routes;
}
function response() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}
function transactionClient(calls, found) {
  return {
    async begin() { calls.push("BEGIN"); },
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.startsWith("SELECT")) return { rows: found, rowCount: found.length };
      return { rows: [], rowCount: 1 };
    },
    async commit() { calls.push("COMMIT"); },
    async rollback() { calls.push("ROLLBACK"); },
    release() { calls.push("RELEASE"); }
  };
}

test("registers all admin order action endpoints", () => {
  const routes = setup({ async connect() {} });
  for (const path of [
    "POST /api/admin/orders/:id/confirm-delivered",
    "POST /api/admin/orders/:id/social-status",
    "POST /api/admin/orders/:id/cancel-refund"
  ]) assert.ok(routes.has(path), "missing " + path);
});

test("confirm-delivered requires customer confirmation and locks eligible FF UID order", async () => {
  const calls = [];
  const client = transactionClient(calls, [{ id: "o1", status: "processing", provider_order_id: "p1", provider_service_id: "ffreseller:25" }]);
  const handler = setup({ async connect() { return client; } }).get("POST /api/admin/orders/:id/confirm-delivered").at(-1);
  const bad = response();
  await handler({ params: { id: "o1" }, user: { id: "admin" }, body: { reason: "customer confirmed" } }, bad, error => { throw error; });
  assert.equal(bad.statusCode, 400);
  const res = response();
  await handler({ params: { id: "o1" }, user: { id: "admin" }, body: { reason: "Customer confirmed delivery", customerConfirmed: true } }, res, error => { throw error; });
  assert.equal(res.body.status, "completed");
  assert.ok(calls.some(x => typeof x === "object" && /FOR UPDATE/.test(x.sql)));
  assert.ok(calls.some(x => typeof x === "object" && /INSERT INTO audit_logs/.test(x.sql)));
  assert.ok(calls.includes("COMMIT"));
});

test("social status rejects non-social categories before changing status", async () => {
  const calls = [];
  const client = transactionClient(calls, [{ id: "o2", user_id: "u1", charge_minor: "500", charge_usd_minor: null, usd_to_bdt_rate_applied: null, status: "processing", category: "free_fire" }]);
  const handler = setup({ async connect() { return client; } }).get("POST /api/admin/orders/:id/social-status").at(-1);
  const res = response();
  await handler({ params: { id: "o2" }, user: { id: "admin" }, body: { status: "completed", reason: "verified" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 400);
  assert.ok(calls.includes("ROLLBACK"));
  assert.equal(calls.some(x => typeof x === "object" && x.sql.startsWith("UPDATE orders")), false);
});

test("cancel-refund only allows pending orders and commits a refund audit", async () => {
  const calls = [];
  const client = transactionClient(calls, [{ id: "o3", user_id: "u1", charge_minor: "0", charge_usd_minor: null, usd_to_bdt_rate_applied: null, status: "pending" }]);
  const handler = setup({ async connect() { return client; } }).get("POST /api/admin/orders/:id/cancel-refund").at(-1);
  const res = response();
  await handler({ params: { id: "o3" }, user: { id: "admin" }, body: { reason: "Customer requested cancellation" } }, res, error => { throw error; });
  assert.equal(res.body.status, "canceled");
  assert.ok(calls.some(x => typeof x === "object" && /INSERT INTO audit_logs/.test(x.sql)));
  assert.ok(calls.includes("COMMIT"));
});


test("social status refund credits the wallet and updates the locked order atomically", async () => {
  const calls = [];
  const client = transactionClient(calls, [{
    id: "o4", user_id: "u1", charge_minor: "750", charge_usd_minor: "500",
    usd_to_bdt_rate_applied: "150", status: "processing", category: "facebook"
  }]);
  const handler = setup({ async connect() { return client; } }).get("POST /api/admin/orders/:id/social-status").at(-1);
  const res = response();
  await handler({ params: { id: "o4" }, user: { id: "admin" }, body: { status: "refunded", reason: "Supplier could not deliver" } }, res, error => { throw error; });
  assert.equal(res.body.status, "refunded");
  assert.equal(res.body.refunded_minor, "750");
  assert.ok(calls.some(x => typeof x === "object" && /FOR UPDATE/.test(x.sql)));
  assert.ok(calls.some(x => typeof x === "object" && /UPDATE commission_accounts/.test(x.sql)));
  assert.ok(calls.some(x => typeof x === "object" && /INSERT INTO wallet_ledger/.test(x.sql)));
  assert.ok(calls.some(x => typeof x === "object" && /UPDATE orders/.test(x.sql)));
  assert.ok(calls.includes("COMMIT"));
});

test("cancel-refund returns the full charge and marks the pending order refunded", async () => {
  const calls = [];
  const client = transactionClient(calls, [{
    id: "o5", user_id: "u1", charge_minor: "1200", charge_usd_minor: null,
    usd_to_bdt_rate_applied: null, status: "pending"
  }]);
  const handler = setup({ async connect() { return client; } }).get("POST /api/admin/orders/:id/cancel-refund").at(-1);
  const res = response();
  await handler({ params: { id: "o5" }, user: { id: "admin" }, body: { reason: "Customer asked to cancel" } }, res, error => { throw error; });
  assert.equal(res.body.status, "refunded");
  assert.equal(res.body.refunded_minor, "1200");
  assert.ok(calls.some(x => typeof x === "object" && /UPDATE commission_accounts/.test(x.sql)));
  assert.ok(calls.some(x => typeof x === "object" && /INSERT INTO wallet_ledger/.test(x.sql)));
  assert.ok(calls.includes("COMMIT"));
});
