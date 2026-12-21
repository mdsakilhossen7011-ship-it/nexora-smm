"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  refundFFResellerOrder,
  syncSmmCoderOrder,
  syncFFResellerOrder
} = require("../server/mysql-order-sync");

function fakeClient(responses) {
  const calls = [];
  return {
    calls,
    async begin() { calls.push({ transaction: "begin" }); },
    async commit() { calls.push({ transaction: "commit" }); },
    async rollback() { calls.push({ transaction: "rollback" }); },
    release() { calls.push({ transaction: "release" }); },
    async query(sql, params = []) {
      calls.push({ sql, params });
      return responses.shift() || { rows: [], rowCount: 1 };
    }
  };
}

function fakePool(responses, client = null) {
  const calls = [];
  return {
    calls,
    async query(sql, params = []) {
      calls.push({ sql, params });
      return responses.shift() || { rows: [], rowCount: 1 };
    },
    async connect() {
      calls.push({ connect: true });
      return client;
    }
  };
}

test("FF Reseller failure refunds wallet and records a refund ledger entry once", async () => {
  const client = fakeClient([
    { rows: [{ status: "processing", charge_minor: "1000", charge_usd_minor: null, usd_to_bdt_rate_applied: null }], rowCount: 1 },
    { rows: [], rowCount: 1 },
    { rows: [{ migration_state: "prepared", usd_to_bdt_rate: "128.0000" }], rowCount: 1 },
    { rows: [], rowCount: 1 },
    { rows: [], rowCount: 1 }
  ]);
  const pool = fakePool([], client);
  assert.equal(await refundFFResellerOrder(pool, "order-1", "user-1", "Supplier failed"), true);
  const sqlCalls = client.calls.filter(call => call.sql);
  assert.match(sqlCalls[0].sql, /FOR UPDATE/);
  assert.match(sqlCalls[1].sql, /status='refunded'/);
  assert.deepEqual(sqlCalls[3].params, ["1000", "1000", "user-1"]);
  assert.match(sqlCalls[4].sql, /INSERT INTO wallet_ledger/);
  assert.equal(sqlCalls[4].params[3], "refund");
  assert.ok(client.calls.some(call => call.transaction === "commit"));
});

test("FF Reseller refund does not credit an already-final order twice", async () => {
  const client = fakeClient([
    { rows: [{ status: "refunded", charge_minor: "1000" }], rowCount: 1 }
  ]);
  const pool = fakePool([], client);
  assert.equal(await refundFFResellerOrder(pool, "order-1", "user-1"), false);
  assert.equal(client.calls.filter(call => call.sql).length, 1);
  assert.ok(client.calls.some(call => call.transaction === "commit"));
});

test("SMMCoder completion updates only the matching processing order", async () => {
  const pool = fakePool([
    { rows: [{ provider_order_id: "provider-1", status: "processing", provider_service_id: "smmcoder:123" }], rowCount: 1 },
    { rows: [], rowCount: 1 }
  ]);
  await syncSmmCoderOrder(pool, "order-1", "user-1", async () => ({ status: "completed" }));
  assert.match(pool.calls[1].sql, /status='completed'/);
  assert.deepEqual(pool.calls[1].params, ["order-1", "user-1"]);
});

test("SMMCoder partial delivery refunds the undelivered proportion in one transaction", async () => {
  const client = fakeClient([
    { rows: [{ charge_minor: "1000", charge_usd_minor: null, usd_to_bdt_rate_applied: null, quantity: 10 }], rowCount: 1 },
    { rows: [], rowCount: 1 },
    { rows: [{ migration_state: "prepared", usd_to_bdt_rate: "128.0000" }], rowCount: 1 },
    { rows: [], rowCount: 1 },
    { rows: [], rowCount: 1 }
  ]);
  const pool = fakePool([
    { rows: [{ provider_order_id: "provider-1", status: "processing", provider_service_id: "smmcoder:123" }], rowCount: 1 }
  ], client);
  await syncSmmCoderOrder(pool, "order-1", "user-1", async () => ({ status: "partial", remains: 5 }));
  const sqlCalls = client.calls.filter(call => call.sql);
  assert.match(sqlCalls[0].sql, /FOR UPDATE/);
  assert.deepEqual(sqlCalls[1].params, [5, "order-1"]);
  assert.deepEqual(sqlCalls[3].params, ["500", "500", "user-1"]);
  assert.equal(sqlCalls[4].params[3], "refund");
  assert.ok(client.calls.some(call => call.transaction === "commit"));
});

test("FF Reseller completion event is inserted idempotently without finalizing the order", async () => {
  const client = fakeClient([
    { rows: [{ id: "order-1" }], rowCount: 1 },
    { rows: [], rowCount: 0 },
    { rows: [], rowCount: 1 }
  ]);
  const pool = fakePool([
    { rows: [{ provider_order_id: "provider-ff-1", status: "processing", provider_service_id: "ffreseller:tag" }], rowCount: 1 }
  ], client);
  const logs = { info() {}, warn() {}, error() {} };
  await syncFFResellerOrder(
    pool, "order-1", "user-1",
    async path => { assert.match(path, /provider-ff-1/); return { status: "success" }; },
    () => "completed",
    logs
  );
  const sqlCalls = client.calls.filter(call => call.sql);
  assert.match(sqlCalls[0].sql, /FOR UPDATE/);
  assert.match(sqlCalls[1].sql, /ff_reseller_webhook_events/);
  assert.match(sqlCalls[2].sql, /INSERT INTO ff_reseller_webhook_events/);
  assert.deepEqual(sqlCalls[2].params.slice(1, 3), ["order-1", "provider-ff-1"]);
  assert.ok(client.calls.some(call => call.transaction === "commit"));
});
