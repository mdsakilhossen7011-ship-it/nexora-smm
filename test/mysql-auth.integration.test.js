"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");
const { normalizeMysqlResult } = require("../server/mysql-adapter");
const auth = require("../server/mysql-auth");

const uri = process.env.MYSQL_TEST_URL;

test("MySQL 8 auth/session helpers against real temporary tables", {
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
    const [version] = await connection.query("SELECT VERSION() AS version");
    assert.match(String(version[0].version), /^8\./);

    await connection.query("CREATE TEMPORARY TABLE users (id CHAR(36) PRIMARY KEY, full_name VARCHAR(120) NOT NULL, username VARCHAR(32) NOT NULL UNIQUE, email VARCHAR(254) NOT NULL UNIQUE, phone VARCHAR(24), password_hash TEXT NOT NULL, role VARCHAR(16) NOT NULL DEFAULT 'user', status VARCHAR(16) NOT NULL DEFAULT 'active', referral_code VARCHAR(32) UNIQUE, referred_by CHAR(36), created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB");
    await connection.query("CREATE TEMPORARY TABLE sessions (id CHAR(36) PRIMARY KEY, user_id CHAR(36) NOT NULL, token_hash VARCHAR(255) NOT NULL UNIQUE, expires_at DATETIME(3) NOT NULL) ENGINE=InnoDB");
    await connection.query("CREATE TEMPORARY TABLE platform_currency_settings (id BOOLEAN PRIMARY KEY, migration_state VARCHAR(16) NOT NULL) ENGINE=InnoDB");
    await connection.query("CREATE TEMPORARY TABLE wallet_accounts (user_id CHAR(36) PRIMARY KEY, balance_usd_minor BIGINT NULL) ENGINE=InnoDB");
    await connection.query("CREATE TEMPORARY TABLE commission_accounts (user_id CHAR(36) PRIMARY KEY, balance_usd_minor BIGINT NULL) ENGINE=InnoDB");

    await connection.query("INSERT INTO platform_currency_settings(id,migration_state) VALUES(TRUE,'dual_write')");
    await connection.query("INSERT INTO users(id,full_name,username,email,password_hash,referral_code) VALUES(UUID(),'Referrer','referrer_1','ref@example.test','hash','NXREF123')");
    const referrer = await auth.findActiveReferrer(client, "nxref123");
    assert.ok(referrer && referrer.id);

    const created = await auth.insertUserReturning(client, {
      fullName: "Test Member",
      username: "test_member",
      email: "member@example.test",
      phone: null,
      passwordHash: "hash",
      referralCode: "NXMEM123",
      referredBy: referrer.id
    });
    assert.equal(created.email, "member@example.test");
    assert.equal(await auth.usernameExists(client, "TEST_MEMBER"), true);

    await auth.initializeUserFinancialAccounts(client, created.id);
    const [wallet] = await connection.execute("SELECT balance_usd_minor FROM wallet_accounts WHERE user_id=?", [created.id]);
    assert.equal(String(wallet[0].balance_usd_minor), "0");

    await auth.createSession(client, created.id, "session-hash", new Date("2026-12-20T12:00:00.000Z"));
    const sessionUser = await auth.findLoginUser(client, "MEMBER@EXAMPLE.TEST");
    assert.equal(sessionUser.id, created.id);
    const authenticated = await auth.findAuthenticatedUser(client, "session-hash");
    assert.equal(authenticated.id, created.id);
    const middleware = auth.createRequireAuth({ query: client.query.bind(client) }, token => token);
    const req = { headers: { cookie: "nexora_session=session-hash" } };
    let middlewareNext = false;
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await middleware(req, res, () => { middlewareNext = true; });
    assert.equal(middlewareNext, true);
    assert.equal(req.user.id, created.id);
    assert.equal(await auth.deleteSession(client, "session-hash"), 1);
    assert.equal(await auth.findAuthenticatedUser(client, "session-hash"), null);
  } finally {
    await connection.end();
  }
});
