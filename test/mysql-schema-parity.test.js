"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

function declaredTables(sql) {
  return [...sql.matchAll(
    /CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:public\\.)?["`]?([a-zA-Z0-9_]+)["`]?\\s*\\(/gi
  )].map(match => match[1]);
}

test("MySQL draft includes every table declared by the PostgreSQL baseline", async () => {
  const root = path.join(__dirname, "..", "database");
  const [postgresSql, mysqlSql] = await Promise.all([
    fs.readFile(path.join(root, "schema.sql"), "utf8"),
    fs.readFile(path.join(root, "schema.mysql.draft.sql"), "utf8")
  ]);
  const postgresTables = declaredTables(postgresSql);
  const mysqlTables = new Set(declaredTables(mysqlSql));

  assert.ok(postgresTables.length > 0, "PostgreSQL baseline table declarations must be detectable");
  const missing = postgresTables.filter(table => !mysqlTables.has(table));
  assert.deepEqual(missing, [], "MySQL draft is missing PostgreSQL baseline tables");

  // Extra MySQL tables are intentional operational/runtime additions. This test
  // only guards against accidentally dropping a table from the source schema.
});
