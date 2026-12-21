"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

test("isolated MySQL runtime modules contain no PostgreSQL-only SQL syntax", async () => {
  const serverDir = path.join(__dirname, "..", "server");
  const entries = await fs.readdir(serverDir);
  const files = entries.filter(name =>
    (name.startsWith("mysql-") || name === "mysql-runtime.js") && name.endsWith(".js")
  );
  assert.ok(files.length >= 20, "Expected all isolated MySQL runtime modules to be scanned");

  const forbidden = [
    ["numbered PostgreSQL placeholders", /\$\d+\b/g],
    ["ILIKE", /\bILIKE\b/gi],
    ["RETURNING", /\bRETURNING\b/gi],
    ["ON CONFLICT", /\bON\s+CONFLICT\b/gi],
    ["aggregate FILTER (WHERE ...)", /\bFILTER\s*\(\s*WHERE\b/gi],
    ["PostgreSQL casts", /::(?:uuid|jsonb|text|int|numeric|boolean|timestamptz)\b/gi],
    ["DISTINCT ON", /\bDISTINCT\s+ON\s*\(/gi],
    ["PostgreSQL NULLS FIRST/LAST", /\bNULLS\s+(?:FIRST|LAST)\b/gi],
    ["PostgreSQL SIMILAR TO", /\bSIMILAR\s+TO\b/gi],
    ["PostgreSQL array constructors", /\bARRAY\s*\[/gi],
    ["PostgreSQL epoch/date_trunc helpers", /\b(?:DATE_TRUNC|TO_CHAR)\s*\(/gi],
    ["PostgreSQL interval literal syntax", /\bINTERVAL\s+['"]/gi],
    ["PostgreSQL JSONB/BYTEA column types", /\b(?:JSONB|BYTEA)\b/gi]
  ];

  const issues = [];
  for (const file of files) {
    const source = await fs.readFile(path.join(serverDir, file), "utf8");
    for (const [label, pattern] of forbidden) {
      for (const match of source.matchAll(pattern)) {
        const line = source.slice(0, match.index).split("\n").length;
        issues.push(file + ":" + line + " contains " + label);
      }
    }
  }
  assert.deepEqual(issues, [], "MySQL runtime must use MySQL-compatible SQL only");
});
