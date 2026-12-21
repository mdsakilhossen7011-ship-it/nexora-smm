"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlAdminFfReconciliationRoute } = require("../server/mysql-admin-ff-reconciliation-route");

function setup({ order, events = [] } = {}) {
  let handler;
  const calls = [];
  const app = { get(path, ...handlers) { calls.push(path); handler = handlers.at(-1); } };
  const pool = { async query(sql, params) {
    if (sql.includes("FROM orders")) return { rows: order ? [order] : [], rowCount: order ? 1 : 0 };
    if (sql.includes("FROM ff_reseller_webhook_events")) return { rows: events, rowCount: events.length };
    throw new Error("Unexpected SQL: " + sql);
  }};
  const middleware = (_req, _res, next) => next();
  registerMysqlAdminFfReconciliationRoute(app, { pool, requireAuth: middleware, requireAdmin: middleware, webhookToken: id => "signed-" + id, appOrigin: "https://example.test/" });
  const response = {
    statusCode: 200, headers: {}, body: null,
    status(code) { this.statusCode = code; return this; },
    set(name, value) { this.headers[name] = value; return this; },
    json(value) { this.body = value; return this; }
  };
  return { handler, response, calls, run: async id => handler({ params: { id } }, response, error => { throw error; }) };
}

test("registers the FF reconciliation endpoint", () => {
  const x = setup();
  assert.deepEqual(x.calls, ["/api/admin/orders/:id/ff-reconciliation"]);
});

test("returns 404 when order does not exist", async () => {
  const x = setup();
  await x.run("missing");
  assert.equal(x.response.statusCode, 404);
});

test("rejects non-FF and UID-check orders", async () => {
  for (const provider_service_id of ["smmcoder:1", "ffreseller:UID"]) {
    const x = setup({ order: { id: "o1", provider_service_id, provider_order_id: "p1" } });
    await x.run("o1");
    assert.equal(x.response.statusCode, 400);
  }
});

test("returns events and a signed callback URL for a supported FF order", async () => {
  const event = { status: "completed", payload: { ok: true }, created_at: "2026-01-01" };
  const x = setup({ order: { id: "o1", provider_service_id: "ffreseller:123", provider_order_id: "p1" }, events: [event] });
  await x.run("o1");
  assert.equal(x.response.statusCode, 200);
  assert.equal(x.response.headers["Cache-Control"], "no-store");
  assert.deepEqual(x.response.body.events, [event]);
  assert.equal(x.response.body.callbackUrl, "https://example.test/api/webhooks/ff-reseller?token=signed-p1");
});
