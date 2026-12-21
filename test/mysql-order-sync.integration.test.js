"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");
const { normalizeMysqlResult } = require("../server/mysql-adapter");
const { refundFFResellerOrder, syncSmmCoderOrder, syncFFResellerOrder } = require("../server/mysql-order-sync");

const uri = process.env.MYSQL_TEST_URL;

test("MySQL 8 supplier sync/refund operations preserve balances and idempotency", {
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
  const query = async (sql, params = []) => normalizeMysqlResult(
    params.length ? await connection.execute(sql, params) : await connection.query(sql)
  );
  const client = {
    query,
    async begin() { await connection.beginTransaction(); },
    async commit() { await connection.commit(); },
    async rollback() { await connection.rollback(); },
    release() {}
  };
  const pool = { query, async connect() { return client; } };

  try {
    const [version] = await connection.query("SELECT VERSION() AS version");
    assert.match(String(version[0].version), /^8\./);

    await connection.query("CREATE TEMPORARY TABLE platform_currency_settings (id BOOLEAN PRIMARY KEY,migration_state VARCHAR(16),usd_to_bdt_rate DECIMAL(12,4)) ENGINE=InnoDB");
    await connection.query("CREATE TEMPORARY TABLE wallet_accounts (user_id CHAR(36) PRIMARY KEY,balance_minor BIGINT NOT NULL,total_spent_minor BIGINT NOT NULL,balance_usd_minor BIGINT NULL,total_spent_usd_minor BIGINT NULL,updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB");
    await connection.query("CREATE TEMPORARY TABLE wallet_ledger (id CHAR(36) PRIMARY KEY,user_id CHAR(36) NOT NULL,amount_minor BIGINT NOT NULL,entry_type VARCHAR(24) NOT NULL,reference_id CHAR(36),note TEXT,created_by CHAR(36),amount_usd_minor BIGINT NULL,currency CHAR(3) NOT NULL,usd_to_bdt_rate_applied DECIMAL(12,4)) ENGINE=InnoDB");
    await connection.query("CREATE TEMPORARY TABLE orders (id CHAR(36) PRIMARY KEY,user_id CHAR(36),service_id CHAR(36),status VARCHAR(16),charge_minor BIGINT,charge_usd_minor BIGINT NULL,usd_to_bdt_rate_applied DECIMAL(12,4),quantity INT,provider_order_id VARCHAR(120),provider_remains INT NULL,updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB");
    await connection.query("CREATE TEMPORARY TABLE services (id CHAR(36) PRIMARY KEY,provider_service_id VARCHAR(120)) ENGINE=InnoDB");
    await connection.query("CREATE TEMPORARY TABLE ff_reseller_webhook_events (id CHAR(36) PRIMARY KEY,order_id CHAR(36),provider_order_id VARCHAR(120),status VARCHAR(24),payload JSON,created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB");

    await connection.query("INSERT INTO platform_currency_settings(id,migration_state,usd_to_bdt_rate) VALUES(TRUE,'prepared',128)");
    await connection.query("INSERT INTO wallet_accounts(user_id,balance_minor,total_spent_minor) VALUES('user-ff',500,1000),('user-smm',0,1000)");
    await connection.query("INSERT INTO orders(id,user_id,service_id,status,charge_minor,quantity,provider_order_id) VALUES('order-ff','user-ff','service-ff','processing',1000,1,'ff-provider'),('order-smm','user-smm','service-smm','processing',1000,10,'smm-provider'),('order-ff-complete','user-ff','service-ff','processing',1000,1,'ff-provider-complete')");
    await connection.query("INSERT INTO services(id,provider_service_id) VALUES('service-ff','ffreseller:tag'),('service-smm','smmcoder:123')");

    assert.equal(await refundFFResellerOrder(pool, "order-ff", "user-ff", "Supplier failure"), true);
    assert.equal(await refundFFResellerOrder(pool, "order-ff", "user-ff", "Duplicate callback"), false);
    const [ffWallet] = await connection.execute("SELECT balance_minor,total_spent_minor FROM wallet_accounts WHERE user_id='user-ff'");
    assert.equal(String(ffWallet[0].balance_minor), "1500");
    assert.equal(String(ffWallet[0].total_spent_minor), "0");

    await syncSmmCoderOrder(pool, "order-smm", "user-smm", async () => ({ status: "partial", remains: 5 }), { warn() {} });
    const [smmOrder] = await connection.execute("SELECT status,provider_remains FROM orders WHERE id='order-smm'");
    assert.equal(smmOrder[0].status, "canceled");
    assert.equal(Number(smmOrder[0].provider_remains), 5);
    const [smmWallet] = await connection.execute("SELECT balance_minor,total_spent_minor FROM wallet_accounts WHERE user_id='user-smm'");
    assert.equal(String(smmWallet[0].balance_minor), "500");
    assert.equal(String(smmWallet[0].total_spent_minor), "500");

    const ffRequest = async path => { assert.match(path, /ff-provider-complete/); return { status: "success" }; };
    const ffStatus = () => "completed";
    const logger = { info() {}, warn() {}, error() {} };
    await syncFFResellerOrder(pool, "order-ff-complete", "user-ff", ffRequest, ffStatus, logger);
    await syncFFResellerOrder(pool, "order-ff-complete", "user-ff", ffRequest, ffStatus, logger);
    const [events] = await connection.execute("SELECT COUNT(*) AS count FROM ff_reseller_webhook_events WHERE order_id='order-ff-complete' AND status='completed'");
    assert.equal(Number(events[0].count), 1);
  } finally {
    await connection.end();
  }
});
