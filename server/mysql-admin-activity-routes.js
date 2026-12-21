"use strict";

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlAdminActivityRoutes(app, { pool, requireAuth, requireAdmin }) {
  if (!app || !pool || typeof pool.query !== "function" ||
      typeof requireAuth !== "function" || typeof requireAdmin !== "function") {
    throw new TypeError("MySQL admin activity routes require app, pool, requireAuth and requireAdmin.");
  }

  app.get("/api/admin/activity", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const search = String(req.query.search || "").trim().slice(0, 100);
    const action = String(req.query.action || "").trim().slice(0, 100);
    const term = search ? "%" + search + "%" : null;
    const actionTerm = action ? "%" + action + "%" : null;
    const result = await pool.query(
      "SELECT l.id,l.action,l.entity_type,l.entity_id,l.details,l.created_at,u.full_name,u.username,u.email " +
      "FROM audit_logs l LEFT JOIN users u ON u.id=l.actor_id " +
      "WHERE (? IS NULL OR l.action LIKE ? OR l.entity_type LIKE ? OR COALESCE(u.username,'') LIKE ? OR COALESCE(u.email,'') LIKE ? OR COALESCE(l.entity_id,'') LIKE ?) " +
      "AND (? IS NULL OR l.action LIKE ?) ORDER BY l.created_at DESC LIMIT 200",
      [term, term, term, term, term, term, actionTerm, actionTerm]
    );
    res.set("Cache-Control", "no-store").json({ logs: result.rows });
  }));
}

module.exports = { registerMysqlAdminActivityRoutes };
