"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");
const { normalizeMysqlResult } = require("../server/mysql-adapter");
const money = require("../server/mysql-money-requests");

const uri = process.env.MYSQL_TEST_URL;

async function makeClient(connection) {
  return {
    async query(sql, params = []) {
      const result = params.length
        ? await connection.execute(sql, params)
        : await connection.query(sql);
      return normalizeMysqlResult(result);
    }
  };
}

test("MySQL 8 money requests insert, lock, approve, and prevent a second review", {
  skip: !uri ? "Set MYSQL_TEST_URL to a disposable MySQL 8 test database." : false,
  timeout: 30000
}, async () => {
  const parsed = new URL(uri);
  const connection = await mysql.createConnection({
    host: parsed.hostname,
    port: Number(parsed.port || 3306),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: decodeURIComponent(parsed.pathname.slice(1)),
    supportBigNumbers: true,
    bigNumberStrings: true,
    decimalNumbers: false,
    allowPublicKeyRetrieval: true
  });
  const client = await makeClient(connection);
  try {
    await connection.query(`CREATE TEMPORARY TABLE money_requests (
      id CHAR(36) PRIMARY KEY,
      user_id CHAR(36) NOT NULL,
      request_type VARCHAR(12) NOT NULL,
      method VARCHAR(20) NOT NULL,
      amount_minor BIGINT NOT NULL,
      trx_id VARCHAR(120),
      deposit_trx_key VARCHAR(142) GENERATED ALWAYS AS (
        CASE WHEN request_type = 'deposit' AND trx_id IS NOT NULL
        THEN CONCAT(method, ':', LOWER(trx_id)) ELSE NULL END
      ) STORED,
      account_number VARCHAR(120),
      crypto_amount DECIMAL(20,8),
      conversion_rate DECIMAL(12,4),
      status VARCHAR(12) NOT NULL DEFAULT 'pending',
      reviewed_by CHAR(36),
      review_note TEXT,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      reviewed_at DATETIME(3),
      amount_currency CHAR(3) NOT NULL DEFAULT 'BDT',
      credited_usd_minor BIGINT NULL,
      debited_usd_minor BIGINT NULL,
      usd_to_bdt_rate_applied DECIMAL(12,4) NULL,
      UNIQUE KEY money_requests_deposit_trx_unique(deposit_trx_key)
    ) ENGINE=InnoDB`);

    await connection.beginTransaction();
    const created = await money.insertMoneyRequest(client, {
      userId: "user-integration-1",
      requestType: "deposit",
      method: "bkash",
      amountMinor: "128000",
      trxId: "MYSQL-IT-001",
      amountCurrency: "USD",
      creditedUsdMinor: "100000",
      usdToBdtRateApplied: "128.0000"
    });
    assert.equal(created.status, "pending");
    assert.equal(String(created.amount_minor), "128000");
    assert.equal(String(created.credited_usd_minor), "100000");
    await assert.rejects(
      money.insertMoneyRequest(client, {
        userId: "user-integration-2",
        requestType: "deposit",
        method: "bkash",
        amountMinor: "128000",
        trxId: "mysql-it-001",
        accountNumber: "01700000001"
      }),
      error => error && error.code === "DUPLICATE_DEPOSIT_TRANSACTION"
    );

    const locked = await money.lockPendingMoneyRequest(client, created.id);
    assert.equal(locked.id, created.id);
    assert.equal(locked.status, "pending");
    assert.equal(await money.markMoneyRequestReviewed(client, {
      requestId: created.id,
      decision: "approved",
      reviewedBy: "admin-integration-1",
      note: "Integration test approval"
    }), 1);
    await connection.commit();

    await connection.beginTransaction();
    await assert.rejects(
      money.lockPendingMoneyRequest(client, created.id),
      { code: "MONEY_REQUEST_ALREADY_REVIEWED" }
    );
    await connection.rollback();

    const [rows] = await connection.execute(
      "SELECT status,reviewed_by,review_note,amount_currency,credited_usd_minor,usd_to_bdt_rate_applied FROM money_requests WHERE id=?",
      [created.id]
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "approved");
    assert.equal(rows[0].reviewed_by, "admin-integration-1");
    assert.equal(rows[0].review_note, "Integration test approval");
    assert.equal(rows[0].amount_currency, "USD");
    assert.equal(String(rows[0].credited_usd_minor), "100000");
    assert.equal(String(rows[0].usd_to_bdt_rate_applied), "128.0000");
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    await connection.end();
  }
});


test("MySQL 8 concurrent admin reviews serialize on the money-request row", {
  skip: !process.env.MYSQL_IMPORT_ROOT_URL ? "Set MYSQL_IMPORT_ROOT_URL for isolated concurrency database tests." : false,
  timeout: 30000
}, async () => {
  const rootUrl = new URL(process.env.MYSQL_IMPORT_ROOT_URL);
  const rootConfig = {
    host: rootUrl.hostname,
    port: Number(rootUrl.port || 3306),
    user: decodeURIComponent(rootUrl.username),
    password: decodeURIComponent(rootUrl.password),
    database: "mysql",
    supportBigNumbers: true,
    bigNumberStrings: true
  };
  const databaseName = "nexora_money_lock_test";
  const root = await mysql.createConnection(rootConfig);
  let first, second;
  try {
    await root.query("DROP DATABASE IF EXISTS `" + databaseName + "`");
    await root.query("CREATE DATABASE `" + databaseName + "` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    const config = { ...rootConfig, database: databaseName };
    first = await mysql.createConnection(config);
    second = await mysql.createConnection(config);
    await first.query(`CREATE TABLE money_requests (
      id CHAR(36) PRIMARY KEY,
      user_id CHAR(36) NOT NULL,
      request_type VARCHAR(12) NOT NULL,
      method VARCHAR(20) NOT NULL,
      amount_minor BIGINT NOT NULL,
      status VARCHAR(12) NOT NULL DEFAULT 'pending',
      reviewed_by CHAR(36),
      review_note TEXT,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      reviewed_at DATETIME(3)
    ) ENGINE=InnoDB`);
    await first.execute(
      "INSERT INTO money_requests(id,user_id,request_type,method,amount_minor,status) VALUES(?,?,?,?,?,'pending')",
      ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", "withdrawal", "bkash", "5000"]
    );

    const firstClient = await makeClient(first);
    const secondClient = await makeClient(second);
    await first.beginTransaction();
    const locked = await money.lockPendingMoneyRequest(firstClient, "00000000-0000-4000-8000-000000000001");
    assert.equal(locked.status, "pending");

    await second.beginTransaction();
    const secondReview = money.lockPendingMoneyRequest(secondClient, "00000000-0000-4000-8000-000000000001")
      .then(value => ({ value }), error => ({ error }));
    await new Promise(resolve => setTimeout(resolve, 150));
    await money.markMoneyRequestReviewed(firstClient, {
      requestId: locked.id,
      decision: "rejected",
      reviewedBy: "00000000-0000-4000-8000-000000000003",
      note: "First reviewer wins"
    });
    await first.commit();

    const secondReviewResult = await secondReview;
    assert.equal(secondReviewResult.error && secondReviewResult.error.code, "MONEY_REQUEST_ALREADY_REVIEWED");
    await second.rollback();
    const [rows] = await first.execute(
      "SELECT status,reviewed_by,review_note FROM money_requests WHERE id=?",
      ["00000000-0000-4000-8000-000000000001"]
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "rejected");
    assert.equal(rows[0].reviewed_by, "00000000-0000-4000-8000-000000000003");
    assert.equal(rows[0].review_note, "First reviewer wins");
  } finally {
    if (first) await first.end();
    if (second) await second.end();
    await root.query("DROP DATABASE IF EXISTS `" + databaseName + "`");
    await root.end();
  }
});
