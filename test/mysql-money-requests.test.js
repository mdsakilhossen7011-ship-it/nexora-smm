"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const money = require("../server/mysql-money-requests");

function fakeClient(results) {
  const calls = [];
  return {
    calls,
    async query(sql, params = []) {
      calls.push({ sql, params });
      return results.shift() || { rows: [], rowCount: 0 };
    }
  };
}

test("money request insert uses UUID, MySQL placeholders, and reads inserted row", async () => {
  const row = { id: "saved-id", status: "pending", amount_minor: "10000" };
  const client = fakeClient([{ rows: [], rowCount: 1 }, { rows: [row], rowCount: 1 }]);
  const saved = await money.insertMoneyRequest(client, {
    userId: "user-1", requestType: "deposit", method: "bkash",
    amountMinor: "10000", trxId: "TXN123456", accountNumber: "01700000000"
  });
  assert.equal(saved, row);
  assert.match(client.calls[0].sql, /^INSERT INTO money_requests\(id,user_id/);
  assert.equal((client.calls[0].sql.match(/\?/g) || []).length, 13);
  assert.match(client.calls[1].sql, /WHERE id=\? LIMIT 1$/);
  assert.match(client.calls[0].params[0], /^[0-9a-f-]{36}$/i);
  assert.equal(client.calls[0].params[4], "10000");
});

test("duplicate deposit transaction key becomes a stable application error", async () => {
  const client = fakeClient([{
    rows: [], rowCount: 0,
    error: Object.assign(new Error("Duplicate entry for key 'money_requests_deposit_trx_unique'"), {
      code: "ER_DUP_ENTRY"
    })
  }]);
  client.query = async (sql, params = []) => {
    client.calls.push({ sql, params });
    throw Object.assign(new Error("Duplicate entry for key 'money_requests_deposit_trx_unique'"), {
      code: "ER_DUP_ENTRY"
    });
  };
  await assert.rejects(
    money.insertMoneyRequest(client, {
      userId: "user-2", requestType: "deposit", method: "bkash",
      amountMinor: "10000", trxId: "TXN123456"
    }),
    { code: "DUPLICATE_DEPOSIT_TRANSACTION" }
  );
});

test("duplicate deposit key is recognized after adapter error normalization", async () => {
  const client = fakeClient([]);
  client.query = async (sql, params = []) => {
    client.calls.push({ sql, params });
    throw Object.assign(new Error("Duplicate entry for key 'money_requests_deposit_trx_unique'"), {
      code: "23505",
      pgCode: "ER_DUP_ENTRY"
    });
  };
  await assert.rejects(
    money.insertMoneyRequest(client, {
      userId: "user-2", requestType: "deposit", method: "bkash",
      amountMinor: "10000", trxId: "TXN123456"
    }),
    { code: "DUPLICATE_DEPOSIT_TRANSACTION" }
  );
});

test("money request stores captured USD amounts and exchange rate as exact values", async () => {
  const client = fakeClient([{ rows: [], rowCount: 1 }, {
    rows: [{ id: "id", status: "pending" }], rowCount: 1
  }]);
  await money.insertMoneyRequest(client, {
    userId: "user-1", requestType: "withdrawal", method: "bkash",
    amountMinor: "50000", accountNumber: "01700000000",
    debitedUsdMinor: "39063", usdToBdtRateApplied: "128.0000"
  });
  assert.equal(client.calls[0].params[11], "39063");
  assert.equal(client.calls[0].params[12], "128.0000");
});

test("money request review locks pending row and rejects already reviewed row", async () => {
  const row = { id: "request-1", status: "pending" };
  const client = fakeClient([{ rows: [row], rowCount: 1 }]);
  assert.equal(await money.lockPendingMoneyRequest(client, "request-1"), row);
  assert.match(client.calls[0].sql, /FOR UPDATE$/);
  await assert.rejects(
    money.lockPendingMoneyRequest(fakeClient([{ rows: [{ status: "approved" }], rowCount: 1 }]), "request-1"),
    { code: "MONEY_REQUEST_ALREADY_REVIEWED" }
  );
});

test("money request review update is conditional and checks affected rows", async () => {
  const client = fakeClient([{ rows: [], rowCount: 1 }]);
  assert.equal(await money.markMoneyRequestReviewed(client, {
    requestId: "request-1", decision: "approved", reviewedBy: "admin-1", note: "Verified"
  }), 1);
  assert.match(client.calls[0].sql, /WHERE id=\? AND status='pending'$/);
  assert.deepEqual(client.calls[0].params, ["approved", "admin-1", "Verified", "request-1"]);
  await assert.rejects(money.markMoneyRequestReviewed(fakeClient([{ rows: [], rowCount: 0 }]), {
    requestId: "request-1", decision: "rejected", reviewedBy: "admin-1"
  }), /review conflict/);
});
