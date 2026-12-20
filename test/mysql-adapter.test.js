"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeMysqlResult, createMysqlAdapter } = require("../server/mysql-adapter");

test("normalizes SELECT rows to the pg-style rows and rowCount contract", () => {
  const rows = [{ id: "u1" }, { id: "u2" }];
  const result = normalizeMysqlResult([rows, []]);
  assert.deepEqual(result.rows, rows);
  assert.equal(result.rowCount, 2);
  assert.equal(result.command, "SELECT");
});

test("normalizes write headers and preserves insertId as a separate field", () => {
  const result = normalizeMysqlResult([{ affectedRows: 1, insertId: 42, changedRows: 0 }, []]);
  assert.deepEqual(result.rows, []);
  assert.equal(result.rowCount, 1);
  assert.equal(result.affectedRows, 1);
  assert.equal(result.insertId, 42);
});

test("keeps large numeric values as strings at the driver configuration boundary", () => {
  let options;
  const fakeMysql = { createPool(value) { options = value; return { execute: async () => [[{ id: "1" }], []], getConnection: async () => ({}), end: async () => {} }; } };
  createMysqlAdapter(fakeMysql, { uri: "mysql://example", connectionLimit: 3 });
  assert.equal(options.supportBigNumbers, true);
  assert.equal(options.bigNumberStrings, true);
  assert.equal(options.decimalNumbers, false);
  assert.equal(options.connectionLimit, 3);
});

test("rejects unexpected driver result shapes rather than silently fabricating rows", () => {
  assert.throws(() => normalizeMysqlResult({ rows: [] }), /mysql2 result/);
});
