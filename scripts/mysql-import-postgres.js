"use strict";

require("dotenv").config();

// Guarded PostgreSQL -> MySQL data transfer. Dry-run is the default.
// Applying replaces only the selected target application tables; schema_migrations is preserved.

const { Client } = require("pg");
const pgTypes = require("pg").types;
const mysql = require("mysql2/promise");

const INITIAL_SCHEMA_VERSION = "20261221_initial_schema.sql";
const STARTUP_SCHEMA_VERSION = "20261221_startup_data_backfill.sql";
const DEFAULT_BATCH_SIZE = 250;

function parseArgs(argv = process.argv) {
  const options = {
    apply: false,
    replaceTarget: false,
    sourceBackupVerified: false,
    confirmTarget: "",
    tables: null,
    batchSize: DEFAULT_BATCH_SIZE
  };
  for (const arg of argv.slice(2)) {
    if (arg === "--apply") options.apply = true;
    else if (arg === "--replace-target") options.replaceTarget = true;
    else if (arg === "--source-backup-verified") options.sourceBackupVerified = true;
    else if (arg.startsWith("--confirm-target=")) options.confirmTarget = arg.slice("--confirm-target=".length);
    else if (arg.startsWith("--tables=")) {
      options.tables = arg.slice("--tables=".length).split(",").map(value => value.trim()).filter(Boolean);
    } else if (arg.startsWith("--batch-size=")) {
      options.batchSize = Number(arg.slice("--batch-size=".length));
    } else if (arg === "--dry-run") options.apply = false;
    else throw new Error("Unknown import option: " + arg);
  }
  if (!Number.isInteger(options.batchSize) || options.batchSize < 1 || options.batchSize > 2000) {
    throw new Error("--batch-size must be an integer from 1 to 2000.");
  }
  if (options.tables && options.tables.some(name => !/^[a-zA-Z0-9_]+$/.test(name) || name === "schema_migrations")) {
    throw new Error("--tables contains an invalid or reserved table name.");
  }
  return options;
}

function quoteMysql(identifier) {
  if (!/^[a-zA-Z0-9_]+$/.test(identifier)) throw new Error("Unsafe MySQL identifier: " + identifier);
  return "`" + identifier + "`";
}

function quotePostgres(identifier) {
  if (!/^[a-zA-Z0-9_]+$/.test(identifier)) throw new Error("Unsafe PostgreSQL identifier: " + identifier);
  return '"' + identifier + '"';
}

function parseMysqlUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error("MYSQL_DATABASE_URL must be a valid mysql:// URL."); }
  if (!["mysql:", "mysql2:"].includes(url.protocol) || !url.hostname || !url.username || !url.pathname || url.pathname === "/") {
    throw new Error("MYSQL_DATABASE_URL must include mysql://, username, host, and database name.");
  }
  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  return {
    database,
    config: {
      host: url.hostname,
      port: Number(url.port || 3306),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database,
      charset: "utf8mb4",
      timezone: "Z",
      supportBigNumbers: true,
      bigNumberStrings: true,
      multipleStatements: false
    }
  };
}

function makePgTypes() {
  return {
    getTypeParser(oid, format) {
      if (oid === 1114 || oid === 1184) return value => value;
      return pgTypes.getTypeParser(oid, format);
    }
  };
}

function convertValue(value, sourceType) {
  if (value === null || value === undefined) return null;
  if (sourceType === "bytea") return Buffer.isBuffer(value) ? value : Buffer.from(value);
  if (sourceType === "json" || sourceType === "jsonb" || sourceType === "ARRAY") {
    return typeof value === "string" ? value : JSON.stringify(value);
  }
  if (sourceType === "timestamp with time zone") {
    if (value === "infinity" || value === "-infinity") throw new Error("PostgreSQL infinity timestamps cannot be represented in MySQL DATETIME.");
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error("Invalid PostgreSQL timestamptz value encountered.");
    return date.toISOString().slice(0, 23).replace("T", " ");
  }
  if (sourceType === "timestamp without time zone") {
    if (value === "infinity" || value === "-infinity") throw new Error("PostgreSQL infinity timestamps cannot be represented in MySQL DATETIME.");
    return String(value).replace("T", " ").slice(0, 23);
  }
  if (value instanceof Date) return value.toISOString().slice(0, 23).replace("T", " ");
  if (typeof value === "bigint") return value.toString();
  return value;
}

async function listSourceTables(source) {
  const result = await source.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name"
  );
  return result.rows.map(row => row.table_name);
}

async function listTargetTables(target) {
  const [rows] = await target.query(
    "SELECT TABLE_NAME FROM information_schema.tables WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE' AND TABLE_NAME<>'schema_migrations' ORDER BY TABLE_NAME"
  );
  return rows.map(row => row.TABLE_NAME);
}

async function getSourceColumns(source, table) {
  const result = await source.query(
    "SELECT column_name,data_type,is_generated,ordinal_position FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position",
    [table]
  );
  return result.rows.filter(row => row.is_generated !== "ALWAYS");
}

async function getTargetColumns(target, table) {
  const [rows] = await target.query(
    "SELECT COLUMN_NAME,DATA_TYPE,EXTRA,GENERATION_EXPRESSION,ORDINAL_POSITION FROM information_schema.columns WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION",
    [table]
  );
  return rows.filter(row => !/(?:VIRTUAL|STORED)\s+GENERATED/i.test(row.EXTRA || ""));
}

async function getPrimaryKeyColumns(source, table) {
  const result = await source.query(
    "SELECT kcu.column_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON kcu.constraint_name=tc.constraint_name AND kcu.table_schema=tc.table_schema AND kcu.table_name=tc.table_name WHERE tc.table_schema='public' AND tc.table_name=$1 AND tc.constraint_type='PRIMARY KEY' ORDER BY kcu.ordinal_position",
    [table]
  );
  return result.rows.map(row => row.column_name);
}

async function countSourceRows(source, table) {
  const result = await source.query("SELECT COUNT(*)::text AS total FROM public." + quotePostgres(table));
  return BigInt(result.rows[0].total);
}

async function countTargetRows(target, table) {
  const [rows] = await target.query("SELECT COUNT(*) AS total FROM " + quoteMysql(table));
  return BigInt(String(rows[0].total));
}

async function preflightSourceDuplicates(source, selectedTables) {
  const checks = [
    {
      table: "users",
      label: "case-insensitive duplicate user emails",
      sql: "SELECT COUNT(*)::text AS total FROM (SELECT LOWER(email) FROM users GROUP BY LOWER(email) HAVING COUNT(*)>1) d"
    },
    {
      table: "users",
      label: "case-insensitive duplicate usernames",
      sql: "SELECT COUNT(*)::text AS total FROM (SELECT LOWER(username) FROM users GROUP BY LOWER(username) HAVING COUNT(*)>1) d"
    },
    {
      table: "users",
      label: "case-insensitive duplicate referral codes",
      sql: "SELECT COUNT(*)::text AS total FROM (SELECT UPPER(referral_code) FROM users WHERE referral_code IS NOT NULL GROUP BY UPPER(referral_code) HAVING COUNT(*)>1) d"
    },
    {
      table: "money_requests",
      label: "duplicate case-insensitive deposit transaction IDs within the same payment method",
      // Match PostgreSQL's existing unique index: (method, lower(trx_id))
      // for deposit rows with a non-NULL trx_id. Different payment methods
      // may legitimately reuse the same provider transaction reference.
      sql: "SELECT COUNT(*)::text AS total FROM (SELECT method, LOWER(trx_id) FROM money_requests WHERE request_type='deposit' AND trx_id IS NOT NULL GROUP BY method, LOWER(trx_id) HAVING COUNT(*)>1) d"
    },
    {
      table: "sessions",
      label: "duplicate session token hashes",
      sql: "SELECT COUNT(*)::text AS total FROM (SELECT token_hash FROM sessions GROUP BY token_hash HAVING COUNT(*)>1) d"
    },
    {
      table: "user_api_keys",
      label: "duplicate developer API key hashes",
      sql: "SELECT COUNT(*)::text AS total FROM (SELECT key_hash FROM user_api_keys GROUP BY key_hash HAVING COUNT(*)>1) d"
    },
    {
      table: "support_attachments",
      label: "duplicate support attachment public IDs",
      sql: "SELECT COUNT(*)::text AS total FROM (SELECT public_id FROM support_attachments GROUP BY public_id HAVING COUNT(*)>1) d"
    }
  ];
  const problems = [];
  for (const check of checks) {
    if (!selectedTables.has(check.table)) continue;
    const result = await source.query(check.sql);
    const count = BigInt(result.rows[0].total);
    if (count > 0n) problems.push({ check: check.label, duplicateGroups: count.toString() });
  }
  if (problems.length) {
    throw new Error("Source-data uniqueness preflight failed: " + JSON.stringify(problems));
  }
}

async function preflightSourceLengthLimits(source, selectedTables) {
  const checks = [
    {
      table: "sessions",
      label: "session token hashes longer than MySQL VARCHAR(255)",
      sql: "SELECT COUNT(*)::text AS total FROM sessions WHERE LENGTH(token_hash)>255"
    },
    {
      table: "user_api_keys",
      label: "developer API key hashes longer than MySQL VARCHAR(255)",
      sql: "SELECT COUNT(*)::text AS total FROM user_api_keys WHERE LENGTH(key_hash)>255"
    }
  ];
  const problems = [];
  for (const check of checks) {
    if (!selectedTables.has(check.table)) continue;
    const result = await source.query(check.sql);
    const count = BigInt(result.rows[0].total);
    if (count > 0n) problems.push({ check: check.label, rows: count.toString() });
  }
  if (problems.length) {
    throw new Error("Source-data length preflight failed: " + JSON.stringify(problems));
  }
}

async function validateForeignKeys(target, selectedTables) {
  const [constraints] = await target.query(
    "SELECT TABLE_NAME,CONSTRAINT_NAME,GROUP_CONCAT(COLUMN_NAME ORDER BY ORDINAL_POSITION) AS CHILD_COLUMNS,REFERENCED_TABLE_NAME,GROUP_CONCAT(REFERENCED_COLUMN_NAME ORDER BY ORDINAL_POSITION) AS PARENT_COLUMNS FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL GROUP BY TABLE_NAME,CONSTRAINT_NAME,REFERENCED_TABLE_NAME"
  );
  for (const fk of constraints) {
    const child = fk.TABLE_NAME;
    const parent = fk.REFERENCED_TABLE_NAME;
    if (!selectedTables.has(child) && !selectedTables.has(parent)) continue;
    const childColumns = String(fk.CHILD_COLUMNS).split(",");
    const parentColumns = String(fk.PARENT_COLUMNS).split(",");
    if (childColumns.length !== parentColumns.length) throw new Error("Malformed foreign-key metadata for " + child + "." + fk.CONSTRAINT_NAME);
    const join = childColumns.map((column, i) =>
      "c." + quoteMysql(column) + "=p." + quoteMysql(parentColumns[i])
    ).join(" AND ");
    const allPresent = childColumns.map(column => "c." + quoteMysql(column) + " IS NOT NULL").join(" AND ");
    const [rows] = await target.query(
      "SELECT COUNT(*) AS total FROM " + quoteMysql(child) + " c LEFT JOIN " + quoteMysql(parent) + " p ON " + join +
      " WHERE " + allPresent + " AND p." + quoteMysql(parentColumns[0]) + " IS NULL"
    );
    if (BigInt(String(rows[0].total)) > 0n) {
      throw new Error("Foreign-key preflight found orphan rows in " + child + "." + fk.CONSTRAINT_NAME);
    }
  }
}

async function validateCriticalFinancialTotals(source, target, selectedTables) {
  const checks = [
    {
      table: "wallet_accounts",
      pg: "SELECT COUNT(*)::text AS rows_total,COALESCE(SUM(balance_minor),0)::text AS balance_minor,COALESCE(SUM(total_spent_minor),0)::text AS total_spent_minor,COALESCE(SUM(balance_usd_minor),0)::text AS balance_usd_minor,COALESCE(SUM(total_spent_usd_minor),0)::text AS total_spent_usd_minor FROM wallet_accounts",
      my: "SELECT CAST(COUNT(*) AS CHAR) AS rows_total,CAST(COALESCE(SUM(balance_minor),0) AS CHAR) AS balance_minor,CAST(COALESCE(SUM(total_spent_minor),0) AS CHAR) AS total_spent_minor,CAST(COALESCE(SUM(balance_usd_minor),0) AS CHAR) AS balance_usd_minor,CAST(COALESCE(SUM(total_spent_usd_minor),0) AS CHAR) AS total_spent_usd_minor FROM wallet_accounts",
      fields: ["rows_total","balance_minor","total_spent_minor","balance_usd_minor","total_spent_usd_minor"]
    },
    {
      table: "commission_accounts",
      pg: "SELECT COUNT(*)::text AS rows_total,COALESCE(SUM(balance_minor),0)::text AS balance_minor,COALESCE(SUM(balance_usd_minor),0)::text AS balance_usd_minor FROM commission_accounts",
      my: "SELECT CAST(COUNT(*) AS CHAR) AS rows_total,CAST(COALESCE(SUM(balance_minor),0) AS CHAR) AS balance_minor,CAST(COALESCE(SUM(balance_usd_minor),0) AS CHAR) AS balance_usd_minor FROM commission_accounts",
      fields: ["rows_total","balance_minor","balance_usd_minor"]
    },
    {
      table: "wallet_ledger",
      pg: "SELECT COUNT(*)::text AS rows_total,COALESCE(SUM(amount_minor),0)::text AS amount_minor,COALESCE(SUM(amount_usd_minor),0)::text AS amount_usd_minor FROM wallet_ledger",
      my: "SELECT CAST(COUNT(*) AS CHAR) AS rows_total,CAST(COALESCE(SUM(amount_minor),0) AS CHAR) AS amount_minor,CAST(COALESCE(SUM(amount_usd_minor),0) AS CHAR) AS amount_usd_minor FROM wallet_ledger",
      fields: ["rows_total","amount_minor","amount_usd_minor"]
    },
    {
      table: "orders",
      pg: "SELECT COUNT(*)::text AS rows_total,COALESCE(SUM(charge_minor),0)::text AS charge_minor,COALESCE(SUM(charge_usd_minor),0)::text AS charge_usd_minor FROM orders",
      my: "SELECT CAST(COUNT(*) AS CHAR) AS rows_total,CAST(COALESCE(SUM(charge_minor),0) AS CHAR) AS charge_minor,CAST(COALESCE(SUM(charge_usd_minor),0) AS CHAR) AS charge_usd_minor FROM orders",
      fields: ["rows_total","charge_minor","charge_usd_minor"]
    },
    {
      table: "money_requests",
      pg: "SELECT COUNT(*)::text AS rows_total,COALESCE(SUM(amount_minor),0)::text AS amount_minor,COALESCE(SUM(credited_usd_minor),0)::text AS credited_usd_minor,COALESCE(SUM(debited_usd_minor),0)::text AS debited_usd_minor FROM money_requests",
      my: "SELECT CAST(COUNT(*) AS CHAR) AS rows_total,CAST(COALESCE(SUM(amount_minor),0) AS CHAR) AS amount_minor,CAST(COALESCE(SUM(credited_usd_minor),0) AS CHAR) AS credited_usd_minor,CAST(COALESCE(SUM(debited_usd_minor),0) AS CHAR) AS debited_usd_minor FROM money_requests",
      fields: ["rows_total","amount_minor","credited_usd_minor","debited_usd_minor"]
    },
    {
      table: "services",
      pg: "SELECT COUNT(*)::text AS rows_total,COALESCE(SUM(price_per_1000_minor),0)::text AS price_per_1000_minor,COALESCE(SUM(cost_per_1000_minor),0)::text AS cost_per_1000_minor,COALESCE(SUM(price_usd_minor),0)::text AS price_usd_minor,COALESCE(SUM(cost_usd_minor),0)::text AS cost_usd_minor FROM services",
      my: "SELECT CAST(COUNT(*) AS CHAR) AS rows_total,CAST(COALESCE(SUM(price_per_1000_minor),0) AS CHAR) AS price_per_1000_minor,CAST(COALESCE(SUM(cost_per_1000_minor),0) AS CHAR) AS cost_per_1000_minor,CAST(COALESCE(SUM(price_usd_minor),0) AS CHAR) AS price_usd_minor,CAST(COALESCE(SUM(cost_usd_minor),0) AS CHAR) AS cost_usd_minor FROM services",
      fields: ["rows_total","price_per_1000_minor","cost_per_1000_minor","price_usd_minor","cost_usd_minor"]
    },
    {
      table: "support_attachments",
      pg: "SELECT COUNT(*)::text AS rows_total,COALESCE(SUM(bytes),0)::text AS bytes_total,COALESCE(SUM(OCTET_LENGTH(data)),0)::text AS data_bytes FROM support_attachments",
      my: "SELECT CAST(COUNT(*) AS CHAR) AS rows_total,CAST(COALESCE(SUM(bytes),0) AS CHAR) AS bytes_total,CAST(COALESCE(SUM(OCTET_LENGTH(data)),0) AS CHAR) AS data_bytes FROM support_attachments",
      fields: ["rows_total","bytes_total","data_bytes"]
    }
  ];
  const verified = [];
  for (const check of checks) {
    if (!selectedTables.has(check.table)) continue;
    const sourceResult = await source.query(check.pg);
    const [targetRows] = await target.query(check.my);
    for (const field of check.fields) {
      const sourceValue = BigInt(String(sourceResult.rows[0][field] ?? "0"));
      const targetValue = BigInt(String(targetRows[0][field] ?? "0"));
      if (sourceValue !== targetValue) {
        throw new Error("Financial integrity check failed for " + check.table + "." + field + ": PostgreSQL " + sourceValue + ", MySQL " + targetValue);
      }
    }
    verified.push(check.table);
  }
  return verified;
}

async function runImport({
  sourceUrl = process.env.SOURCE_DATABASE_URL,
  mysqlUrl = process.env.MYSQL_DATABASE_URL,
  apply = false,
  replaceTarget = false,
  sourceBackupVerified = false,
  confirmTarget = "",
  tables = null,
  batchSize = DEFAULT_BATCH_SIZE,
  pgClientFactory = options => new Client(options),
  mysqlConnectionFactory = config => mysql.createConnection(config)
} = {}) {
  if (!sourceUrl) throw new Error("SOURCE_DATABASE_URL is required for PostgreSQL export/import.");
  if (!mysqlUrl) throw new Error("MYSQL_DATABASE_URL is required for the MySQL target.");
  const targetInfo = parseMysqlUrl(mysqlUrl);
  if (apply && !sourceBackupVerified) {
    throw new Error("Refusing to write: create and verify a fresh PostgreSQL dump first, then add --source-backup-verified.");
  }
  if (apply && !replaceTarget) throw new Error("Refusing to write: add --replace-target to explicitly authorize replacing target application tables.");
  if (apply && confirmTarget !== targetInfo.database) {
    throw new Error("Refusing to write: --confirm-target must exactly match the MySQL database name.");
  }

  const source = pgClientFactory({ connectionString: sourceUrl, types: makePgTypes(), application_name: "nexora-mysql-import" });
  const target = await mysqlConnectionFactory(targetInfo.config);
  let sourceTransaction = false;
  let targetTransaction = false;
  let foreignKeysDisabled = false;
  try {
    await source.connect();
    await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    sourceTransaction = true;
    await source.query("SET TIME ZONE 'UTC'");

    const [migrationRows] = await target.query(
      "SELECT version FROM schema_migrations WHERE version IN (?,?)",
      [INITIAL_SCHEMA_VERSION, STARTUP_SCHEMA_VERSION]
    );
    const appliedMigrations = new Set(migrationRows.map(row => row.version));
    if (!appliedMigrations.has(INITIAL_SCHEMA_VERSION) || !appliedMigrations.has(STARTUP_SCHEMA_VERSION)) {
      throw new Error("Target schema is not initialized. Run npm run db:mysql:migrate first.");
    }

    const sourceTables = await listSourceTables(source);
    const targetTables = await listTargetTables(target);
    const selected = tables ? [...new Set(tables)] : sourceTables;
    const selectedSet = new Set(selected);
    if (!selected.length) throw new Error("No source application tables were selected.");
    const sourceSet = new Set(sourceTables);
    const targetSet = new Set(targetTables);
    const missingSource = selected.filter(table => !sourceSet.has(table));
    const missingTarget = selected.filter(table => !targetSet.has(table));
    if (missingSource.length || missingTarget.length) {
      throw new Error("Table parity failed. Missing in PostgreSQL: " + missingSource.join(", ") + "; missing in MySQL: " + missingTarget.join(", "));
    }
    if (!tables) {
      const sourceOnly = sourceTables.filter(table => !targetSet.has(table));
      if (sourceOnly.length) {
        throw new Error("Full table parity failed. PostgreSQL tables missing in MySQL: " + sourceOnly.join(", "));
      }
    }

    const plans = [];
    for (const table of selected) {
      const [sourceColumns, targetColumns] = await Promise.all([
        getSourceColumns(source, table),
        getTargetColumns(target, table)
      ]);
      const sourceNames = sourceColumns.map(column => column.column_name);
      const targetNames = targetColumns.map(column => column.COLUMN_NAME);
      const missingColumns = sourceNames.filter(name => !targetNames.includes(name));
      const extraColumns = targetNames.filter(name => !sourceNames.includes(name));
      if (missingColumns.length || extraColumns.length) {
        throw new Error("Column parity failed for " + table + ". Missing in MySQL: " + missingColumns.join(", ") + "; extra in MySQL: " + extraColumns.join(", "));
      }
      const sourceCount = await countSourceRows(source, table);
      const targetCount = await countTargetRows(target, table);
      plans.push({
        table,
        columns: sourceColumns,
        primaryKey: await getPrimaryKeyColumns(source, table),
        sourceCount,
        targetCount
      });
    }

    await preflightSourceDuplicates(source, selectedSet);
    await preflightSourceLengthLimits(source, selectedSet);
    const summary = {
      mode: apply ? "apply" : "dry-run",
      targetDatabase: targetInfo.database,
      tableCount: plans.length,
      targetOnlyTablesRetained: tables ? [] : targetTables.filter(table => !sourceSet.has(table)),
      tables: plans.map(plan => ({
        table: plan.table,
        columns: plan.columns.length,
        sourceRows: plan.sourceCount.toString(),
        targetRowsBefore: plan.targetCount.toString()
      }))
    };

    if (!apply) return summary;

    await target.query("SET FOREIGN_KEY_CHECKS=0");
    foreignKeysDisabled = true;
    await target.beginTransaction();
    targetTransaction = true;
    for (const plan of plans) {
      await target.query("DELETE FROM " + quoteMysql(plan.table));
    }

    for (const plan of plans) {
      const columnNames = plan.columns.map(column => column.column_name);
      const pgColumns = columnNames.map(quotePostgres).join(",");
      const mysqlColumns = columnNames.map(quoteMysql).join(",");
      const orderBy = plan.primaryKey.length
        ? " ORDER BY " + plan.primaryKey.map(quotePostgres).join(",")
        : " ORDER BY ctid";
      let offset = 0;
      let copied = 0n;
      // Binary support attachments can be large; move them one row per INSERT to stay under packet limits.
      const tableBatchSize = plan.table === "support_attachments" ? 1 : batchSize;
      while (true) {
        const result = await source.query(
          "SELECT " + pgColumns + " FROM public." + quotePostgres(plan.table) + orderBy + " LIMIT $1 OFFSET $2",
          [tableBatchSize, offset]
        );
        if (!result.rows.length) break;
        const placeholders = result.rows.map(() => "(" + columnNames.map(() => "?").join(",") + ")").join(",");
        const values = [];
        for (const row of result.rows) {
          for (const column of plan.columns) values.push(convertValue(row[column.column_name], column.data_type));
        }
        await target.execute(
          "INSERT INTO " + quoteMysql(plan.table) + " (" + mysqlColumns + ") VALUES " + placeholders,
          values
        );
        copied += BigInt(result.rows.length);
        offset += result.rows.length;
      }
      if (copied !== plan.sourceCount) {
        throw new Error("Copied row count mismatch for " + plan.table + ": source " + plan.sourceCount + ", copied " + copied);
      }
    }

    await validateForeignKeys(target, selectedSet);
    const financialTotalsVerified = await validateCriticalFinancialTotals(source, target, selectedSet);
    for (const plan of plans) {
      const after = await countTargetRows(target, plan.table);
      if (after !== plan.sourceCount) {
        throw new Error("Post-import row count mismatch for " + plan.table + ": source " + plan.sourceCount + ", target " + after);
      }
    }
    await target.query("SET FOREIGN_KEY_CHECKS=1");
    foreignKeysDisabled = false;
    await target.commit();
    targetTransaction = false;
    summary.tables = plans.map(plan => ({ table: plan.table, rowsImported: plan.sourceCount.toString() }));
    summary.financialTotalsVerified = financialTotalsVerified;
    summary.applied = true;
    return summary;
  } catch (error) {
    if (targetTransaction) {
      try { await target.rollback(); } catch {}
    }
    if (foreignKeysDisabled) {
      try { await target.query("SET FOREIGN_KEY_CHECKS=1"); } catch {}
    }
    throw error;
  } finally {
    if (sourceTransaction) {
      try { await source.query("ROLLBACK"); } catch {}
    }
    try { await source.end(); } catch {}
    await target.end();
  }
}

async function main() {
  const options = parseArgs(process.argv);
  const summary = await runImport({
    sourceUrl: process.env.SOURCE_DATABASE_URL,
    mysqlUrl: process.env.MYSQL_DATABASE_URL,
    ...options
  });
  console.log(JSON.stringify(summary, null, 2));
}

if (require.main === module) {
  main().catch(error => {
    console.error("PostgreSQL to MySQL import failed:", error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs,
  parseMysqlUrl,
  convertValue,
  preflightSourceDuplicates,
  preflightSourceLengthLimits,
  validateCriticalFinancialTotals,
  runImport
};
