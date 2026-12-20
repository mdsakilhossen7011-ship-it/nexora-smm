"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const wallet = require("../server/mysql-wallet");

function fakeClient(results) {
  const calls = [];
  return {
    calls,
    async query(sql, params = []) {
      calls.push({ sql, params });
      const next = results.shift() || { rows: [], rowCount: 0 };
      return next;
    }
  };
}

test("wallet account lock uses MySQL placeholder and FOR UPDATE", async () => {
  const row = { balance_minor: "1200", total_spent_minor: "300" };
  const client = fakeClient([{ rows: [row], rowCount: 1 }]);
  assert.equal(await wallet.lockBalanceAccount(client, "wallet", "u1"), row);
  assert.match(client.calls[0].sql, /FROM wallet_accounts WHERE user_id=\? LIMIT 1 FOR UPDATE$/);
  assert.deepEqual(client.calls[0].params, ["u1"]);
});

test("commission account lock can include USD shadow balances", async () => {
  const client = fakeClient([{ rows: [], rowCount: 0 }]);
  assert.equal(await wallet.lockBalanceAccount(client, "commission", "u2", true), null);
  assert.match(client.calls[0].sql, /balance_usd_minor/);
  assert.doesNotMatch(client.calls[0].sql, /total_spent/);
  assert.match(client.calls[0].sql, /FROM commission_accounts/);
});

test("balance lock rejects untrusted account table names", async () => {
  const client = fakeClient([]);
  await assert.rejects(wallet.lockBalanceAccount(client, "users; DROP TABLE users", "u"), /Unsupported/);
  assert.equal(client.calls.length, 0);
});

test("currency state is locked and missing settings fail closed", async () => {
  const state = { migration_state: "dual_write", usd_to_bdt_rate: "128.0000" };
  const client = fakeClient([{ rows: [state], rowCount: 1 }]);
  assert.equal(await wallet.readCurrencyStateForUpdate(client), state);
  assert.match(client.calls[0].sql, /LIMIT 1 FOR SHARE/);
  await assert.rejects(wallet.readCurrencyStateForUpdate(fakeClient([{ rows: [], rowCount: 0 }])), /settings are missing/);
});

test("BDT-only balance update preserves exact integer strings", async () => {
  const client = fakeClient([{ rows: [], rowCount: 1 }]);
  assert.equal(await wallet.applyBalanceDelta(client, {
    accountType: "wallet", userId: "u1",
    balanceDeltaMinor: "-123456789012345",
    spentDeltaMinor: "123456789012345"
  }), 1);
  assert.match(client.calls[0].sql, /balance_minor=balance_minor\+\?/);
  assert.doesNotMatch(client.calls[0].sql, /balance_usd_minor/);
  assert.deepEqual(client.calls[0].params, ["-123456789012345", "123456789012345", "u1"]);
});

test("dual-currency update requires both USD deltas and initialized shadow balance", async () => {
  const client = fakeClient([{ rows: [], rowCount: 1 }]);
  await wallet.applyBalanceDelta(client, {
    accountType: "commission", userId: "u2",
    balanceDeltaMinor: "-100",
    usdBalanceDeltaMinor: "-78"
  });
  assert.match(client.calls[0].sql, /balance_usd_minor=balance_usd_minor\+\?/);
  assert.match(client.calls[0].sql, /AND balance_usd_minor IS NOT NULL/);
  assert.deepEqual(client.calls[0].params, ["-100", "-78", "u2"]);
  await assert.rejects(wallet.applyBalanceDelta(fakeClient([]), {
    accountType: "wallet", userId: "u1", balanceDeltaMinor: "1",
    usdBalanceDeltaMinor: "1"
  }), /USD spent delta is required/);
  const walletClient = fakeClient([{ rows: [], rowCount: 1 }]);
  await wallet.applyBalanceDelta(walletClient, {
    accountType: "wallet", userId: "u1", balanceDeltaMinor: "-100",
    spentDeltaMinor: "100", usdBalanceDeltaMinor: "-78", usdSpentDeltaMinor: "78"
  });
  assert.deepEqual(walletClient.calls[0].params, ["-100", "100", "-78", "78", "u1"]);
});

test("missing balance row causes an error so caller can roll back", async () => {
  await assert.rejects(wallet.applyBalanceDelta(fakeClient([{ rows: [], rowCount: 0 }]), {
    accountType: "wallet", userId: "missing", balanceDeltaMinor: "1"
  }), /account missing/);
});

test("USD shadow balance missing causes an error so caller can roll back", async () => {
  await assert.rejects(wallet.applyBalanceDelta(fakeClient([{ rows: [], rowCount: 0 }]), {
    accountType: "wallet", userId: "u1", balanceDeltaMinor: "1",
    usdBalanceDeltaMinor: "1", usdSpentDeltaMinor: "0"
  }), /USD shadow balance missing/);
});

test("wallet ledger insert uses an app UUID and MySQL placeholders", async () => {
  const client = fakeClient([{ rows: [], rowCount: 1 }]);
  const id = await wallet.insertWalletLedgerEntry(client, {
    userId: "u1", amountMinor: "-1250", entryType: "order_charge",
    referenceId: "order-1", note: "Order charge", createdBy: null,
    amountUsdMinor: "-977", currency: "USD", usdToBdtRateApplied: "128.0000"
  });
  assert.match(id, /^[0-9a-f-]{36}$/i);
  assert.match(client.calls[0].sql, /^INSERT INTO wallet_ledger\(id,user_id,amount_minor/);
  assert.equal((client.calls[0].sql.match(/\?/g) || []).length, 10);
  assert.deepEqual(client.calls[0].params.slice(1), [
    "u1", "-1250", "order_charge", "order-1", "Order charge", null,
    "-977", "USD", "128.0000"
  ]);
});
