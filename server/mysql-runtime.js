"use strict";

// Opt-in MySQL runtime. This does NOT replace server/index.js (PostgreSQL).
// Start only after the MySQL schema and every converted query are verified.
require("dotenv").config();

const path = require("node:path");
const crypto = require("node:crypto");
const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const mysql = require("mysql2/promise");
const { createMysqlAdapter } = require("./mysql-adapter");
const { registerMysqlRoutes } = require("./mysql-route-registry");

function createMysqlApp({ pool, env = process.env, logger = console, routeDependencies = {} } = {}) {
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

  // Preserve the original maintenance-mode behavior before mounting any API route.
  const hashToken = token => crypto.createHash("sha256").update(token).digest("hex");
  app.use(async (req, res, next) => {
    try {
      const result = await pool.query("SELECT enabled,message FROM site_settings WHERE id=TRUE LIMIT 1");
      const setting = result.rows[0];
      if (!setting?.enabled) return next();

      const raw = req.headers.authorization?.startsWith("Bearer ")
        ? req.headers.authorization.slice(7)
        : req.headers["x-session-token"] ||
          req.headers.cookie?.split(";").map(value => value.trim())
            .find(value => value.startsWith("nexora_session="))?.slice("nexora_session=".length);
      let isAdmin = false;
      if (raw) {
        let token = raw;
        try { token = decodeURIComponent(raw); } catch {}
        const admin = await pool.query(
          "SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>CURRENT_TIMESTAMP(3) AND u.role='admin' AND u.status='active' LIMIT 1",
          [hashToken(token)]
        );
        isAdmin = admin.rowCount > 0;
      }

      const adminPaths = new Set([
        "/admin.html", "/admin.css", "/admin.js", "/support-admin", "/support-admin.html",
        "/support-admin.css", "/support-admin.js", "/styles.css", "/ui-icons.css", "/ui-icons.js"
      ]);
      if (isAdmin && (adminPaths.has(req.path) || req.path.startsWith("/api/admin/") || req.path.startsWith("/api/support/"))) {
        return next();
      }

      res.set("Cache-Control", "no-store");
      if (req.path.startsWith("/api/")) {
        return res.status(503).json({
          error: "Site is temporarily under maintenance.",
          maintenance: true,
          message: setting.message || ""
        });
      }
      const reason = String(setting.message || "We are carrying out scheduled maintenance.")
        .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      return res.status(503).type("html").send(
        '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Site Maintenance — NEXORA SMM</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#08091a;color:#f5f5ff;font:16px Arial,sans-serif;padding:24px;box-sizing:border-box"><main style="max-width:560px;text-align:center;background:#15162b;border:1px solid #5550a0;border-radius:20px;padding:32px"><h1>We’ll be back soon</h1><p style="color:#c9c7df;line-height:1.7">' + reason + '</p><p style="color:#9b98b8;font-size:13px">NEXORA SMM · Site maintenance</p></main></body></html>'
      );
    } catch (error) {
      next(error);
    }
  });

  registerMysqlRoutes(app, {
    ...routeDependencies,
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

  const root = path.join(__dirname, "..");
  const requireAdmin = app.locals.mysqlRequireAdmin;
  const protectedFiles = new Set([
    "/admin.html", "/admin.css", "/admin.js",
    "/support-admin", "/support-admin.html", "/support-admin.css", "/support-admin.js"
  ]);

  // Never expose administrator HTML or assets through an unguarded static handler.
  app.use((req, res, next) => {
    if (!protectedFiles.has(req.path)) return next();
    const originalJson = res.json.bind(res);
    if (req.path === "/admin.html") {
      res.json = body => {
        if (res.statusCode === 401) return res.redirect("/?next=%2Fadmin.html#login");
        return originalJson(body);
      };
    }
    requireAdmin(req, res, error => {
      res.json = originalJson;
      if (error) return next(error);
      return next();
    });
  });

  app.get("/", (_req, res) => res.sendFile(path.join(root, "index.html")));

  const artworkCache = new Map();
  const artworkPending = new Map();
  async function getOfficialArtwork(key, url) {
    const cached = artworkCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached;
    if (artworkPending.has(key)) return artworkPending.get(key);
    const pending = (async () => {
      const upstream = await fetch(url, {
        headers: { Accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8", "User-Agent": "Mozilla/5.0 NEXORA-SMM/1.0" },
        signal: AbortSignal.timeout(12000),
        redirect: "error"
      });
      if (!upstream.ok) throw new Error("Official artwork returned HTTP " + upstream.status);
      const contentType = upstream.headers.get("content-type") || "";
      if (!contentType.toLowerCase().startsWith("image/")) throw new Error("Official artwork source did not return an image");
      const bytes = Buffer.from(await upstream.arrayBuffer());
      if (!bytes.length || bytes.length > 8 * 1024 * 1024) throw new Error("Official artwork has an invalid size");
      const item = { bytes, contentType, expiresAt: Date.now() + 24 * 60 * 60 * 1000 };
      artworkCache.set(key, item);
      return item;
    })();
    artworkPending.set(key, pending);
    try { return await pending; } finally { artworkPending.delete(key); }
  }
  const sendArtwork = (res, item) => res.set({
    "Content-Type": item.contentType,
    "Content-Length": String(item.bytes.length),
    "Cache-Control": "public, max-age=604800, stale-while-revalidate=2592000",
    "X-Content-Type-Options": "nosniff"
  }).send(item.bytes);

  app.get("/media/free-fire-character", async (_req, res) => {
    try {
      const item = await getOfficialArtwork("free-fire-character", "https://dl.dir.freefiremobile.com/common/web_event/official2.ff.garena.all/20238/4f4fc6c6d43fc3bb5ef4617f9f5340f7.png");
      return sendArtwork(res, item);
    } catch (error) {
      logger.error("Free Fire character artwork error:", error.message);
      return res.status(502).type("text/plain").send("Free Fire character artwork is temporarily unavailable.");
    }
  });
  app.get("/media/free-fire-background", async (_req, res) => {
    try {
      const item = await getOfficialArtwork("free-fire-background", "https://cdn.wildflamestudio.com/common/web_event/official2.ff.garena.all/202210/c23d656a45bc5c75cd77d53065605fe0.jpg");
      return sendArtwork(res, item);
    } catch (error) {
      logger.error("Free Fire background artwork error:", error.message);
      return res.status(502).type("text/plain").send("Free Fire background artwork is temporarily unavailable.");
    }
  });

  app.get("/android-app.js", (_req, res) => {
    res.set({
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Content-Type": "application/javascript; charset=utf-8",
      "X-Content-Type-Options": "nosniff"
    });
    return res.sendFile(path.join(root, "android-app.js"));
  });

  const publicFiles = new Set([
    "card-facebook.svg", "card-instagram.svg", "card-freefire.svg", "freefire-player.jpg",
    "card-tiktok.svg", "card-youtube.svg", "card-telegram.svg", "logo-facebook.svg",
    "logo-instagram.svg", "logo-tiktok.svg", "logo-youtube.svg", "logo-telegram.svg",
    "styles.css", "app.js", "real-ads-home.js", "service-nav.js", "drawer.css", "drawer.js",
    "ui-icons.css", "ui-icons.js", "facebook.html", "facebook.css", "facebook.js",
    "instagram.html", "instagram.css", "instagram.js", "tiktok.html", "tiktok.css", "tiktok.js",
    "youtube.html", "youtube.css", "youtube.js", "telegram.html", "telegram.css", "telegram.js",
    "dashboard.html", "dashboard.css", "dashboard.js", "admin.html", "admin.css", "admin.js",
    "support-admin.css", "support-admin.js", "free-fire.html", "free-fire.css", "free-fire.js"
  ]);
  app.get("/admin.html", (_req, res) => res.sendFile(path.join(root, "admin.html")));
  app.get("/support-admin", (_req, res) => res.set("Cache-Control", "no-store").sendFile(path.join(root, "support-admin.html")));
  app.get("/support-admin.html", (_req, res) => res.set("Cache-Control", "no-store").sendFile(path.join(root, "support-admin.html")));
  app.get("/:asset", (req, res, next) => {
    if (!publicFiles.has(req.params.asset)) return next();
    return res.sendFile(path.join(root, req.params.asset));
  });
  app.use((error, _req, res, _next) => {
    logger.error("MySQL runtime request failed:", error);
    if (res.headersSent) return;
    res.status(500).json({ error: "An unexpected server error occurred." });
  });
  return app;
}

async function cleanupExpiredSupportMessages(pool) {
  const result = await pool.query(
    "DELETE FROM ticket_messages WHERE created_at <= CURRENT_TIMESTAMP(3) - INTERVAL 1 HOUR"
  );
  return result.rowCount;
}

function createMysqlRuntime({ env = process.env, logger = console, pool: providedPool = null, routeDependencies = {} } = {}) {
  const uri = env.MYSQL_DATABASE_URL || env.MYSQL_URL;
  if (!providedPool && !uri) throw new Error("MYSQL_DATABASE_URL is required; PostgreSQL DATABASE_URL is not used by this runtime.");
  const pool = providedPool || createMysqlAdapter(mysql, { uri, connectionLimit: env.MYSQL_CONNECTION_LIMIT || 5, sessionTimeZone: "+00:00", onConnectionError: error => logger.error("Failed to initialize MySQL session time zone:", error) });
  const app = createMysqlApp({ pool, env, logger, routeDependencies });
  let cleanupTimer = null;
  async function startBackgroundJobs() {
    if (cleanupTimer) return;
    const requiredMigrations = [
      "20261221_initial_schema.sql",
      "20261221_startup_data_backfill.sql"
    ];
    const ready = await pool.query(
      "SELECT version FROM schema_migrations WHERE version IN (?,?)",
      requiredMigrations
    );
    const appliedMigrations = new Set(ready.rows.map(row => row.version));
    if (!requiredMigrations.every(version => appliedMigrations.has(version))) {
      throw new Error("MySQL schema migrations are incomplete. Run npm run db:mysql:migrate before starting the runtime.");
    }
    const runCleanup = () => cleanupExpiredSupportMessages(pool);
    runCleanup().catch(error => logger.error("Initial support message cleanup failed:", error));
    cleanupTimer = setInterval(() => {
      runCleanup().catch(error => logger.error("Scheduled support message cleanup failed:", error));
    }, 30 * 1000);
    cleanupTimer.unref?.();
  }
  return {
    app,
    pool,
    startBackgroundJobs,
    async close() {
      if (cleanupTimer) clearInterval(cleanupTimer);
      await pool.end();
    }
  };
}

if (require.main === module) {
  const runtime = createMysqlRuntime();
  const port = Number(process.env.PORT || 3000);
  runtime.startBackgroundJobs().then(() => {
    const server = runtime.app.listen(port, () => console.log("NEXORA isolated MySQL runtime listening on port " + port));
    const shutdown = () => server.close(async () => {
      try { await runtime.close(); } finally { process.exit(0); }
    });
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
  }).catch(async error => {
    console.error("MySQL runtime startup failed:", error.message);
    try { await runtime.close(); } finally { process.exit(1); }
  });
}

module.exports = { createMysqlApp, createMysqlRuntime, cleanupExpiredSupportMessages };
