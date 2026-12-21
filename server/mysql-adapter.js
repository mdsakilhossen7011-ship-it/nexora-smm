"use strict";

// Adapter for NEWLY CONVERTED MySQL SQL only.
// It is used by the opt-in mysql-runtime.js entry point, never by the PostgreSQL
// server/index.js. Keep production on PostgreSQL until migration gates pass.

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

function executeMysql(connection, sql, params = []) {
  // Use the text protocol for parameter-free statements (DDL and transaction
  // commands); MySQL does not support every command through prepared statements.
  return params.length ? connection.execute(sql, params) : connection.query(sql);
}

function normalizeMysqlError(error) {
  if (!error || typeof error !== "object") return error;
  // Preserve the native driver code while exposing the PostgreSQL-compatible
  // codes currently checked by a small number of application handlers.
  const mapped = {
    ER_DUP_ENTRY: "23505",
    ER_NO_REFERENCED_ROW_2: "23503",
    ER_ROW_IS_REFERENCED_2: "23503",
    ER_LOCK_DEADLOCK: "40P01",
    ER_LOCK_WAIT_TIMEOUT: "55P03"
  };
  if (mapped[error.code] && !error.pgCode) {
    error.pgCode = error.code;
    error.code = mapped[error.code];
  }
  return error;
}

async function queryNormalized(connection, sql, params = []) {
  try {
    return normalizeMysqlResult(await executeMysql(connection, sql, params));
  } catch (error) {
    throw normalizeMysqlError(error);
  }
}

function wrapConnection(connection) {
  return {
    async query(sql, params = []) {
      return queryNormalized(connection, sql, params);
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

function parseMysqlUrl(uri) {
  let parsed;
  try { parsed = new URL(uri); } catch {
    throw new Error("MYSQL_DATABASE_URL must be a valid mysql:// URL.");
  }
  if (parsed.protocol !== "mysql:" && parsed.protocol !== "mysql2:") {
    throw new Error("MYSQL_DATABASE_URL must use the mysql:// scheme.");
  }
  if (!parsed.hostname) throw new Error("MYSQL_DATABASE_URL must include a database host.");
  if (!parsed.pathname || parsed.pathname === "/") throw new Error("MYSQL_DATABASE_URL must include a database name.");
  if (parsed.search || parsed.hash) throw new Error("Do not put connection options in the URL query or fragment.");
  const database = decodeURIComponent(parsed.pathname.slice(1));
  if (!database || database.includes("/")) throw new Error("MYSQL_DATABASE_URL must contain exactly one database name.");
  return {
    host: parsed.hostname,
    port: Number(parsed.port || 3306),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database
  };
}

function createMysqlAdapter(mysql, config) {
  if (!mysql || typeof mysql.createPool !== "function") {
    throw new TypeError("A mysql2/promise-compatible driver is required.");
  }
  if (!config || !config.uri) throw new Error("MYSQL_DATABASE_URL is required for the isolated MySQL adapter.");
  const connection = parseMysqlUrl(config.uri);
  const driverPool = mysql.createPool({
    ...connection,
    waitForConnections: true,
    connectionLimit: Number(config.connectionLimit || 5),
    queueLimit: 0,
    enableKeepAlive: true,
    decimalNumbers: false,
    supportBigNumbers: true,
    bigNumberStrings: true,
    dateStrings: true,
    timezone: "Z",
    flags: ["FOUND_ROWS"]
  });
  const sessionTimeZone = config.sessionTimeZone || "+00:00";
  if (!/^[+-]\\d{2}:\\d{2}$/.test(sessionTimeZone)) {
    throw new Error("MySQL sessionTimeZone must be a fixed UTC offset such as +00:00.");
  }
  if (typeof driverPool.on === "function") {
    driverPool.on("connection", connection => {
      connection.query("SET time_zone = '" + sessionTimeZone + "'", error => {
        if (error && typeof config.onConnectionError === "function") config.onConnectionError(error);
      });
    });
  }
  return {
    async query(sql, params = []) {
      return queryNormalized(driverPool, sql, params);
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

module.exports = { normalizeMysqlResult, normalizeMysqlError, parseMysqlUrl, executeMysql, createMysqlAdapter };
