"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");

const uri = process.env.MYSQL_TEST_URL;

test("MySQL 8 integration: transactions, row locks, JSON, binary payloads and numeric precision", {
  skip: !uri ? "Set MYSQL_TEST_URL to a disposable MySQL 8 test database." : false,
  timeout: 30000
}, async () => {
  const parsed = new URL(uri);\n  const connection = await mysql.createConnection({ host: parsed.hostname, port: Number(parsed.port || 3306), user: decodeURIComponent(parsed.username), password: decodeURIComponent(parsed.password), database: decodeURIComponent(parsed.pathname.slice(1)), supportBigNumbers: true, bigNumberStrings: true, decimalNumbers: false, allowPublicKeyRetrieval: true });
  const table = "nexora_mysql_probe_" + process.pid;
  const tableSql = "`" + table + "`";
  try {
    const [versionRows] = await connection.query("SELECT VERSION() AS version");
    assert.match(String(versionRows[0].version), /^8\./, "Integration target must be MySQL 8.x");

    await connection.query("CREATE TEMPORARY TABLE " + tableSql + " (id INT PRIMARY KEY, amount BIGINT NOT NULL, payload JSON NOT NULL, attachment LONGBLOB NULL) ENGINE=InnoDB");
    await connection.beginTransaction();
    await connection.execute("INSERT INTO " + tableSql + " (id, amount, payload, attachment) VALUES (?, ?, ?, ?)", [1, "9007199254740993", JSON.stringify({ source: "test" }), Buffer.from([0, 1, 2, 255])]);
    const [locked] = await connection.execute("SELECT id, amount, payload, attachment FROM " + tableSql + " WHERE id=? FOR UPDATE", [1]);
    assert.equal(String(locked[0].amount), "9007199254740993");
    assert.deepEqual(locked[0].attachment, Buffer.from([0, 1, 2, 255]));
    assert.deepEqual(locked[0].payload, { source: "test" });
    await connection.rollback();

    const [afterRollback] = await connection.execute("SELECT COUNT(*) AS total FROM " + tableSql);
    assert.equal(Number(afterRollback[0].total), 0);

    await connection.beginTransaction();
    await connection.execute("INSERT INTO " + tableSql + " (id, amount, payload) VALUES (?, ?, ?)", [2, "12", JSON.stringify({ ok: true })]);
    await connection.commit();
    const [afterCommit] = await connection.execute("SELECT COUNT(*) AS total FROM " + tableSql);
    assert.equal(Number(afterCommit[0].total), 1);
    await assert.rejects(
      connection.execute("INSERT INTO " + tableSql + " (id, amount, payload) VALUES (?, ?, ?)", [2, "12", "{}"]),
      error => error && error.code === "ER_DUP_ENTRY"
    );
  } finally {
    try { await connection.query("DROP TEMPORARY TABLE IF EXISTS " + tableSql); } catch {}
    await connection.end();
  }
});
