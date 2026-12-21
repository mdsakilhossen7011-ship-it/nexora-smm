"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeMysqlResult, wrapMysqlConnection, wrapMysqlPool } = require("../server/mysql-compat");

test("normalizes mysql2 SELECT rows to rows and rowCount", () => {
  const rows = [{ id: "u1" }, { id: "u2" }];
  assert.deepEqual(normalizeMysqlResult([rows, []]), {
    rows, rowCount: 2, insertId: null, affectedRows: 0
  });
});

test("normalizes mysql2 write headers and preserves insertId", () => {
  assert.deepEqual(normalizeMysqlResult([{ affectedRows: 1, insertId: 42 }, undefined]), {
    rows: [], rowCount: 1, insertId: 42, affectedRows: 1
  });
});

test("connection exposes begin alias and normalized query", async () => {
  const calls = [];
  const connection = {
    query: async (sql, params) => { calls.push([sql, params]); return [[{ ok: 1 }], []]; },
    beginTransaction: async () => calls.push(["BEGIN"]),
    commit: async () => calls.push(["COMMIT"]),
    rollback: async () => calls.push(["ROLLBACK"]),
    release: () => calls.push(["RELEASE"])
  };
  const client = wrapMysqlConnection(connection);
  assert.deepEqual(await client.query("SELECT ?", [1]), {
    rows: [{ ok: 1 }], rowCount: 1, insertId: null, affectedRows: 0
  });
  await client.begin();
  await client.commit();
  client.release();
  assert.deepEqual(calls.map(call => call[0]), ["SELECT ?", "BEGIN", "COMMIT", "RELEASE"]);
});

test("pool wraps pool queries and acquired connections", async () => {
  const calls = [];
  const raw = {
    query: async () => [[{ ready: 1 }], []],
    getConnection: async () => ({
      query: async () => [{ affectedRows: 1 }, undefined],
      beginTransaction: async () => calls.push("BEGIN"),
      commit: async () => calls.push("COMMIT"),
      rollback: async () => calls.push("ROLLBACK"),
      release: () => calls.push("RELEASE")
    }),
    end: async () => calls.push("END")
  };
  const pool = wrapMysqlPool(raw);
  assert.equal((await pool.query("SELECT 1")).rows[0].ready, 1);
  const client = await pool.connect();
  assert.equal((await client.query("UPDATE x SET y=1")).rowCount, 1);
  await client.begin();
  await client.commit();
  client.release();
  await pool.end();
  assert.deepEqual(calls, ["BEGIN", "COMMIT", "RELEASE", "END"]);
});
