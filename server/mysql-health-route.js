"use strict";

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlHealthRoute(app, { pool, asyncRoute: wrap = asyncRoute } = {}) {
  if (!app || !pool || typeof pool.query !== "function") {
    throw new TypeError("MySQL health route requires an Express app and MySQL pool.");
  }

  app.get("/api/health", wrap(async (_req, res) => {
    await pool.query("SELECT 1");
    res.set("Cache-Control", "no-store").json({
      status: "ok",
      database: "connected"
    });
  }));

  return { routesRegistered: true };
}

module.exports = { registerMysqlHealthRoute };
