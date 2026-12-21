"use strict";

// Normalizes mysql2/promise results to the small pg-like contract used by the
// isolated MySQL route modules. This does not alter SQL or connect the live app.
function normalizeMysqlResult(result) {
  if (!Array.isArray(result) || result.length < 1) {
    throw new TypeError("Unexpected mysql2 query result.");
  }
  const payload = result[0];
  if (Array.isArray(payload)) {
    return { rows: payload, rowCount: payload.length, insertId: null, affectedRows: 0 };
  }
  if (payload && typeof payload === "object") {
    const affectedRows = Number(payload.affectedRows || 0);
    return {
      rows: [],
      rowCount: affectedRows,
      insertId: payload.insertId ?? null,
      affectedRows
    };
  }
  throw new TypeError("Unexpected mysql2 result payload.");
}

function wrapMysqlConnection(connection) {
  if (!connection || typeof connection.query !== "function") {
    throw new TypeError("A mysql2 connection is required.");
  }
  return {
    async query(sql, params = []) {
      return normalizeMysqlResult(await connection.query(sql, params));
    },
    async begin() {
      if (typeof connection.beginTransaction === "function") return connection.beginTransaction();
      if (typeof connection.begin === "function") return connection.begin();
      throw new TypeError("MySQL connection does not support transactions.");
    },
    async commit() {
      return connection.commit();
    },
    async rollback() {
      return connection.rollback();
    },
    release() {
      return connection.release();
    }
  };
}

function wrapMysqlPool(mysqlPool) {
  if (!mysqlPool || typeof mysqlPool.query !== "function"
      || typeof mysqlPool.getConnection !== "function") {
    throw new TypeError("A mysql2/promise pool is required.");
  }
  return {
    async query(sql, params = []) {
      return normalizeMysqlResult(await mysqlPool.query(sql, params));
    },
    async connect() {
      return wrapMysqlConnection(await mysqlPool.getConnection());
    },
    async end() {
      return mysqlPool.end();
    }
  };
}

module.exports = { normalizeMysqlResult, wrapMysqlConnection, wrapMysqlPool };
