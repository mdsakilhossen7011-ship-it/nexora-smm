"use strict";

const { randomUUID } = require("node:crypto");

function registerMysqlContentRoutes(app, {
  pool,
  requireAuth = (_req, _res, next) => next(),
  requireAdmin = (_req, _res, next) => next(),
  asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next)
} = {}) {
  if (!app || !pool || typeof pool.query !== "function") {
    throw new TypeError("MySQL content routes require an Express app and MySQL pool.");
  }

  async function audit(actorId, action, entityType, entityId, details) {
    await pool.query(
      "INSERT INTO audit_logs(id,actor_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)",
      [randomUUID(), actorId, action, entityType, entityId || null, JSON.stringify(details || {})]
    );
  }

  for (const [kind, table, publicLimit, minTitle] of [
    ["announcement", "announcements", 5, 3],
    ["notification", "notifications", 50, 2]
  ]) {
    const plural = kind === "announcement" ? "announcements" : "notifications";
    const singular = kind;
    const titleError = kind === "announcement"
      ? "Enter a valid announcement title and message."
      : "Enter a valid notification title and message.";
    const statusError = kind === "announcement"
      ? "Choose a valid announcement status."
      : "Choose a valid notification status.";
    const missingError = kind === "announcement" ? "Announcement not found." : "Notification not found.";

    app.get("/api/public/" + plural, asyncRoute(async (_req, res) => {
      const result = await pool.query(
        `SELECT id,title,body,created_at FROM ${table} WHERE active=TRUE ORDER BY created_at DESC LIMIT ${publicLimit}`
      );
      res.set("Cache-Control", kind === "announcement" ? "public, max-age=30" : "no-store");
      return res.json({ [plural]: result.rows });
    }));

    app.get("/api/admin/" + plural, requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
      const alias = kind === "announcement" ? "a" : "n";
      const result = await pool.query(
        `SELECT ${alias}.id,${alias}.title,${alias}.body,${alias}.active,${alias}.created_at,u.username AS created_by FROM ${table} ${alias} JOIN users u ON u.id=${alias}.created_by ORDER BY ${alias}.created_at DESC LIMIT 100`
      );
      return res.json({ [plural]: result.rows });
    }));

    app.post("/api/admin/" + plural, requireAuth, requireAdmin, asyncRoute(async (req, res) => {
      const body = req.body || {};
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const message = typeof body.body === "string" ? body.body.trim() : "";
      const active = body.active === undefined ? true : body.active;
      if (title.length < minTitle || title.length > 180 || message.length < (kind === "announcement" ? 2 : 1) || message.length > 3000 || typeof active !== "boolean") {
        return res.status(400).json({ error: titleError });
      }
      const id = randomUUID();
      await pool.query(
        `INSERT INTO ${table}(id,title,body,active,created_by) VALUES(?,?,?,?,?)`,
        [id, title, message, active, req.user.id]
      );
      const inserted = await pool.query(
        `SELECT id,title,body,active,created_at FROM ${table} WHERE id=? LIMIT 1`,
        [id]
      );
      const item = inserted.rows[0];
      await audit(req.user.id, singular + "_created", singular, id, { title, active });
      return res.status(201).json({ [singular]: item });
    }));

    app.patch("/api/admin/" + plural + "/:id", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
      if (!req.body || typeof req.body.active !== "boolean") {
        return res.status(400).json({ error: statusError });
      }
      const result = await pool.query(
        `UPDATE ${table} SET active=? WHERE id=?`,
        [req.body.active, req.params.id]
      );
      if (!result.rowCount) return res.status(404).json({ error: missingError });
      const updated = await pool.query(
        `SELECT id,active,title FROM ${table} WHERE id=? LIMIT 1`,
        [req.params.id]
      );
      await audit(req.user.id, singular + "_status_changed", singular, req.params.id, { active: req.body.active });
      return res.json({ [singular]: updated.rows[0] });
    }));

    app.delete("/api/admin/" + plural + "/:id", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
      const existing = await pool.query(
        `SELECT id,title FROM ${table} WHERE id=? LIMIT 1`,
        [req.params.id]
      );
      if (!existing.rowCount) return res.status(404).json({ error: missingError });
      await pool.query(`DELETE FROM ${table} WHERE id=?`, [req.params.id]);
      await audit(req.user.id, singular + "_deleted", singular, req.params.id, { title: existing.rows[0].title });
      return res.json({ ok: true });
    }));
  }

  return { routesRegistered: true };
}

module.exports = { registerMysqlContentRoutes };
