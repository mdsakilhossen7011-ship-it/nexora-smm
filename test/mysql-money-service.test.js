"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const service = require("../server/mysql-money-service");

function fakePool(handler) {
  const calls = [];
  const tx = [];
  const client = {
    async begin() { tx.push("begin"); },
    async commit() { tx.push("commit"); },
    async rollback() { tx.push("rollback"); },
    release() { tx.push("release"); },
    async query(sql, params = []) {
      calls.push({ sql, params });
      return handler(sql, params, calls.length) || { rows: [], rowCount: 1 };
    }
  };
  return { calls, tx, async connect() { return client; } };
}

test("withdrawal reserves commission balance atomically in dual-write mode", async () => {
  const pool = fakePool((sql) => {
    if (sql.includes("SELECT migration_state FROM platform_currency_settings")) {
      return { rows: [{ migration_state: "dual_write" }], rowCount: 1 };
    }
    if (sql.includes("SELECT migration_state,usd_to_bdt_rate FROM platform_currency_settings")) {
      return { rows: [{ migration_state: "dual_write", usd_to_bdt_rate: "128.0000" }], rowCount: 1 };
    }
    if (sql.includes("SELECT balance_minor,balance_usd_minor FROM commission_accounts")) {
      return { rows: [{ balance_minor: "25000", balance_usd_minor: "19531" }], rowCount: 1 };
    }
    if (sql.startsWith("SELECT id,status,created_at")) {
      return { rows: [{ id: "request-1", status: "pending" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });
  const request = await service.submitWithdrawal(pool, {
    userId: "user-1", method: "bkash", amountMinor: "10000",
    accountNumber: "01700000000", minimumWithdrawalMinor: "5000"
  });
  assert.equal(request.id, "request-1");
  assert.deepEqual(pool.tx, ["begin", "commit", "release"]);
  const debit = pool.calls.find(x => x.sql.includes("UPDATE commission_accounts SET balance_minor=balance_minor+?"));
  assert.ok(debit);
  assert.equal(debit.params[0], "-10000");
  assert.ok(BigInt(debit.params[1]) < 0n);
  assert.equal(debit.params[2], "user-1");
});

test("legacy BDT withdrawal reserves commission balance without USD debit", async () => {
  const pool = fakePool((sql) => {
    if (sql.includes("SELECT migration_state FROM platform_currency_settings")) return { rows: [{ migration_state: "prepared" }], rowCount: 1 };
    if (sql.includes("SELECT migration_state,usd_to_bdt_rate FROM platform_currency_settings")) return { rows: [{ migration_state: "prepared", usd_to_bdt_rate: "128.0000" }], rowCount: 1 };
    if (sql.includes("SELECT balance_minor FROM commission_accounts")) return { rows: [{ balance_minor: "25000" }], rowCount: 1 };
    if (sql.startsWith("SELECT id,status,created_at")) return { rows: [{ id: "request-bdt", status: "pending" }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });
  const request = await service.submitWithdrawal(pool, { userId: "user-bdt", method: "bkash", amountMinor: "10000", accountNumber: "01700000000", minimumWithdrawalMinor: "5000" });
  assert.equal(request.id, "request-bdt");
  const debit = pool.calls.find(x => x.sql.startsWith("UPDATE commission_accounts SET balance_minor=balance_minor+?"));
  assert.ok(debit, "legacy BDT balance must be reserved");
  assert.equal(debit.params[0], "-10000");
  assert.equal(debit.params[1], "user-bdt");
  assert.deepEqual(pool.tx, ["begin", "commit", "release"]);
});

test("withdrawal rolls back when commission balance is insufficient", async () => {
  const pool = fakePool((sql) => {
    if (sql.includes("SELECT migration_state FROM platform_currency_settings")) {
      return { rows: [{ migration_state: "prepared" }], rowCount: 1 };
    }
    if (sql.includes("SELECT migration_state,usd_to_bdt_rate FROM platform_currency_settings")) {
      return { rows: [{ migration_state: "prepared", usd_to_bdt_rate: "128.0000" }], rowCount: 1 };
    }
    if (sql.includes("SELECT balance_minor FROM commission_accounts")) {
      return { rows: [{ balance_minor: "100" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });
  await assert.rejects(service.submitWithdrawal(pool, {
    userId: "user-1", method: "bkash", amountMinor: "10000",
    accountNumber: "01700000000", minimumWithdrawalMinor: "5000"
  }), { code: "INSUFFICIENT_COMMISSION_BALANCE" });
  assert.deepEqual(pool.tx, ["begin", "rollback", "release"]);
  assert.equal(pool.calls.some(x => x.sql.startsWith("INSERT INTO money_requests")), false);
});

test("approved deposit credits wallet, writes ledger, marks request and audits in one transaction", async () => {
  const pool = fakePool((sql) => {
    if (sql.includes("SELECT * FROM money_requests")) {
      return { rows: [{
        id: "request-2", status: "pending", request_type: "deposit",
        user_id: "user-2", amount_minor: "12800", credited_usd_minor: "10000",
        usd_to_bdt_rate_applied: "128.0000"
      }], rowCount: 1 };
    }
    if (sql.includes("SELECT migration_state,usd_to_bdt_rate FROM platform_currency_settings")) {
      return { rows: [{ migration_state: "dual_write", usd_to_bdt_rate: "128.0000" }], rowCount: 1 };
    }
    if (sql.includes("SELECT balance_minor,balance_usd_minor,total_spent_minor,total_spent_usd_minor FROM wallet_accounts")) {
      return { rows: [{ balance_minor: "0", balance_usd_minor: "0", total_spent_minor: "0", total_spent_usd_minor: "0" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });
  const result = await service.reviewMoneyRequest(pool, {
    requestId: "request-2", decision: "approved", reviewedBy: "admin-1", note: "Verified"
  });
  assert.deepEqual(result, { id: "request-2", status: "approved" });
  assert.deepEqual(pool.tx, ["begin", "commit", "release"]);
  assert.ok(pool.calls.some(x => x.sql.includes("UPDATE wallet_accounts SET balance_minor=balance_minor+?")));
  assert.ok(pool.calls.some(x => x.sql.startsWith("INSERT INTO wallet_ledger")));
  assert.ok(pool.calls.some(x => x.sql.startsWith("UPDATE money_requests SET status=?")));
  assert.ok(pool.calls.some(x => x.sql.startsWith("INSERT INTO audit_logs")));
});

test("deposit request captures USD conversion but does not credit wallet", async () => {
  const pool = fakePool((sql) => {
    if (sql.includes("SELECT migration_state,usd_to_bdt_rate FROM platform_currency_settings")) {
      return { rows: [{ migration_state: "dual_write", usd_to_bdt_rate: "128.0000" }], rowCount: 1 };
    }
    if (sql.startsWith("SELECT id,status,created_at")) {
      return { rows: [{ id: "deposit-1", status: "pending", credited_usd_minor: "10000" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });
  const request = await service.submitDeposit(pool, {
    userId: "user-3", method: "bkash", amountMinor: "128000",
    trxId: "TXN-100001", accountNumber: "01700000000",
    minimumDepositMinor: "10000"
  });
  assert.equal(request.id, "deposit-1");
  assert.deepEqual(pool.tx, ["begin", "commit", "release"]);
  const insert = pool.calls.find(x => x.sql.startsWith("INSERT INTO money_requests"));
  assert.equal(insert.params[10], "1000");
  assert.equal(insert.params[12], 128);
  assert.equal(pool.calls.some(x => x.sql.startsWith("UPDATE wallet_accounts")), false);
});

test("deposit request rejects below-minimum amounts before opening a transaction", async () => {
  const pool = fakePool(() => ({ rows: [], rowCount: 1 }));
  await assert.rejects(service.submitDeposit(pool, {
    userId: "user-3", method: "bkash", amountMinor: "5000",
    trxId: "TXN-100002", accountNumber: "01700000000",
    minimumDepositMinor: "10000"
  }), { code: "DEPOSIT_OUTSIDE_LIMITS" });
  assert.deepEqual(pool.tx, []);
});

test("rejected withdrawal refunds reserved commission balance atomically", async () => {
  const pool = fakePool((sql) => {
    if (sql.includes("SELECT * FROM money_requests")) {
      return { rows: [{
        id: "request-3", status: "pending", request_type: "withdrawal",
        user_id: "user-4", amount_minor: "7500", debited_usd_minor: "5859",
        usd_to_bdt_rate_applied: "128.0000"
      }], rowCount: 1 };
    }
    if (sql.includes("SELECT migration_state FROM platform_currency_settings")) {
      return { rows: [{ migration_state: "dual_write" }], rowCount: 1 };
    }
    if (sql.includes("SELECT migration_state,usd_to_bdt_rate FROM platform_currency_settings")) {
      return { rows: [{ migration_state: "dual_write", usd_to_bdt_rate: "128.0000" }], rowCount: 1 };
    }
    if (sql.includes("SELECT balance_minor,balance_usd_minor FROM commission_accounts")) {
      return { rows: [{ balance_minor: "1000", balance_usd_minor: "1000" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });
  const result = await service.reviewMoneyRequest(pool, {
    requestId: "request-3", decision: "rejected", reviewedBy: "admin-1", note: "Invalid payout details"
  });
  assert.deepEqual(result, { id: "request-3", status: "rejected" });
  assert.deepEqual(pool.tx, ["begin", "commit", "release"]);
  const refund = pool.calls.find(x => x.sql.startsWith("UPDATE commission_accounts SET balance_minor=balance_minor+?"));
  assert.equal(refund.params[0], "7500");
  assert.equal(refund.params[1], "5859");
  assert.equal(refund.params[2], "user-4");
  assert.ok(pool.calls.some(x => x.sql.startsWith("UPDATE money_requests SET status=?")));
  assert.ok(pool.calls.some(x => x.sql.startsWith("INSERT INTO audit_logs")));
});

test("already reviewed money request cannot be processed twice", async () => {
  const pool = fakePool((sql) => {
    if (sql.includes("SELECT * FROM money_requests")) {
      return { rows: [{ id: "request-4", status: "approved", request_type: "deposit" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });
  await assert.rejects(service.reviewMoneyRequest(pool, {
    requestId: "request-4", decision: "approved", reviewedBy: "admin-1"
  }), { code: "MONEY_REQUEST_ALREADY_REVIEWED" });
  assert.deepEqual(pool.tx, ["begin", "rollback", "release"]);
  assert.equal(pool.calls.some(x => x.sql.startsWith("UPDATE wallet_accounts")), false);
});
