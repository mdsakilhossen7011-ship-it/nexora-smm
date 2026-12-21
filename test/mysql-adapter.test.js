"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeMysqlResult, normalizeMysqlError, parseMysqlUrl, executeMysql, createMysqlAdapter } = require("../server/mysql-adapter");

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
  createMysqlAdapter(fakeMysql, { uri: "mysql://testuser:testpass@db.example:3307/nexora", connectionLimit: 3 });
  assert.equal(options.supportBigNumbers, true);
  assert.equal(options.bigNumberStrings, true);
  assert.equal(options.decimalNumbers, false);
  assert.equal(options.connectionLimit, 3);
});

test("sets new MySQL connections to UTC and rejects invalid session offsets", () => {
  const calls = [];
  const connection = {
    query(sql, callback) {
      calls.push(sql);
      if (typeof callback === "function") callback(null);
    }
  };
  const driverPool = {
    on(event, handler) {
      if (event === "connection") handler(connection);
    },
    query: async () => [[], []],
    execute: async () => [[], []],
    getConnection: async () => connection,
    end: async () => {}
  };
  let poolCreations = 0;
  const fakeMysql = {
    createPool() {
      poolCreations += 1;
      return driverPool;
    }
  };
  createMysqlAdapter(fakeMysql, {
    uri: "mysql://testuser:testpass@db.example/nexora",
    sessionTimeZone: "+00:00"
  });
  assert.deepEqual(calls, ["SET time_zone = '+00:00'"]);
  assert.throws(
    () => createMysqlAdapter(fakeMysql, {
      uri: "mysql://testuser:testpass@db.example/nexora",
      sessionTimeZone: "UTC"
    }),
    /fixed UTC offset/
  );
  assert.equal(poolCreations, 1, "invalid offsets must be rejected before allocating another pool");
});

test("rejects unexpected driver result shapes rather than silently fabricating rows", () => {
  assert.throws(() => normalizeMysqlResult({ rows: [] }), /mysql2 result/);
});

 
test("parses encoded MySQL credentials and database name", () => {
  assert.deepEqual(parseMysqlUrl("mysql://user%40mail:p%40ss@db.example:3307/nexora_db"), {
    host: "db.example", port: 3307, user: "user@mail", password: "p@ss", database: "nexora_db"
  });
});

test("rejects missing database names and URL query options", () => {
  assert.throws(() => parseMysqlUrl("mysql://user:pass@db.example"), /database name/);
  assert.throws(() => parseMysqlUrl("mysql://user:pass@db.example/nexora?ssl=true"), /query or fragment/);
  assert.throws(() => parseMysqlUrl("postgres://user:pass@db.example/nexora"), /mysql/);
});

test("connection wrapper forwards transaction lifecycle calls", async () => {
  const calls = [];
  const fakeConnection = {
    query: async () => [[{ ok: 1 }], []],
    execute: async () => [[{ ok: 1 }], []],
    beginTransaction: async () => calls.push("begin"),
    commit: async () => calls.push("commit"),
    rollback: async () => calls.push("rollback"),
    release: () => calls.push("release")
  };
  const fakeMysql = { createPool: () => ({
    query: fakeConnection.query,
    execute: fakeConnection.execute,
    getConnection: async () => fakeConnection,
    end: async () => calls.push("end")
  }) };
  const adapter = createMysqlAdapter(fakeMysql, { uri: "mysql://user:pass@db.example/nexora" });
  const client = await adapter.connect();
  await client.begin();
  assert.equal((await client.query("SELECT 1")).rows[0].ok, 1);
  await client.commit();
  client.release();
  await adapter.end();
  assert.deepEqual(calls, ["begin", "commit", "release", "end"]);
});

test("uses text protocol for parameter-free transaction and DDL statements", async () => {
  const calls = [];
  const connection = {
    query: async (sql) => { calls.push(["query", sql]); return [{ affectedRows: 0 }, []]; },
    execute: async (sql, params) => { calls.push(["execute", sql, params]); return [[{ id: 1 }], []]; }
  };
  await executeMysql(connection, "BEGIN");
  await executeMysql(connection, "SELECT * FROM users WHERE id = ?", [7]);
  assert.deepEqual(calls, [["query", "BEGIN"], ["execute", "SELECT * FROM users WHERE id = ?", [7]]]);
});


test("maps duplicate-key errors to the code checked by existing signup handlers", () => {
  const error = Object.assign(new Error("duplicate"), { code: "ER_DUP_ENTRY", errno: 1062 });
  assert.equal(normalizeMysqlError(error), error);
  assert.equal(error.code, "23505");
  assert.equal(error.pgCode, "ER_DUP_ENTRY");
  assert.equal(error.errno, 1062);
});

test("maps foreign-key and transaction lock errors without losing native codes", () => {
  const fk = Object.assign(new Error("foreign key"), { code: "ER_NO_REFERENCED_ROW_2" });
  const deadlock = Object.assign(new Error("deadlock"), { code: "ER_LOCK_DEADLOCK" });
  const timeout = Object.assign(new Error("timeout"), { code: "ER_LOCK_WAIT_TIMEOUT" });
  assert.equal(normalizeMysqlError(fk).code, "23503");
  assert.equal(fk.pgCode, "ER_NO_REFERENCED_ROW_2");
  assert.equal(normalizeMysqlError(deadlock).code, "40P01");
  assert.equal(normalizeMysqlError(timeout).code, "55P03");
});

test("normalizes errors from adapter query calls", async () => {
  const duplicate = Object.assign(new Error("duplicate"), { code: "ER_DUP_ENTRY" });
  const fakeMysql = { createPool: () => ({
    query: async () => { throw duplicate; },
    execute: async () => { throw duplicate; },
    getConnection: async () => ({
      query: async () => { throw duplicate; },
      execute: async () => { throw duplicate; },
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release: () => {}
    }),
    end: async () => {}
  }) };
  const adapter = createMysqlAdapter(fakeMysql, { uri: "mysql://user:pass@db.example/nexora" });
  await assert.rejects(adapter.query("INSERT INTO users(id) VALUES(?)", ["x"]), { code: "23505" });
  const client = await adapter.connect();
  await assert.rejects(client.query("INSERT INTO users(id) VALUES(?)", ["x"]), { code: "23505" });
});
