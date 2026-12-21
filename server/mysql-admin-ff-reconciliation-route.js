"use strict";

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlAdminFfReconciliationRoute(app, { pool, requireAuth, requireAdmin, webhookToken, appOrigin = "https://nexora-smm.onrender.com" }) {
  if (!app || !pool || typeof requireAuth !== "function" || typeof requireAdmin !== "function" || typeof webhookToken !== "function") {
    throw new TypeError("MySQL FF reconciliation route requires app, pool, auth middleware and webhookToken.");
  }

  app.get("/api/admin/orders/:id/ff-reconciliation", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const result = await pool.query(
      "SELECT o.id,o.user_id,o.target,o.quantity,o.charge_minor,o.status,o.created_at,o.updated_at,o.provider_order_id,s.name AS service_name,s.provider_service_id,u.full_name,u.username FROM orders o JOIN services s ON s.id=o.service_id JOIN users u ON u.id=o.user_id WHERE o.id=? LIMIT 1",
      [req.params.id]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Order not found." });

    const order = result.rows[0];
    const providerServiceId = String(order.provider_service_id || "");
    if (!providerServiceId.startsWith("ffreseller:") || providerServiceId.startsWith("ffreseller:U") || !order.provider_order_id) {
      return res.status(400).json({ error: "This is not a supported FF Reseller UID order." });
    }

    const events = await pool.query(
      "SELECT status,payload,created_at FROM ff_reseller_webhook_events WHERE order_id=? ORDER BY created_at DESC LIMIT 20",
      [order.id]
    );
    const origin = String(appOrigin).split(",")[0].replace(/\\/+$/, "");
    const callbackUrl = origin + "/api/webhooks/ff-reseller?token=" + webhookToken(order.provider_order_id);
    return res.set("Cache-Control", "no-store").json({ order, events: events.rows, callbackUrl });
  }));
}

module.exports = { registerMysqlAdminFfReconciliationRoute };
