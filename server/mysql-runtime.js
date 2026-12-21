"use strict";

// Opt-in MySQL runtime. This does NOT replace server/index.js (PostgreSQL).
// Start only after the MySQL schema and every converted query are verified.
require("dotenv").config();

const path = require("node:path");
const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const mysql = require("mysql2/promise");
const { createMysqlAdapter } = require("./mysql-adapter");
const { registerMysqlRoutes } = require("./mysql-route-registry");

function createMysqlApp({ pool, env = process.env, logger = console } = {}) {
  if (!pool) throw new TypeError("A MySQL adapter pool is required.");
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
    throw new Error("SESSION_SECRET must be configured with at least 32 characters.");
  }

  const app = express();
  const production = env.NODE_ENV === "production";
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(helmet({
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),
        "script-src": ["'self'", "'unsafe-inline'", "https://accounts.google.com", "https://fonts.googleapis.com"],
        "frame-src": ["'self'", "https://accounts.google.com"],
        "connect-src": ["'self'", "https://accounts.google.com"],
        "img-src": ["'self'", "data:", "https://images.unsplash.com", "https://dl.dir.freefiremobile.com", "https://cdn.wildflamestudio.com", "https://is1-ssl.mzstatic.com"]
      }
    }
  }));
  app.use(cors({ origin: (env.APP_ORIGIN || "").split(",").filter(Boolean), credentials: true }));
  app.use(express.json({ limit: "1.2mb" }));
  app.use(express.urlencoded({ extended: false, limit: "64kb" }));
  app.use("/api/auth", rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false }));

  registerMysqlRoutes(app, {
    pool,
    logger,
    rateLimit,
    cookieOptions: {
      httpOnly: true,
      secure: production || env.SESSION_COOKIE_SECURE === "true",
      sameSite: "lax",
      path: "/",
      maxAge: 7 * 24 * 60 * 60 * 1000
    }
  });

  app.use(express.static(path.join(__dirname, ".."), { extensions: ["html"] }));
  app.use((error, _req, res, _next) => {
    logger.error("MySQL runtime request failed:", error);
    if (res.headersSent) return;
    res.status(500).json({ error: "An unexpected server error occurred." });
  });
  return app;
}

function createMysqlRuntime({ env = process.env, logger = console } = {}) {
  const uri = env.MYSQL_DATABASE_URL || env.MYSQL_URL;
  if (!uri) throw new Error("MYSQL_DATABASE_URL is required; PostgreSQL DATABASE_URL is not used by this runtime.");
  const pool = createMysqlAdapter(mysql, { uri, connectionLimit: env.MYSQL_CONNECTION_LIMIT || 5 });
  const app = createMysqlApp({ pool, env, logger });
  return {
    app,
    pool,
    async close() { await pool.end(); }
  };
}

if (require.main === module) {
  const runtime = createMysqlRuntime();
  const port = Number(process.env.PORT || 3000);
  const server = runtime.app.listen(port, () => loggerInfo("NEXORA isolated MySQL runtime listening on port " + port));
  function loggerInfo(message) { console.log(message); }
  const shutdown = () => server.close(async () => {
    try { await runtime.close(); } finally { process.exit(0); }
  });
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

module.exports = { createMysqlApp, createMysqlRuntime };
