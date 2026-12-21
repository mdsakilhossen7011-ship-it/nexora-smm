"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { Client } = require("pg");
const mysql = require("mysql2/promise");
const { parseMysqlUrl, runImport } = require("../scripts/mysql-import-postgres");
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

    await source.connect();
    const schemaSql = await fs.readFile(path.join(__dirname, "../database/schema.sql"), "utf8");
    await source.query(schemaSql);
    await source.query("INSERT INTO currency_settings(id,usd_to_bdt_rate) VALUES(TRUE,128) ON CONFLICT(id) DO NOTHING");
    await source.query("INSERT INTO referral_settings(id,commission_percent,enabled) VALUES(TRUE,5,FALSE) ON CONFLICT(id) DO NOTHING");
    await source.query("INSERT INTO crypto_payment_settings(id) VALUES(TRUE) ON CONFLICT(id) DO NOTHING");
    // Replay additive DDL from the production PostgreSQL entry point.
    const postgresRuntimeSource = await fs.readFile(path.join(__dirname, "../server/index.js"), "utf8");
    const startupDdl = [];
    const queryLiteral = /pool\.query\("((?:\\.|[^"\\])*)"\)/g;
    let ddlMatch;
    while ((ddlMatch = queryLiteral.exec(postgresRuntimeSource))) {
      const statement = JSON.parse('"' + ddlMatch[1] + '"');
      if (/^(?:CREATE\s+TABLE|CREATE\s+(?:UNIQUE\s+)?INDEX|ALTER\s+TABLE)\b/i.test(statement.trim())) {
        startupDdl.push(statement);
      }
    }
    for (const statement of startupDdl) await source.query(statement);
    assert.ok(startupDdl.length >= 20, "fixture should replay PostgreSQL runtime startup DDL");

    const migrationDirectory = path.join(__dirname, "../database/migrations");
    const migrationFiles = (await fs.readdir(migrationDirectory)).filter(name => name.endsWith(".sql")).sort();
    for (const migrationFile of migrationFiles) {
      const migrationSql = await fs.readFile(path.join(migrationDirectory, migrationFile), "utf8");
      await source.query(migrationSql);
    }
    const preparationSql = await fs.readFile(
      path.join(__dirname, "../database/migrations/20261206_usd_wallet_preparation.sql"),
      "utf8"
    );
    await source.query(preparationSql);

    const userId = crypto.randomUUID();
    const ticketId = crypto.randomUUID();
    const messageId = crypto.randomUUID();
    const attachmentId = crypto.randomUUID();
    const auditId = crypto.randomUUID();
    const attachmentBytes = Buffer.from([0, 1, 2, 127, 128, 255, 10, 13]);
    const email = "postgres-import-" + Date.now() + "@example.invalid";

    await source.query(
      "INSERT INTO users (id,full_name,username,email,password_hash,role,status,referral_code) VALUES ($1,$2,$3,$4,$5,'user','active',$6)",
      [userId, "PostgreSQL Import User", "pgimport_" + Date.now().toString(36), email, "$2b$12$fixture-password-hash", "PGIMPORT" + Date.now().toString(36).toUpperCase()]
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

    // Reproduce the PostgreSQL runtime's startup DDL and seed sequence.
    const serverSource = await fs.readFile(path.join(__dirname, "../server/index.js"), "utf8");
    const startupStart = serverSource.indexOf("const port=Number(process.env.PORT||4000);");
    const startupEnd = serverSource.indexOf("const server=app.listen", startupStart);
    assert.ok(startupStart >= 0 && startupEnd > startupStart, "PostgreSQL startup DDL block must be detectable");
    const startupBlock = serverSource.slice(startupStart, startupEnd);
    const startupStatements = [...startupBlock.matchAll(/pool\\.query\\("([^"]+)"\\)/g)].map(match => match[1]);
    assert.ok(startupStatements.length >= 25, "fixture should apply the PostgreSQL startup DDL and seed statements");
    for (const statement of startupStatements) await source.query(statement);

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
      tables: selectedTables,
      batchSize: 2,
      apply: true,
      replaceTarget: true,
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

      const [migrationRows] = await verify.query("SELECT COUNT(*) AS total FROM schema_migrations");
      assert.equal(Number(migrationRows[0].total), 2, "import must preserve the target migration ledger");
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
