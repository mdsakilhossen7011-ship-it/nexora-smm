"use strict";

const { z } = require("zod");
const { creditOrderRefund } = require("./mysql-order-sync");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlAdminOrderActionRoutes(app, { pool, requireAuth, requireAdmin }) {
  if (!app || !pool || typeof requireAuth !== "function" || typeof requireAdmin !== "function") {
    throw new TypeError("MySQL admin order actions require app, pool, requireAuth and requireAdmin.");
  }

  app.post("/api/admin/orders/:id/confirm-delivered", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const parsed = z.object({
      reason: z.string().trim().min(10).max(250),
      customerConfirmed: z.literal(true)
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Customer confirmation details are required (10–250 characters)." });
    const client = await pool.connect();
    try {
      await client.begin();
      const found = await client.query(
        "SELECT o.id,o.status,o.provider_order_id,s.provider_service_id FROM orders o JOIN services s ON s.id=o.service_id WHERE o.id=? LIMIT 1 FOR UPDATE",
        [req.params.id]
      );
      if (!found.rowCount) { await client.rollback(); return res.status(404).json({ error: "Order not found." }); }
      const order = found.rows[0];
      if (!String(order.provider_service_id || "").startsWith("ffreseller:") || String(order.provider_service_id).startsWith("ffreseller:U") || !order.provider_order_id) {
        await client.rollback(); return res.status(400).json({ error: "This is not a supported FF Reseller UID order." });
      }
      if (order.status !== "processing") { await client.rollback(); return res.status(409).json({ error: "Only a processing order can be reconciled." }); }
      const updated = await client.query("UPDATE orders SET status='completed',updated_at=CURRENT_TIMESTAMP(3) WHERE id=? AND status='processing'", [order.id]);
      if (updated.rowCount !== 1) { await client.rollback(); return res.status(409).json({ error: "Order status changed. Refresh and review it again." }); }
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,entity_type,entity_id,details) VALUES(UUID(),?,'ff_reseller_delivery_customer_confirmed','order',?,?)",
        [req.user.id, order.id, JSON.stringify({ provider_order_id: order.provider_order_id, customer_confirmation: parsed.data.reason })]
      );
      await client.commit();
      return res.json({ ok: true, status: "completed" });
    } catch (error) { try { await client.rollback(); } catch {} throw error; }
    finally { client.release(); }
  }));

  app.post("/api/admin/orders/:id/social-status", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const parsed = z.object({
      status: z.enum(["completed", "refunded"]),
      reason: z.string().trim().min(5).max(250)
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Choose Complete/Success or Reject and provide a reason (5–250 characters)." });
    const client = await pool.connect();
    try {
      await client.begin();
      const found = await client.query(
        "SELECT o.id,o.user_id,o.charge_minor,o.charge_usd_minor,o.usd_to_bdt_rate_applied,o.status,s.category FROM orders o JOIN services s ON s.id=o.service_id WHERE o.id=? LIMIT 1 FOR UPDATE",
        [req.params.id]
      );
      if (!found.rowCount) { await client.rollback(); return res.status(404).json({ error: "Order not found." }); }
      const order = found.rows[0];
      if (!["facebook", "instagram", "tiktok", "youtube", "telegram"].includes(order.category)) {
        await client.rollback(); return res.status(400).json({ error: "Manual social-order status is only available for Facebook, Instagram, TikTok, YouTube and Telegram orders." });
      }
      if (!["pending", "processing"].includes(order.status)) {
        await client.rollback(); return res.status(409).json({ error: "This order is already finalized. Refresh the order history." });
      }
      let refunded = "0";
      if (parsed.data.status === "refunded" && BigInt(order.charge_minor) > 0n) {
        await creditOrderRefund(client, {
          userId: order.user_id, orderId: order.id,
          amountBdtMinor: String(order.charge_minor),
          amountUsdMinor: order.charge_usd_minor,
          rate: order.usd_to_bdt_rate_applied,
          note: "Social order rejected and refunded: " + parsed.data.reason,
          actorId: req.user.id
        });
        refunded = String(order.charge_minor);
      }
      const updated = await client.query(
        "UPDATE orders SET status=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=? AND status=?",
        [parsed.data.status, order.id, order.status]
      );
      if (updated.rowCount !== 1) { await client.rollback(); return res.status(409).json({ error: "Order status changed. Refresh and try again." }); }
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,entity_type,entity_id,details) VALUES(UUID(),?,?,'order',?,?)",
        [req.user.id, parsed.data.status === "completed" ? "social_order_marked_completed" : "social_order_rejected_refunded", order.id,
          JSON.stringify({ category: order.category, previous_status: order.status, status: parsed.data.status, reason: parsed.data.reason, refunded_minor: refunded })]
      );
      await client.commit();
      return res.json({ ok: true, status: parsed.data.status, refunded_minor: refunded });
    } catch (error) { try { await client.rollback(); } catch {} throw error; }
    finally { client.release(); }
  }));

  app.post("/api/admin/orders/:id/cancel-refund", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const parsed = z.object({ reason: z.string().trim().min(5).max(250) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter a cancellation reason (5–250 characters)." });
    const client = await pool.connect();
    try {
      await client.begin();
      const found = await client.query(
        "SELECT id,user_id,charge_minor,charge_usd_minor,usd_to_bdt_rate_applied,status FROM orders WHERE id=? LIMIT 1 FOR UPDATE",
        [req.params.id]
      );
      if (!found.rowCount) { await client.rollback(); return res.status(404).json({ error: "Order not found." }); }
      const order = found.rows[0];
      if (order.status !== "pending") {
        await client.rollback();
        return res.status(409).json({ error: "Only pending orders can be canceled here. Check supplier status before changing any processing order." });
      }
      const amount = BigInt(order.charge_minor);
      if (amount > 0n) {
        await creditOrderRefund(client, {
          userId: order.user_id, orderId: order.id,
          amountBdtMinor: amount.toString(),
          amountUsdMinor: order.charge_usd_minor,
          rate: order.usd_to_bdt_rate_applied,
          note: "Order cancellation refund: " + parsed.data.reason,
          actorId: req.user.id
        });
      }
      const nextStatus = amount > 0n ? "refunded" : "canceled";
      await client.query("UPDATE orders SET status=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=?", [nextStatus, order.id]);
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,entity_type,entity_id,details) VALUES(UUID(),?,'order_canceled_refunded','order',?,?)",
        [req.user.id, order.id, JSON.stringify({ amount_minor: amount.toString(), reason: parsed.data.reason, status: nextStatus })]
      );
      await client.commit();
      return res.json({ ok: true, status: nextStatus, refunded_minor: amount.toString() });
    } catch (error) { try { await client.rollback(); } catch {} throw error; }
    finally { client.release(); }
  }));
}

module.exports = { registerMysqlAdminOrderActionRoutes };
