"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");
const { normalizeMysqlResult } = require("../server/mysql-adapter");
const wallet = require("../server/mysql-wallet");

const uri = process.env.MYSQL_TEST_URL;

test("MySQL 8 wallet primitives preserve atomic BDT/USD balances", {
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
  const client = {
    async query(sql, params = []) {
      return normalizeMysqlResult(params.length ? await connection.execute(sql, params) : await connection.query(sql));
    }
  };
  try {
    await connection.query("CREATE TEMPORARY TABLE platform_currency_settings (id BOOLEAN PRIMARY KEY, migration_state VARCHAR(16) NOT NULL, usd_to_bdt_rate DECIMAL(12,4) NOT NULL) ENGINE=InnoDB");
    await connection.query("CREATE TEMPORARY TABLE wallet_accounts (user_id CHAR(36) PRIMARY KEY, balance_minor BIGINT NOT NULL, total_spent_minor BIGINT NOT NULL, balance_usd_minor BIGINT NULL, total_spent_usd_minor BIGINT NULL, updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB");
    await connection.query("CREATE TEMPORARY TABLE commission_accounts (user_id CHAR(36) PRIMARY KEY, balance_minor BIGINT NOT NULL, balance_usd_minor BIGINT NULL, updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB");
    await connection.query("CREATE TEMPORARY TABLE wallet_ledger (id CHAR(36) PRIMARY KEY,user_id CHAR(36) NOT NULL,amount_minor BIGINT NOT NULL,entry_type VARCHAR(24) NOT NULL,reference_id CHAR(36),note TEXT,created_by CHAR(36),amount_usd_minor BIGINT NULL,currency CHAR(3) NOT NULL,usd_to_bdt_rate_applied DECIMAL(12,4),created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB");
    await connection.query("INSERT INTO platform_currency_settings VALUES(TRUE,'dual_write',128.0000)");
    await connection.query("INSERT INTO wallet_accounts(user_id,balance_minor,total_spent_minor,balance_usd_minor,total_spent_usd_minor) VALUES('wallet-1',100000,25000,78125,19531)");
    await connection.query("INSERT INTO commission_accounts(user_id,balance_minor,balance_usd_minor) VALUES('commission-1',50000,39063)");

    await connection.beginTransaction();
    const state = await wallet.readCurrencyStateForUpdate(client);
    assert.equal(state.migration_state, "dual_write");
    const account = await wallet.lockBalanceAccount(client, "wallet", "wallet-1", true);
    assert.equal(String(account.balance_minor), "100000");
    await wallet.applyBalanceDelta(client, {
      accountType: "wallet", userId: "wallet-1",
      balanceDeltaMinor: "-1250", spentDeltaMinor: "1250",
      usdBalanceDeltaMinor: "-977", usdSpentDeltaMinor: "977"
    });
    await wallet.applyBalanceDelta(client, {
      accountType: "commission", userId: "commission-1",
      balanceDeltaMinor: "-500", usdBalanceDeltaMinor: "-391"
    });
    const ledgerId = await wallet.insertWalletLedgerEntry(client, {
      userId: "wallet-1", amountMinor: "-1250", entryType: "order_charge",
      referenceId: null, note: "Integration test order", amountUsdMinor: "-977",
      currency: "USD", usdToBdtRateApplied: "128.0000"
    });
    await connection.commit();

    const [ledger] = await connection.execute("SELECT amount_minor,amount_usd_minor,currency,usd_to_bdt_rate_applied FROM wallet_ledger WHERE id=?", [ledgerId]);
    assert.equal(String(ledger[0].amount_minor), "-1250");
    assert.equal(String(ledger[0].amount_usd_minor), "-977");
    assert.equal(ledger[0].currency, "USD");
    assert.equal(String(ledger[0].usd_to_bdt_rate_applied), "128.0000");

    const [w] = await connection.execute("SELECT balance_minor,total_spent_minor,balance_usd_minor,total_spent_usd_minor FROM wallet_accounts WHERE user_id='wallet-1'");
    assert.deepEqual(Object.values(w[0]).map(String), ["98750", "26250", "77148", "20508"]);
    const [c] = await connection.execute("SELECT balance_minor,balance_usd_minor FROM commission_accounts WHERE user_id='commission-1'");
    assert.deepEqual(Object.values(c[0]).map(String), ["49500", "38672"]);
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    await connection.end();
  }
});
