"use strict";

const crypto = require("node:crypto");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function createWebhookToken(orderId, secret) {
  if (!secret) throw new Error("FF_RESELLER_API_KEY is not configured.");
  return crypto.createHmac("sha256", secret).update("ff-reseller-webhook:" + orderId).digest("hex");
}

function isValidWebhookToken(orderId, provided, secret) {
  if (typeof provided !== "string" || !/^[a-f0-9]{64}$/i.test(provided) || !secret) return false;
  const expected = Buffer.from(createWebhookToken(orderId, secret), "hex");
  const actual = Buffer.from(provided, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function registerMysqlFFWebhookRoute(app, {
  pool, rateLimiter, refundOrder, secret = process.env.FF_RESELLER_API_KEY,
  logger = console
}) {
  if (!app || !pool || typeof refundOrder !== "function") {
    throw new TypeError("MySQL FF webhook route requires app, pool and refundOrder.");
  }
  const middleware = typeof rateLimiter === "function" ? rateLimiter : (_req, _res, next) => next();

  app.post("/api/webhooks/ff-reseller", middleware, asyncRoute(async (req, res) => {
    const providerOrderId = String(req.body?.orderid || "");
    if (!/^[0-9a-f-]{36}$/i.test(providerOrderId)) {
      return res.status(400).json({ error: "Invalid order reference." });
    }
    if (!isValidWebhookToken(providerOrderId, String(req.query.token || ""), secret)) {
      return res.status(401).json({ error: "Invalid supplier webhook token." });
    }

    const status = String(req.body?.status || "").trim().toLowerCase();
    const accepted = ["success", "complete", "completed", "failed", "failure", "error", "cancelled", "canceled"];
    if (!accepted.includes(status)) return res.status(400).json({ error: "Unsupported supplier webhook status." });

    const found = await pool.query(
      "SELECT o.id,o.user_id,o.status,s.provider_service_id FROM orders o JOIN services s ON s.id=o.service_id WHERE o.provider_order_id=? LIMIT 1",
      [providerOrderId]
    );
    if (!found.rowCount) return res.status(404).json({ error: "Order not found." });
    const order = found.rows[0];
    const providerServiceId = String(order.provider_service_id || "");
    if (!providerServiceId.startsWith("ffreseller:") || providerServiceId.startsWith("ffreseller:U")) {
      return res.status(400).json({ error: "Webhook does not match a supported FF UID order." });
    }
    if (order.status !== "processing") return res.json({ ok: true, alreadyFinal: true, status: order.status });

    const payload = {
      content: typeof req.body?.content === "string" ? req.body.content.slice(0, 2000) : "",
      codes: Array.isArray(req.body?.codes) ? req.body.codes.slice(0, 20).map(value => String(value).slice(0, 200)) : []
    };
    await pool.query(
      "INSERT INTO ff_reseller_webhook_events(id,order_id,provider_order_id,status,payload) VALUES(?,?,?,?,?)",
      [crypto.randomUUID(), order.id, providerOrderId, status, JSON.stringify(payload)]
    );

    if (["success", "complete", "completed"].includes(status)) {
      logger.info("FF Reseller reported delivery; awaiting customer confirmation:", { orderId: providerOrderId });
      return res.json({ ok: true, status: "awaiting_customer_confirmation" });
    }

    const refunded = await refundOrder(order.id, order.user_id, "Automatic refund: FF Reseller webhook reported " + status);
    logger.info("FF Reseller webhook reported failed order:", { orderId: providerOrderId, refunded });
    return res.json({ ok: true, status: refunded ? "refunded" : "unchanged" });
  }));
}

module.exports = { registerMysqlFFWebhookRoute, createWebhookToken, isValidWebhookToken, asyncRoute };
