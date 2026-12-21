"use strict";

function mysqlBoolean(value) { return value === true || value === 1 || value === "1"; }
function mysqlNullableBoolean(value) { return value == null ? null : mysqlBoolean(value); }

function defaultAsyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlOrderReadRoutes(app, dependencies = {}) {
  const {
    pool,
    requireAuth,
    smmCoderRequest,
    asyncRoute = defaultAsyncRoute,
    syncSmmCoderOrder,
    syncFFResellerOrder
  } = dependencies;

  if (!app || !pool || typeof pool.query !== "function" || typeof requireAuth !== "function") {
    throw new TypeError("MySQL order routes require an Express app, MySQL pool, and auth middleware.");
  }
  if (typeof smmCoderRequest !== "function" || typeof syncSmmCoderOrder !== "function" || typeof syncFFResellerOrder !== "function") {
    throw new TypeError("MySQL order routes require supplier request and order synchronization handlers.");
  }

  app.get("/api/orders", requireAuth, asyncRoute(async (req, res) => {
    const pending = await pool.query(
      "SELECT o.id,o.provider_order_id FROM orders o WHERE o.user_id=? AND o.status='processing' AND o.provider_order_id IS NOT NULL ORDER BY o.created_at ASC LIMIT 20",
      [req.user.id]
    );
    for (const item of pending.rows) {
      const route = await pool.query(
        "SELECT provider_service_id FROM services WHERE id=(SELECT service_id FROM orders WHERE id=?)",
        [item.id]
      );
      if (String(route.rows[0]?.provider_service_id || "").startsWith("smmcoder:")) {
        await syncSmmCoderOrder(item.id, req.user.id);
      } else {
        await syncFFResellerOrder(item.id, req.user.id);
      }
    }
    const result = await pool.query(
      "SELECT o.id,o.target,o.quantity,o.charge_minor,o.charge_usd_minor,o.charge_currency,o.usd_to_bdt_rate_applied,o.status,o.created_at,o.provider_order_id,o.provider_remains,s.name AS service_name,s.category,s.provider_refill,s.provider_cancel FROM orders o JOIN services s ON s.id=o.service_id WHERE o.user_id=? ORDER BY o.created_at DESC LIMIT 100",
      [req.user.id]
    );
    const orders = result.rows.map(order => ({
      ...order,
      provider_refill: mysqlNullableBoolean(order.provider_refill),
      provider_cancel: mysqlNullableBoolean(order.provider_cancel)
    }));
    return res.json({ orders });
  }));

  app.post("/api/orders/:id/refill", requireAuth, asyncRoute(async (req, res) => {
    const found = await pool.query(
      "SELECT o.id,o.provider_order_id,o.status,s.provider_service_id,s.provider_refill FROM orders o JOIN services s ON s.id=o.service_id WHERE o.id=? AND o.user_id=?",
      [req.params.id, req.user.id]
    );
    if (!found.rowCount) return res.status(404).json({ error: "Order not found." });
    const order = found.rows[0];
    if (!String(order.provider_service_id || "").startsWith("smmcoder:") || !order.provider_order_id || !mysqlBoolean(order.provider_refill)) {
      return res.status(400).json({ error: "Refill is not available for this service." });
    }
    if (order.status !== "completed") {
      return res.status(409).json({ error: "Refill can only be requested after the order is completed." });
    }
    const result = await smmCoderRequest("refill", { order: order.provider_order_id });
    if (!result?.refill) return res.status(502).json({ error: "SMMCoder did not confirm the refill request." });
    return res.status(202).json({
      ok: true,
      refill: result.refill,
      message: "Refill request submitted to SMMCoder."
    });
  }));

  app.post("/api/orders/:id/cancel", requireAuth, asyncRoute(async (req, res) => {
    const found = await pool.query(
      "SELECT o.id,o.provider_order_id,o.status,s.provider_service_id,s.provider_cancel FROM orders o JOIN services s ON s.id=o.service_id WHERE o.id=? AND o.user_id=?",
      [req.params.id, req.user.id]
    );
    if (!found.rowCount) return res.status(404).json({ error: "Order not found." });
    const order = found.rows[0];
    if (!String(order.provider_service_id || "").startsWith("smmcoder:") || !order.provider_order_id || !mysqlBoolean(order.provider_cancel)) {
      return res.status(400).json({ error: "Cancellation is not available for this service." });
    }
    if (order.status !== "processing") return res.status(409).json({ error: "Only an order in progress can be canceled." });
    const result = await smmCoderRequest("cancel", { orders: order.provider_order_id });
    const item = Array.isArray(result)
      ? result.find(value => String(value.order) === String(order.provider_order_id))
      : result;
    if (!item || item.cancel === undefined || item.cancel?.error) {
      return res.status(409).json({
        error: item?.cancel?.error || "SMMCoder did not accept the cancellation request."
      });
    }
    return res.status(202).json({
      ok: true,
      message: "Cancellation requested. NEXORA will check the final delivered quantity and refund any undelivered amount automatically."
    });
  }));

  return { routesRegistered: true };
}

module.exports = { registerMysqlOrderReadRoutes };
