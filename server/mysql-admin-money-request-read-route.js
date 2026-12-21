"use strict";

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlAdminMoneyRequestReadRoute(app, { pool, requireAuth, requireAdmin }) {
  if (!app || !pool || typeof requireAuth !== "function" || typeof requireAdmin !== "function") {
    throw new TypeError("MySQL admin money-request read route requires app, pool and admin middleware.");
  }

  app.get("/api/admin/money-requests", requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    const result = await pool.query(
      "SELECT m.*,u.username,u.email FROM money_requests m JOIN users u ON u.id=m.user_id ORDER BY m.created_at DESC LIMIT 200", []
    );
    return res.set("Cache-Control", "no-store").json({ requests: result.rows });
  }));
}

module.exports = { registerMysqlAdminMoneyRequestReadRoute };
