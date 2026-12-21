"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

function declaredTables(sql) {
  return [...sql.matchAll(
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?["`]?([a-zA-Z0-9_]+)["`]?\s*\(/gi
  )].map(match => match[1]);
}

test("MySQL draft and applied migration include every PostgreSQL baseline and startup table", async () => {
  const root = path.join(__dirname, "..", "database");
  const [postgresSql, startupSql, draftSql, migrationSql] = await Promise.all([
    fs.readFile(path.join(root, "schema.sql"), "utf8"),
    fs.readFile(path.join(__dirname, "..", "server", "index.js"), "utf8"),
    fs.readFile(path.join(root, "schema.mysql.draft.sql"), "utf8"),
    fs.readFile(path.join(root, "migrations/mysql/20261221_initial_schema.sql"), "utf8")
  ]);
  const postgresTables = [...new Set([...declaredTables(postgresSql), ...declaredTables(startupSql)])];
  assert.ok(postgresTables.length > 0, "PostgreSQL schema and startup table declarations must be detectable");
  const missing = [];
  for (const [label, sql] of [["draft", draftSql], ["applied migration", migrationSql]]) {
    const mysqlTables = new Set(declaredTables(sql));
    for (const table of postgresTables) if (!mysqlTables.has(table)) missing.push(label + ": " + table);
  }
  assert.deepEqual(missing, [], "MySQL draft or applied migration is missing a PostgreSQL schema/startup table");

  // Extra MySQL tables are intentional operational/runtime additions.
});


function splitTopLevel(body) {
  const parts = [];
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
    else if (ch === "," && depth === 0) { parts.push(body.slice(start, i)); start = i + 1; }
  }
  parts.push(body.slice(start));
  return parts;
}

function createTableBlocks(sql) {
  const blocks = [];
  const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?["`]?([a-zA-Z0-9_]+)["`]?\s*\(/gi;
  let match;
  while ((match = re.exec(sql))) {
    const open = re.lastIndex - 1;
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
    if (end >= 0) {
      blocks.push({ table: match[1].toLowerCase(), body: sql.slice(open + 1, end) });
      re.lastIndex = end + 1;
    }
  }
  return blocks;
}

function normalizedColumnList(value) {
  return value.split(",").map(item => item.trim().replace(/^[`"]|[`"]$/g, "").toLowerCase());
}

function foreignKeyEdges(sql) {
  const edges = new Set();
  for (const { table, body } of createTableBlocks(sql)) {
    for (const part of splitTopLevel(body)) {
      const def = part.trim();
      const composite = def.match(/FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+(?:public\.)?[`"]?([a-zA-Z0-9_]+)[`"]?\s*\(([^)]+)\)/i);
      if (composite) {
        const sourceColumns = normalizedColumnList(composite[1]);
        const targetColumns = normalizedColumnList(composite[3]);
        sourceColumns.forEach((source, i) => {
          if (targetColumns[i]) edges.add(table + "." + source + "->" + composite[2].toLowerCase() + "." + targetColumns[i]);
        });
        continue;
      }
      const column = def.match(/^[`"]?([a-zA-Z_][a-zA-Z0-9_]*)[`"]?\s+/);
      const reference = def.match(/REFERENCES\s+(?:public\.)?[`"]?([a-zA-Z0-9_]+)[`"]?\s*\(\s*[`"]?([a-zA-Z0-9_]+)[`"]?\s*\)/i);
      if (column && reference && !["constraint", "primary", "unique", "foreign", "check", "index", "key"].includes(column[1].toLowerCase())) {
        edges.add(table + "." + column[1].toLowerCase() + "->" + reference[1].toLowerCase() + "." + reference[2].toLowerCase());
      }
    }
  }
  const alter = /ALTER\s+TABLE\s+(?:ONLY\s+)?(?:public\.)?[`"]?([a-zA-Z0-9_]+)[`"]?\s+ADD\s+(?:CONSTRAINT\s+[a-zA-Z0-9_]+\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+(?:public\.)?[`"]?([a-zA-Z0-9_]+)[`"]?\s*\(([^)]+)\)/gi;
  let match;
  while ((match = alter.exec(sql))) {
    const sourceColumns = normalizedColumnList(match[2]);
    const targetColumns = normalizedColumnList(match[4]);
    sourceColumns.forEach((source, i) => {
      if (targetColumns[i]) edges.add(match[1].toLowerCase() + "." + source + "->" + match[3].toLowerCase() + "." + targetColumns[i]);
    });
  }
  return edges;
}

test("MySQL schema preserves PostgreSQL foreign-key relationships", async () => {
  const root = path.join(__dirname, "..");
  const sources = [
    await fs.readFile(path.join(root, "database/schema.sql"), "utf8"),
    await fs.readFile(path.join(root, "server/index.js"), "utf8")
  ];
  const migrations = await fs.readdir(path.join(root, "database/migrations"), { withFileTypes: true });
  for (const entry of migrations) {
    if (entry.isFile() && entry.name.endsWith(".sql")) {
      sources.push(await fs.readFile(path.join(root, "database/migrations", entry.name), "utf8"));
    }
  }
  const expected = new Set(sources.flatMap(source => [...foreignKeyEdges(source)]));
  const mysqlFiles = [
    ["draft", path.join(root, "database/schema.mysql.draft.sql")],
    ["applied migration", path.join(root, "database/migrations/mysql/20261221_initial_schema.sql")]
  ];
  const missing = [];
  for (const [label, file] of mysqlFiles) {
    const actual = foreignKeyEdges(await fs.readFile(file, "utf8"));
    for (const edge of expected) if (!actual.has(edge)) missing.push(label + ": " + edge);
  }
  assert.deepEqual(missing, [], "MySQL draft or applied migration is missing PostgreSQL foreign-key relationships");
});


function declaredColumns(sql) {
  const columns = new Map();
  for (const { table, body } of createTableBlocks(sql)) {
    if (!columns.has(table)) columns.set(table, new Set());
    for (const part of splitTopLevel(body)) {
      const match = part.trim().match(/^[`"]?([a-zA-Z_][a-zA-Z0-9_]*)[`"]?\\s+/);
      if (match && !["constraint", "primary", "unique", "foreign", "check", "index", "key"].includes(match[1].toLowerCase())) {
        columns.get(table).add(match[1].toLowerCase());
      }
    }
  }
  return columns;
}

test("MySQL schema preserves every PostgreSQL baseline and startup column", async () => {
  const root = path.join(__dirname, "..");
  const [postgresSchema, postgresRuntime, mysqlDraft, mysqlMigration] = await Promise.all([
    fs.readFile(path.join(root, "database/schema.sql"), "utf8"),
    fs.readFile(path.join(root, "server/index.js"), "utf8"),
    fs.readFile(path.join(root, "database/schema.mysql.draft.sql"), "utf8"),
    fs.readFile(path.join(root, "database/migrations/mysql/20261221_initial_schema.sql"), "utf8")
  ]);
  const expected = declaredColumns(postgresSchema);
  for (const [table, columns] of declaredColumns(postgresRuntime)) {
    if (!expected.has(table)) expected.set(table, new Set());
    for (const column of columns) expected.get(table).add(column);
  }
  const missing = [];
  for (const [label, sql] of [["draft", mysqlDraft], ["applied migration", mysqlMigration]]) {
    const actual = declaredColumns(sql);
    for (const [table, columns] of expected) {
      for (const column of columns) {
        if (!actual.get(table)?.has(column)) missing.push(label + ": " + table + "." + column);
      }
    }
  }
  assert.deepEqual(missing, [], "MySQL schema is missing PostgreSQL baseline/startup columns");
});
