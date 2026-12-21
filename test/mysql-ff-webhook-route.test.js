"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  registerMysqlFFWebhookRoute, createWebhookToken
} = require("../server/mysql-ff-webhook-route");

function harness({ order = { id: "local-id", user_id: "user-id", status: "processing", provider_service_id: "ffreseller:25" }, refundOrder = async () => true } = {}) {
  let handler;
  const calls = [];
  const pool = { query: async (sql, params) => {
    calls.push({ sql, params });
    if (sql.startsWith("SELECT o.id")) return { rowCount: order ? 1 : 0, rows: order ? [order] : [] };
    return { rowCount: 1, rows: [] };
  }};
  const app = { post: (path, ...args) => { assert.equal(path, "/api/webhooks/ff-reseller"); handler = args[args.length - 1]; } };
  registerMysqlFFWebhookRoute(app, { pool, refundOrder, secret: "test-secret", logger: { info() {} } });
  const res = {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }
  };
  return { calls, handler, res };
}

test("rejects malformed provider order reference", async () => {
  const h = harness();
  await h.handler({ body: { orderid: "bad" }, query: {} }, h.res, error => { throw error; });
  assert.equal(h.res.statusCode, 400);
});

test("rejects invalid callback token before querying database", async () => {
  const h = harness();
  await h.handler({ body: { orderid: "12345678-1234-1234-1234-123456789abc", status: "success" }, query: { token: "bad" } }, h.res, error => { throw error; });
  assert.equal(h.res.statusCode, 401);
  assert.equal(h.calls.length, 0);
});

test("completed callback records event and waits for customer confirmation", async () => {
  const h = harness();
  const id = "12345678-1234-1234-1234-123456789abc";
  await h.handler({ body: { orderid: id, status: "completed", content: "delivered", codes: ["A1"] }, query: { token: createWebhookToken(id, "test-secret") } }, h.res, error => { throw error; });
  assert.equal(h.res.body.status, "awaiting_customer_confirmation");
  assert.equal(h.calls.length, 2);
  assert.match(h.calls[1].sql, /INSERT INTO ff_reseller_webhook_events/);
  assert.equal(JSON.parse(h.calls[1].params[4]).content, "delivered");
});

test("failed callback invokes idempotent refund handler", async () => {
  let refundArgs;
  const h = harness({ refundOrder: async (...args) => { refundArgs = args; return true; } });
  const id = "12345678-1234-1234-1234-123456789abc";
  await h.handler({ body: { orderid: id, status: "failed" }, query: { token: createWebhookToken(id, "test-secret") } }, h.res, error => { throw error; });
  assert.deepEqual(refundArgs, ["local-id", "user-id", "Automatic refund: FF Reseller webhook reported failed"]);
  assert.equal(h.res.body.status, "refunded");
});

test("rejects unsupported voucher provider service", async () => {
  const h = harness({ order: { id: "local-id", user_id: "user-id", status: "processing", provider_service_id: "ffreseller:U25" } });
  const id = "12345678-1234-1234-1234-123456789abc";
  await h.handler({ body: { orderid: id, status: "success" }, query: { token: createWebhookToken(id, "test-secret") } }, h.res, error => { throw error; });
  assert.equal(h.res.statusCode, 400);
});
