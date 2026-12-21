"use strict";

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlAdminOrderReadRoutes(app, { pool, requireAuth, requireAdmin }) {
  if (!app || !pool || typeof requireAuth !== "function" || typeof requireAdmin !== "function") {
    throw new TypeError("MySQL admin order read routes require app, pool, requireAuth and requireAdmin.");
  }

  app.get("/api/admin/orders", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const search = String(req.query.search || "").trim().slice(0, 100);
    const allowed = ["pending", "processing", "completed", "canceled", "refunded"];
    const status = allowed.includes(req.query.status) ? req.query.status : null;
    const term = search ? "%" + search + "%" : null;
    const result = await pool.query(
      "SELECT o.id,o.target,o.quantity,o.charge_minor,o.charge_usd_minor,o.charge_currency,o.usd_to_bdt_rate_applied,o.status,o.created_at,o.updated_at,o.provider_order_id,o.provider_error,s.name AS service_name,s.category,u.username,u.email FROM orders o JOIN services s ON s.id=o.service_id JOIN users u ON u.id=o.user_id WHERE (? IS NULL OR o.status=?) AND (? IS NULL OR o.target LIKE ? OR s.name LIKE ? OR u.username LIKE ? OR u.email LIKE ? OR CAST(o.id AS CHAR) LIKE ?) ORDER BY o.created_at DESC LIMIT 200",
      [status, status, term, term, term, term, term, term]
    );
    return res.set("Cache-Control", "no-store").json({ orders: result.rows });
  }));

  // Orders charged locally but lacking a supplier order ID are ambiguous:
  // the supplier may have accepted the request before the app process stopped.
  // Expose them for manual supplier-side verification; never auto-resubmit.
  app.get("/api/admin/orders/supplier-submission-review", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const result = await pool.query(
      "SELECT o.id,o.user_id,o.target,o.quantity,o.charge_minor,o.charge_usd_minor,o.status,o.created_at,o.updated_at,o.provider_order_id,o.provider_error,s.name AS service_name,s.provider_service_id,u.username,u.email FROM orders o JOIN services s ON s.id=o.service_id JOIN users u ON u.id=o.user_id WHERE o.status='processing' AND o.provider_order_id IS NULL AND s.provider_service_id LIKE 'smmcoder:%' AND o.created_at<=CURRENT_TIMESTAMP(3)-INTERVAL 2 MINUTE ORDER BY o.created_at ASC LIMIT 200"
    );
    const orders = result.rows.map(order => ({
      ...order,
      supplier_submission_state: "unknown",
      safe_action: "Verify in SMMCoder panel before any manual action. Do not resubmit automatically."
    }));
    return res.set("Cache-Control", "no-store").json({
      warning: "These orders may already have been accepted by the supplier. Verify supplier-side records before retrying or refunding.",
      orders
    });
  }));

  app.get("/api/admin/orders/:id", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const result = await pool.query(
      "SELECT o.id,o.user_id,o.target,o.quantity,o.charge_minor,o.charge_usd_minor,o.charge_currency,o.usd_to_bdt_rate_applied,o.status,o.created_at,o.updated_at,o.provider_order_id,o.provider_error,s.name AS service_name,s.category,u.full_name,u.username,u.email,u.phone FROM orders o JOIN services s ON s.id=o.service_id JOIN users u ON u.id=o.user_id WHERE o.id=? LIMIT 1",
      [req.params.id]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Order not found." });
    return res.set("Cache-Control", "no-store").json({ order: result.rows[0] });
  }));
}

module.exports = { registerMysqlAdminOrderReadRoutes };
