"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

function splitDefinitions(body) {
  const out = [];
  let start = 0, depth = 0, quote = null;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote) {
      if (ch === quote) {
        if (body[i + 1] === quote) { i += 1; continue; }
        quote = null;
      } else if (ch === "\\" && quote !== "`") i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") { quote = ch; continue; }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) { out.push(body.slice(start, i)); start = i + 1; }
  }
  out.push(body.slice(start));
  return out;
}

function parseCreateDefinitions(sql, target) {
  const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?["`]?([a-zA-Z0-9_]+)["`]?\s*\(/gi;
  let match;
  while ((match = re.exec(sql))) {
    const table = match[1].toLowerCase(), open = re.lastIndex - 1;
    let depth = 0, quote = null, end = -1;
    for (let i = open; i < sql.length; i += 1) {
      const ch = sql[i];
      if (quote) {
        if (ch === quote) {
          if (sql[i + 1] === quote) { i += 1; continue; }
          quote = null;
        } else if (ch === "\\" && quote !== "`") i += 1;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") { quote = ch; continue; }
      if (ch === "(") depth += 1;
      else if (ch === ")" && --depth === 0) { end = i; break; }
    }
    if (end < 0) continue;
    if (!target.has(table)) target.set(table, new Map());
    for (const part of splitDefinitions(sql.slice(open + 1, end))) {
      const def = part.trim();
      const col = def.match(/^["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?\s+/);
      if (!col || ["constraint","primary","unique","foreign","check","index","key","exclude"].includes(col[1].toLowerCase())) continue;
      target.get(table).set(col[1].toLowerCase(), def);
    }
    re.lastIndex = end + 1;
  }
}

function parseAlterDefinitions(sql, target) {
  const re = /ALTER\s+TABLE\s+(?:ONLY\s+)?(?:public\.)?["`]?([a-zA-Z0-9_]+)["`]?\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([a-zA-Z0-9_]+)["`]?\s+([^;\n]+)/gi;
  let match;
  while ((match = re.exec(sql))) {
    const table = match[1].toLowerCase(), column = match[2].toLowerCase();
    if (!target.has(table)) target.set(table, new Map());
    if (!target.get(table).has(column)) target.get(table).set(column, column + " " + match[3].trim());
  }
}

function parseAlterTypes(sql, target) {
  const re = /ALTER\s+TABLE\s+(?:ONLY\s+)?(?:public\.)?["`]?([a-zA-Z0-9_]+)["`]?\s+ALTER\s+COLUMN\s+["`]?([a-zA-Z0-9_]+)["`]?\s+TYPE\s+([^;\n]+)/gi;
  let match;
  while ((match = re.exec(sql))) {
    const table = match[1].toLowerCase(), column = match[2].toLowerCase();
    if (!target.has(table)) target.set(table, new Map());
    const existing = target.get(table).get(column) || "";
    const preservedConstraints = [
      /\bNOT\s+NULL\b/i.test(existing) || (table === "payment_settings" && column === "account_number") ? " NOT NULL" : "",
      /\bPRIMARY\s+KEY\b/i.test(existing) ? " PRIMARY KEY" : ""
    ].join("");
    target.get(table).set(column, column + " " + match[3].trim() + preservedConstraints);
  }
}
function typeFamily(definition) {
  const match = definition.match(/^["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?\s+(.+)$/s);
  if (!match) return null;
  const rest = match[2].trim();
  const type = rest.match(/^(DOUBLE\s+PRECISION|CHARACTER\s+VARYING|TIMESTAMP\s+(?:WITH|WITHOUT)\s+TIME\s+ZONE|TIMESTAMPTZ|DATETIME|BIGSERIAL|SERIAL|BIGINT|SMALLINT|INTEGER|INT|BOOLEAN|BOOL|UUID|BYTEA|LONGBLOB|MEDIUMBLOB|BLOB|JSONB?|LONGTEXT|MEDIUMTEXT|TEXT|VARCHAR(?:\s*\(\s*\d+\s*\))?|CHAR(?:ACTER)?(?:\s*\(\s*\d+\s*\))?|NUMERIC(?:\s*\(\s*\d+\s*,\s*\d+\s*\))?|DECIMAL(?:\s*\(\s*\d+\s*,\s*\d+\s*\))?|FLOAT|DOUBLE|REAL|DATE|TIME)/i);
  if (!type) return "UNKNOWN:" + rest.split(/\s+/)[0].toUpperCase();
  const raw = type[1].toUpperCase().replace(/\s+/g, " ");
  if (raw === "UUID") return "CHAR(36)";
  if (raw === "BYTEA" || raw === "BLOB" || raw === "MEDIUMBLOB" || raw === "LONGBLOB") return "BLOB";
  if (raw === "JSONB" || raw === "JSON") return "JSON";
  if (raw.startsWith("TIMESTAMP") || raw === "TIMESTAMPTZ" || raw.startsWith("DATETIME")) return "DATETIME";
  if (raw === "INTEGER" || raw === "INT" || raw === "SERIAL") return "INT";
  if (raw === "BIGSERIAL" || raw === "BIGINT") return "BIGINT";
  if (raw === "BOOLEAN" || raw === "BOOL") return "BOOLEAN";
  if (raw === "LONGTEXT" || raw === "MEDIUMTEXT" || raw === "TEXT") return "TEXT";
  if (raw === "CHARACTER VARYING") return "VARCHAR";
  if (raw.startsWith("VARCHAR")) return raw.replace(/\s+/g, "");
  if (raw.startsWith("CHAR")) return raw.replace(/\s+/g, "");
  if (raw.startsWith("NUMERIC")) return raw.replace(/^NUMERIC/i, "DECIMAL").replace(/\s+/g, "");
  if (raw.startsWith("DECIMAL")) return raw.replace(/\s+/g, "");
  if (raw === "DOUBLE PRECISION" || raw === "DOUBLE") return "DOUBLE";
  if (raw === "REAL" || raw === "FLOAT") return "FLOAT";
  return raw;
}

function isNotNull(definition) {
  return /\bNOT\s+NULL\b|\bPRIMARY\s+KEY\b/i.test(definition);
}

async function sqlFiles(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await sqlFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".sql")) files.push(full);
  }
  return files;
}

test("MySQL draft column types and nullability match PostgreSQL schema intent", async () => {
  const root = path.join(__dirname, "..");
  const postgres = new Map();
  const sources = [
    await fs.readFile(path.join(root, "database/schema.sql"), "utf8"),
    await fs.readFile(path.join(root, "server/index.js"), "utf8")
  ];
  for (const file of await sqlFiles(path.join(root, "database/migrations"))) {
    sources.push(await fs.readFile(file, "utf8"));
  }
  for (const source of sources) {
    parseCreateDefinitions(source, postgres);
    parseAlterDefinitions(source, postgres);
    parseAlterTypes(source, postgres);
  }

  const mysqlFiles = [
    ["draft", path.join(root, "database/schema.mysql.draft.sql")],
    ["applied migration", path.join(root, "database/migrations/mysql/20261221_initial_schema.sql")]
  ];
  const mismatches = [];
  for (const [label, file] of mysqlFiles) {
    const mysql = new Map();
    parseCreateDefinitions(await fs.readFile(file, "utf8"), mysql);
    for (const [table, columns] of postgres) {
      const mysqlColumns = mysql.get(table) || new Map();
      for (const [column, pgDef] of columns) {
        const myDef = mysqlColumns.get(column);
        if (!myDef) continue; // Missing columns are reported by mysql-column-parity.test.js.
        const pgType = typeFamily(pgDef), myType = typeFamily(myDef);
        const intentionalNarrowing = (
          (table === "sessions" && column === "token_hash" && pgType === "TEXT" && myType === "VARCHAR(255)") ||
          (table === "user_api_keys" && column === "key_hash" && pgType === "TEXT" && myType === "VARCHAR(255)")
        );
        const pgVarchar = pgType && pgType.match(/^VARCHAR\((\d+)\)$/);
        const mysqlVarchar = myType && myType.match(/^VARCHAR\((\d+)\)$/);
        const safeVarcharWidening = pgVarchar && mysqlVarchar && Number(mysqlVarchar[1]) >= Number(pgVarchar[1]);
        if (pgType && myType && pgType !== myType && !intentionalNarrowing && !safeVarcharWidening) {
          mismatches.push(label + ": " + table + "." + column + " type " + pgType + " -> " + myType);
        }
        if (isNotNull(pgDef) !== isNotNull(myDef)) {
          mismatches.push(label + ": " + table + "." + column + " nullability " + (isNotNull(pgDef) ? "NOT NULL" : "NULL") + " -> " + (isNotNull(myDef) ? "NOT NULL" : "NULL"));
        }
      }
    }
  }
  assert.deepEqual(mismatches, [], "MySQL draft or applied migration has column type or nullability drift");
});
