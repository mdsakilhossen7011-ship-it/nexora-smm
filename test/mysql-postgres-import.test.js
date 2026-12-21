"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseArgs,
  parseMysqlUrl,
  convertValue,
  preflightSourceLengthLimits,
  validateCriticalFinancialTotals,
  runImport
} = require("../scripts/mysql-import-postgres");

test("PostgreSQL importer rejects mismatched wallet financial totals", async () => {
  const source = {
    query: async () => ({
      rows: [{
        rows_total: "1",
        balance_minor: "500",
        total_spent_minor: "125",
        balance_usd_minor: "4",
        total_spent_usd_minor: "1"
      }]
    })
  };
  const target = {
    query: async () => [[{
      rows_total: "1",
      balance_minor: "499",
      total_spent_minor: "125",
      balance_usd_minor: "4",
      total_spent_usd_minor: "1"
    }], []]
  };
  await assert.rejects(
    validateCriticalFinancialTotals(source, target, new Set(["wallet_accounts"])),
    /Financial integrity check failed for wallet_accounts\.balance_minor/
  );
});

test("PostgreSQL importer defaults to a non-destructive dry run", () => {
  const options = parseArgs(["node", "scripts/mysql-import-postgres.js"]);
  assert.equal(options.apply, false);
  assert.equal(options.replaceTarget, false);
  assert.equal(options.batchSize, 250);
});

test("PostgreSQL importer refuses writes without a verified source backup", async () => {
  let openedSource = false;
  let openedTarget = false;
  await assert.rejects(
    runImport({
      sourceUrl: "postgres://user:pass@localhost/source",
      mysqlUrl: "mysql://user:pass@localhost/nexora_stage",
      apply: true,
      replaceTarget: true,
      confirmTarget: "nexora_stage",
      pgClientFactory: () => { openedSource = true; throw new Error("must not open source"); },
      mysqlConnectionFactory: () => { openedTarget = true; throw new Error("must not open target"); }
    }),
    /create and verify a fresh PostgreSQL dump first/
  );
  assert.equal(openedSource, false);
  assert.equal(openedTarget, false);
});

test("PostgreSQL importer requires explicit target confirmation for writes", () => {
  const options = parseArgs([
    "node", "scripts/mysql-import-postgres.js",
    "--apply", "--replace-target", "--source-backup-verified", "--confirm-target=nexora_stage",
    "--tables=users,sessions", "--batch-size=100"
  ]);
  assert.equal(options.apply, true);
  assert.equal(options.replaceTarget, true);
  assert.equal(options.sourceBackupVerified, true);
  assert.equal(options.confirmTarget, "nexora_stage");
  assert.deepEqual(options.tables, ["users", "sessions"]);
  assert.equal(options.batchSize, 100);
  assert.throws(() => parseArgs(["node", "import.js", "--tables=users;DROP"]), /invalid or reserved/);
});

test("MySQL URL parser safely decodes credentials and target database name", () => {
  const parsed = parseMysqlUrl("mysql://nexora:p%40ss%3Aword@127.0.0.1:3307/nexora_stage");
  assert.equal(parsed.database, "nexora_stage");
  assert.equal(parsed.config.password, "p@ss:word");
  assert.equal(parsed.config.port, 3307);
  assert.equal(parsed.config.timezone, "Z");
});

test("PostgreSQL values convert safely for MySQL JSON, binary, bigint, and timestamps", () => {
  assert.equal(convertValue({ ok: true }, "jsonb"), '{"ok":true}');
  const bytes = Buffer.from([0, 1, 2, 255]);
  assert.deepEqual(convertValue(bytes, "bytea"), bytes);
  assert.equal(convertValue(9007199254740993n, "int8"), "9007199254740993");
  assert.equal(convertValue("2026-12-21 10:11:12.123456", "timestamp without time zone"), "2026-12-21 10:11:12.123");
  assert.equal(convertValue(null, "text"), null);
});

test("PostgreSQL importer refuses an apply without replace-target and exact DB confirmation", async () => {
  await assert.rejects(runImport({
    sourceUrl: "postgres://user:pass@127.0.0.1/source",
    mysqlUrl: "mysql://user:pass@127.0.0.1/target",
    apply: true,
    replaceTarget: false,
    sourceBackupVerified: true,
    confirmTarget: "target",
    pgClientFactory: () => { throw new Error("should not connect"); },
    mysqlConnectionFactory: () => { throw new Error("should not connect"); }
  }), /add --replace-target/);

  await assert.rejects(runImport({
    sourceUrl: "postgres://user:pass@127.0.0.1/source",
    mysqlUrl: "mysql://user:pass@127.0.0.1/target",
    apply: true,
    replaceTarget: true,
    sourceBackupVerified: true,
    confirmTarget: "wrong-target",
    pgClientFactory: () => { throw new Error("should not connect"); },
    mysqlConnectionFactory: () => { throw new Error("should not connect"); }
  }), /must exactly match/);
});


test("PostgreSQL importer rejects token hashes that would exceed bounded MySQL columns", async () => {
  await assert.rejects(
    preflightSourceLengthLimits({
      query: async () => ({ rows: [{ total: "2" }] })
    }, new Set(["sessions"])),
    /Source-data length preflight failed/
  );
});
