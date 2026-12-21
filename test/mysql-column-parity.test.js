"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

function splitTopLevel(body) {
  const parts = [];
  let start = 0, depth = 0, quote = null;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote) {
      if (ch === quote) {
        if (body[i + 1] === quote) { i += 1; continue; }
        quote = null;
      } else if (ch === "\\" && quote !== "`") {
        i += 1;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") { quote = ch; continue; }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts;
}

function addCreateTableColumns(sql, tables) {
  const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?["`]?([a-zA-Z0-9_]+)["`]?\s*\(/gi;
  let match;
  while ((match = re.exec(sql))) {
    const table = match[1].toLowerCase();
    const open = re.lastIndex - 1;
    let depth = 0, quote = null, end = -1;
    for (let i = open; i < sql.length; i += 1) {
      const ch = sql[i];
      if (quote) {
        if (ch === quote) {
          if (sql[i + 1] === quote) { i += 1; continue; }
          quote = null;
        } else if (ch === "\\" && quote !== "`") {
          i += 1;
        }
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") { quote = ch; continue; }
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end < 0) continue;
    if (!tables.has(table)) tables.set(table, new Set());
    for (const part of splitTopLevel(sql.slice(open + 1, end))) {
      const column = part.trim().match(/^["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?\s+/);
      if (!column) continue;
      const name = column[1].toLowerCase();
      if (!["constraint", "primary", "unique", "foreign", "check", "index", "key", "exclude"].includes(name)) {
        tables.get(table).add(name);
      }
    }
    re.lastIndex = end + 1;
  }
}

function addAlterColumns(sql, tables) {
  const re = /ALTER\s+TABLE\s+(?:ONLY\s+)?(?:public\.)?["`]?([a-zA-Z0-9_]+)["`]?\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([a-zA-Z0-9_]+)["`]?/gi;
  let match;
  while ((match = re.exec(sql))) {
    const table = match[1].toLowerCase();
    if (!tables.has(table)) tables.set(table, new Set());
    tables.get(table).add(match[2].toLowerCase());
  }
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

test("MySQL draft includes every PostgreSQL baseline, startup, and migration column", async () => {
  const root = path.join(__dirname, "..");
  const expected = new Map();
  const postgresSources = [
    await fs.readFile(path.join(root, "database/schema.sql"), "utf8"),
    await fs.readFile(path.join(root, "server/index.js"), "utf8")
  ];
  for (const file of await sqlFiles(path.join(root, "database/migrations"))) {
    postgresSources.push(await fs.readFile(file, "utf8"));
  }
  for (const sql of postgresSources) {
    addCreateTableColumns(sql, expected);
    addAlterColumns(sql, expected);
  }

  const mysqlFiles = [
    ["draft", path.join(root, "database/schema.mysql.draft.sql")],
    ["applied migration", path.join(root, "database/migrations/mysql/20261221_initial_schema.sql")]
  ];
  const missing = [];
  for (const [label, file] of mysqlFiles) {
    const mysqlSql = await fs.readFile(file, "utf8");
    const actual = new Map();
    addCreateTableColumns(mysqlSql, actual);
    for (const [table, columns] of expected) {
      const mysqlColumns = actual.get(table) || new Set();
      for (const column of columns) {
        if (!mysqlColumns.has(column)) missing.push(label + ": " + table + "." + column);
      }
    }
  }
  assert.deepEqual(missing, [], "MySQL draft or applied migration is missing PostgreSQL runtime columns");
});
