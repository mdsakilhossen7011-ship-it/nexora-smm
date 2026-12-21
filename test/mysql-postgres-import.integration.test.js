"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { createServer } = require("node:http");
const { Client } = require("pg");
const mysql = require("mysql2/promise");
const { parseMysqlUrl, runImport } = require("../scripts/mysql-import-postgres");
const { createMysqlRuntime } = require("../server/mysql-runtime");
const { run: runMysqlMigrations } = require("../scripts/mysql-migrate");

test("PostgreSQL export imports users, support binary, JSONB, and foreign keys into MySQL", {
  skip: !process.env.POSTGRES_TEST_URL || !process.env.MYSQL_IMPORT_ROOT_URL
}, async () => {
  const rootUrl = process.env.MYSQL_IMPORT_ROOT_URL;
  const rootConfig = parseMysqlUrl(rootUrl).config;
  const root = await mysql.createConnection(rootConfig);
  const targetUrlObject = new URL(rootUrl);
  targetUrlObject.pathname = "/nexora_import_test";
  targetUrlObject.search = "";
  const targetUrl = targetUrlObject.toString();
  const targetName = "nexora_import_test";

  const source = new Client({ connectionString: process.env.POSTGRES_TEST_URL });
  let targetCreated = false;
  try {
    await root.query("DROP DATABASE IF EXISTS " + targetName);
    await root.query("CREATE DATABASE " + targetName + " CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    targetCreated = true;

    await runMysqlMigrations(["node", "scripts/mysql-migrate.js", "apply"], {
      MYSQL_DATABASE_URL: targetUrl
    });

    const operationalMarker = await mysql.createConnection(parseMysqlUrl(targetUrl).config);
    try {
      await operationalMarker.query("CREATE TABLE mysql_operational_marker (id INT PRIMARY KEY,note VARCHAR(80) NOT NULL) ENGINE=InnoDB");
      await operationalMarker.query("INSERT INTO mysql_operational_marker(id,note) VALUES(1,'must survive application import')");
    } finally {
      await operationalMarker.end();
    }

    await source.connect();
    const schemaSql = await fs.readFile(path.join(__dirname, "../database/schema.sql"), "utf8");
    await source.query(schemaSql);
    await source.query("INSERT INTO currency_settings(id,usd_to_bdt_rate) VALUES(TRUE,128) ON CONFLICT(id) DO NOTHING");
    const migrationDirectory = path.join(__dirname, "../database/migrations");
    const migrationFiles = (await fs.readdir(migrationDirectory)).filter(name => name.endsWith(".sql")).sort();
    for (const migrationFile of migrationFiles) {
      const migrationSql = await fs.readFile(path.join(migrationDirectory, migrationFile), "utf8");
      await source.query(migrationSql);
    }
    // Reproduce the PostgreSQL runtime's startup DDL and seed sequence.
    const serverSource = await fs.readFile(path.join(__dirname, "../server/index.js"), "utf8");
    const startupStart = serverSource.indexOf("const port=Number(process.env.PORT||4000);");
    const startupEnd = serverSource.indexOf(".then(()=>app.listen", startupStart);
    assert.ok(startupStart >= 0 && startupEnd > startupStart, "PostgreSQL startup DDL block must be detectable");
    const startupBlock = serverSource.slice(startupStart, startupEnd);
    const startupStatements = [...startupBlock.matchAll(/pool\.query\("([^"]+)"\)/g)].map(match => match[1]);
    assert.ok(startupStatements.length >= 25, "fixture should apply the PostgreSQL startup DDL and seed statements");
    for (const statement of startupStatements) await source.query(statement);

    const userId = crypto.randomUUID();
    const ticketId = crypto.randomUUID();
    const messageId = crypto.randomUUID();
    const attachmentId = crypto.randomUUID();
    const auditId = crypto.randomUUID();
    const serviceId = crypto.randomUUID();
    const orderId = crypto.randomUUID();
    const ledgerId = crypto.randomUUID();
    const moneyRequestId = crypto.randomUUID();
    const attachmentBytes = Buffer.from([0, 1, 2, 127, 128, 255, 10, 13]);
    const email = "postgres-import-" + Date.now() + "@example.invalid";
    const sessionToken = crypto.randomBytes(32).toString("hex");
    const sessionHash = crypto.createHash("sha256").update(sessionToken).digest("hex");

    await source.query(
      "INSERT INTO users (id,full_name,username,email,password_hash,role,status,referral_code) VALUES ($1,$2,$3,$4,$5,'user','active',$6)",
      [userId, "PostgreSQL Import User", "pgimport_" + Date.now().toString(36), email, "$2b$12$fixture-password-hash", "PGIMPORT" + Date.now().toString(36).toUpperCase()]
    );
    await source.query(
      "INSERT INTO sessions (id,user_id,token_hash,expires_at) VALUES ($1,$2,$3,NOW()+INTERVAL '7 days')",
      [crypto.randomUUID(), userId, sessionHash]
    );
    await source.query(
      "INSERT INTO support_tickets (id,user_id,subject,status) VALUES ($1,$2,$3,'open')",
      [ticketId, userId, "PostgreSQL import binary test"]
    );
    await source.query(
      "INSERT INTO ticket_messages (id,ticket_id,sender_id,message) VALUES ($1,$2,$3,$4)",
      [messageId, ticketId, userId, "Attachment import fixture"]
    );
    await source.query(
      "INSERT INTO support_attachments (id,message_id,public_id,secure_url,format,bytes,data,mime_type) VALUES ($1,$2,$3,$4,'bin',$5,$6,'application/octet-stream')",
      [attachmentId, messageId, "pg-import-" + attachmentId, "https://example.invalid/pg-import.bin", attachmentBytes.length, attachmentBytes]
    );
    await source.query(
      "INSERT INTO audit_logs (id,actor_id,action,entity_type,entity_id,details) VALUES ($1,$2,'import_test','support_ticket',$3,$4::jsonb)",
      [auditId, userId, ticketId, JSON.stringify({ source: "postgres", binary: true, count: 8 })]
    );

    await source.query(
      "INSERT INTO services (id,category,name,description,price_per_1000_minor,cost_per_1000_minor,supplier_rate_usd_per_1000,price_usd_minor,cost_usd_minor,selling_currency,supplier_cost_currency,min_quantity,max_quantity,enabled) VALUES ($1,'facebook','Import fixture service','Financial totals fixture',2500,1000,0,20,8,'BDT','BDT',1,1000,TRUE)",
      [serviceId]
    );
    await source.query(
      "INSERT INTO wallet_accounts (user_id,balance_minor,total_spent_minor,balance_usd_minor,total_spent_usd_minor) VALUES ($1,12345,6789,96,53)",
      [userId]
    );
    await source.query(
      "INSERT INTO commission_accounts (user_id,balance_minor,balance_usd_minor) VALUES ($1,4321,34)",
      [userId]
    );
    await source.query(
      "INSERT INTO orders (id,user_id,service_id,target,quantity,charge_minor,charge_usd_minor,charge_currency,usd_to_bdt_rate_applied,status) VALUES ($1,$2,$3,'https://example.invalid/target',2,500,4,'BDT',128,'completed')",
      [orderId, userId, serviceId]
    );
    await source.query(
      "INSERT INTO wallet_ledger (id,user_id,amount_minor,amount_usd_minor,currency,usd_to_bdt_rate_applied,entry_type,reference_id,note,created_by) VALUES ($1,$2,-500,-4,'BDT',128,'order_charge',$3,'PostgreSQL import financial fixture',$2)",
      [ledgerId, userId, orderId]
    );
    await source.query(
      "INSERT INTO money_requests (id,user_id,request_type,method,amount_minor,amount_currency,credited_usd_minor,usd_to_bdt_rate_applied,trx_id,account_number,status,reviewed_by,review_note) VALUES ($1,$2,'deposit','bkash',10000,'BDT',78,128,$3,'01700000000','approved',$2,'Imported fixture approved')",
      [moneyRequestId, userId, "PGIMPORT-" + moneyRequestId]
    );

    const sourceTableResult = await source.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name"
    );
    const selectedTables = sourceTableResult.rows.map(row => row.table_name);
    assert.ok(selectedTables.length >= 25, "fixture should cover every PostgreSQL baseline and startup table");
    const dryRun = await runImport({
      sourceUrl: process.env.POSTGRES_TEST_URL,
      mysqlUrl: targetUrl,
      batchSize: 2
    });
    assert.equal(dryRun.mode, "dry-run");
    assert.equal(dryRun.tableCount, selectedTables.length);

    const applied = await runImport({
      sourceUrl: process.env.POSTGRES_TEST_URL,
      mysqlUrl: targetUrl,
      batchSize: 2,
      apply: true,
      replaceTarget: true,
      sourceBackupVerified: true,
      confirmTarget: targetName
    });
    assert.equal(applied.applied, true);
    assert.equal(applied.tables.reduce((sum, table) => sum + Number(table.rowsImported), 0), dryRun.tables.reduce((sum, table) => sum + Number(table.sourceRows), 0));

    const verify = await mysql.createConnection(parseMysqlUrl(targetUrl).config);
    try {
      const [users] = await verify.query("SELECT id,full_name,email,password_hash,referral_code FROM users WHERE id=?", [userId]);
      assert.equal(users.length, 1);
      assert.equal(users[0].full_name, "PostgreSQL Import User");
      assert.equal(users[0].email, email);
      assert.equal(users[0].password_hash, "$2b$12$fixture-password-hash");
      assert.ok(users[0].referral_code.startsWith("PGIMPORT"));

      const [attachments] = await verify.query("SELECT data,bytes,mime_type FROM support_attachments WHERE id=?", [attachmentId]);
      assert.equal(attachments.length, 1);
      assert.deepEqual(attachments[0].data, attachmentBytes);
      assert.equal(Number(attachments[0].bytes), attachmentBytes.length);
      assert.equal(attachments[0].mime_type, "application/octet-stream");

      const [logs] = await verify.query("SELECT details FROM audit_logs WHERE id=?", [auditId]);
      assert.equal(logs.length, 1);
      const details = typeof logs[0].details === "string" ? JSON.parse(logs[0].details) : logs[0].details;
      assert.deepEqual(details, { source: "postgres", binary: true, count: 8 });

      const [wallets] = await verify.query("SELECT balance_minor,total_spent_minor,balance_usd_minor,total_spent_usd_minor FROM wallet_accounts WHERE user_id=?", [userId]);
      assert.equal(String(wallets[0].balance_minor), "12345");
      assert.equal(String(wallets[0].total_spent_minor), "6789");
      assert.equal(String(wallets[0].balance_usd_minor), "96");
      assert.equal(String(wallets[0].total_spent_usd_minor), "53");

      const [commissions] = await verify.query("SELECT balance_minor,balance_usd_minor FROM commission_accounts WHERE user_id=?", [userId]);
      assert.equal(String(commissions[0].balance_minor), "4321");
      assert.equal(String(commissions[0].balance_usd_minor), "34");

      const [financialOrder] = await verify.query("SELECT charge_minor,charge_usd_minor,status FROM orders WHERE id=?", [orderId]);
      assert.equal(String(financialOrder[0].charge_minor), "500");
      assert.equal(String(financialOrder[0].charge_usd_minor), "4");
      assert.equal(financialOrder[0].status, "completed");

      const [financialRequest] = await verify.query("SELECT amount_minor,credited_usd_minor,status FROM money_requests WHERE id=?", [moneyRequestId]);
      assert.equal(String(financialRequest[0].amount_minor), "10000");
      assert.equal(String(financialRequest[0].credited_usd_minor), "78");
      assert.equal(financialRequest[0].status, "approved");

      assert.deepEqual(applied.financialTotalsVerified, ["wallet_accounts","commission_accounts","wallet_ledger","orders","money_requests","services","support_attachments"]);

      const googleIdentity = {
        iss: "https://accounts.google.com",
        aud: "nexora-google-test-client",
        exp: String(Math.floor(Date.now() / 1000) + 3600),
        email_verified: true,
        sub: "google-import-" + crypto.randomUUID(),
        email: "google-import-" + Date.now() + "@example.invalid",
        name: "Google Import Test"
      };
      let googleVerificationCalls = 0;
      const runtime = createMysqlRuntime({
        env: {
          MYSQL_DATABASE_URL: targetUrl,
          NODE_ENV: "test",
          SESSION_SECRET: "postgres-import-session-secret-at-least-32-characters",
          APP_ORIGIN: "http://localhost"
        },
        routeDependencies: {
          googleClientId: "nexora-google-test-client",
          fetchImpl: async url => {
            googleVerificationCalls += 1;
            assert.ok(String(url).startsWith("https://oauth2.googleapis.com/tokeninfo?id_token="));
            return { ok: true, json: async () => ({ ...googleIdentity }) };
          }
        },
        logger: { error() {}, info() {}, warn() {} }
      });
      await runtime.startBackgroundJobs();
      const appServer = createServer(runtime.app);
      await new Promise(resolve => appServer.listen(0, "127.0.0.1", resolve));
      try {
        const timezone = await runtime.pool.query("SELECT @@session.time_zone AS time_zone");
        assert.equal(timezone.rows[0].time_zone, "+00:00", "MySQL runtime connections should use UTC");
        const meResponse = await fetch("http://127.0.0.1:" + appServer.address().port + "/api/me", {
          headers: { Cookie: "nexora_session=" + sessionToken }
        });
        assert.equal(meResponse.status, 200, "an imported active session should still authenticate its user");
        const meBody = await meResponse.json();
        assert.equal(meBody.user.id, userId);
        assert.equal(meBody.user.email, email);

        const googlePayload = { credential: "x".repeat(200) };
        const googleFirst = await fetch("http://127.0.0.1:" + appServer.address().port + "/api/auth/google", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(googlePayload)
        });
        assert.equal(googleFirst.status, 201, "verified Google account should be created in MySQL");
        const googleFirstBody = await googleFirst.json();
        assert.equal(googleFirstBody.user.email, googleIdentity.email);

        const googleAgain = await fetch("http://127.0.0.1:" + appServer.address().port + "/api/auth/google", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(googlePayload)
        });
        assert.equal(googleAgain.status, 200, "existing Google account should sign in without duplicate creation");
        assert.equal((await googleAgain.json()).created, false);

        googleIdentity.aud = "wrong-client-id";
        const googleWrongAudience = await fetch("http://127.0.0.1:" + appServer.address().port + "/api/auth/google", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(googlePayload)
        });
        assert.equal(googleWrongAudience.status, 401, "Google token with wrong audience must be rejected");
        assert.equal(googleVerificationCalls, 3);
      } finally {
        await new Promise(resolve => appServer.close(resolve));
        await runtime.close();
      }

      const [currencyRows] = await verify.query("SELECT usd_to_bdt_rate FROM platform_currency_settings WHERE id=TRUE");
      assert.equal(currencyRows.length, 1);
      assert.equal(Number(currencyRows[0].usd_to_bdt_rate), 128, "USD/BDT platform rate should survive import");

      assert.ok(applied.targetOnlyTablesRetained.includes("mysql_operational_marker"));
      const [operationalRows] = await verify.query("SELECT note FROM mysql_operational_marker WHERE id=1");
      assert.equal(operationalRows[0].note, "must survive application import");

      const [migrationRows] = await verify.query("SELECT COUNT(*) AS total FROM schema_migrations");
      assert.equal(Number(migrationRows[0].total), 3, "import must preserve all target migration ledger entries");
    } finally {
      await verify.end();
    }
  } finally {
    try { await source.end(); } catch {}
    if (targetCreated) {
      await root.query("DROP DATABASE IF EXISTS " + targetName);
    }
    await root.end();
  }
});
