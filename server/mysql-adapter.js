"use strict";

// Transitional adapter for NEWLY CONVERTED MySQL SQL only.
// It is deliberately not wired into server/index.js yet: the application still
// contains PostgreSQL SQL and must remain on PostgreSQL until conversion/tests pass.

function normalizeMysqlResult(driverResult) {
  if (!Array.isArray(driverResult) || driverResult.length < 1) {
    throw new TypeError("Unexpected mysql2 result; expected [rowsOrHeader, fields].");
  }
  const raw = driverResult[0];
  if (Array.isArray(raw)) {
    return {
      rows: raw,
      rowCount: raw.length,
      command: "SELECT",
      insertId: null,
      affectedRows: raw.length
    };
  }
  if (!raw || typeof raw !== "object") {
    throw new TypeError("Unexpected mysql2 result header.");
  }
  return {
    rows: [],
    rowCount: Number(raw.affectedRows || 0),
    command: "WRITE",
    insertId: raw.insertId == null ? null : raw.insertId,
    affectedRows: Number(raw.affectedRows || 0),
    changedRows: Number(raw.changedRows || 0),
    warningStatus: Number(raw.warningStatus || 0)
  };
}

function wrapConnection(connection) {
  return {
    async query(sql, params = []) {
      const result = await connection.execute(sql, params);
      return normalizeMysqlResult(result);
    },
    release() {
      connection.release();
    },
    async begin() {
      return connection.beginTransaction();
    },
    async commit() {
      return connection.commit();
    },
    async rollback() {
      return connection.rollback();
    }
  };
}

function createMysqlAdapter(mysql, config) {
  if (!mysql || typeof mysql.createPool !== "function") {
    throw new TypeError("A mysql2/promise-compatible driver is required.");
  }
  if (!config || !config.uri) throw new Error("MYSQL_DATABASE_URL is required for the isolated MySQL adapter.");
  const parsed = new URL(config.uri);
  const driverPool = mysql.createPool({
    host: parsed.hostname,
    port: Number(parsed.port || 3306),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: decodeURIComponent((parsed.pathname.startsWith("/") ? parsed.pathname.slice(1) : parsed.pathname)),
    waitForConnections: true,
    connectionLimit: Number(config.connectionLimit || 5),
    queueLimit: 0,
    enableKeepAlive: true,
    decimalNumbers: false,
    supportBigNumbers: true,
    bigNumberStrings: true,
    dateStrings: true,
    flags: ["FOUND_ROWS"]
  });
  return {
    async query(sql, params = []) {
      const result = await driverPool.execute(sql, params);
      return normalizeMysqlResult(result);
    },
    async connect() {
      return wrapConnection(await driverPool.getConnection());
    },
    async end() {
      return driverPool.end();
    },
    // Exposed only for health checks and adapter tests, not application routes.
    driverPool
  };
}

module.exports = { normalizeMysqlResult, createMysqlAdapter };
