"use strict";

const { z } = require("zod");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlDeveloperApiRoute(app, {
  pool, hashToken, createOrder, apiRateLimiter = (_req, _res, next) => next()
}) {
  if (!app || !pool || typeof pool.query !== "function"
      || typeof hashToken !== "function" || typeof createOrder !== "function"
      || typeof apiRateLimiter !== "function") {
    throw new TypeError("MySQL developer API requires app, pool, hashToken, createOrder and rateLimit.");
  }

  app.post("/api/v2", apiRateLimiter, asyncRoute(async (req, res) => {
    const apiKey = String(req.body?.key || req.headers["x-api-key"] || "");
    const action = String(req.body?.action || "").trim().toLowerCase();
    if (!/^nx_live_[A-Za-z0-9_-]{30,}$/.test(apiKey)) {
      return res.status(401).json({ error: "Invalid API key." });
    }

    const found = await pool.query(
      "SELECT u.id,u.status,u.role,k.id AS api_key_id FROM user_api_keys k JOIN users u ON u.id=k.user_id WHERE k.key_hash=? AND k.revoked_at IS NULL LIMIT 1",
      [hashToken(apiKey)]
    );
    if (!found.rowCount || found.rows[0].status !== "active"
        || !["user", "admin"].includes(found.rows[0].role)) {
      return res.status(401).json({ error: "Invalid API key or inactive account." });
    }
    const apiUser = found.rows[0];
    await pool.query(
      "UPDATE user_api_keys SET last_used_at=CURRENT_TIMESTAMP(3) WHERE id=?",
      [apiUser.api_key_id]
    );

    if (action === "services") {
      const currency = await pool.query(
        "SELECT migration_state FROM platform_currency_settings WHERE id=TRUE LIMIT 1"
      );
      const usdMode = currency.rows[0]?.migration_state === "dual_write";
      const result = await pool.query(
        "SELECT id,category,name,description,price_per_1000_minor,price_usd_minor,min_quantity,max_quantity FROM services WHERE enabled=TRUE ORDER BY category,name"
      );
      return res.json(result.rows.map(service => {
        const useBdt = service.category === "free_fire" || !usdMode;
        const minor = useBdt ? service.price_per_1000_minor
          : (service.price_usd_minor ?? service.price_per_1000_minor);
        return {
          service: service.id,
          name: service.name,
          category: service.category,
          description: service.description || "",
          rate: Number(minor) / 100,
          min: service.min_quantity,
          max: service.max_quantity,
          currency: useBdt ? "BDT" : "USD"
        };
      }));
    }

    if (action === "balance") {
      const currency = await pool.query(
        "SELECT migration_state FROM platform_currency_settings WHERE id=TRUE LIMIT 1"
      );
      const usdMode = currency.rows[0]?.migration_state === "dual_write";
      const result = await pool.query(
        "SELECT balance_minor,balance_usd_minor FROM wallet_accounts WHERE user_id=? LIMIT 1",
        [apiUser.id]
      );
      if (!result.rowCount) return res.status(404).json({ error: "Wallet account not found." });
      if (usdMode && result.rows[0].balance_usd_minor == null) {
        return res.status(409).json({ error: "USD wallet is not initialized for this account." });
      }
      const balance = usdMode ? result.rows[0].balance_usd_minor : result.rows[0].balance_minor;
      return res.json({ balance: Number(balance || 0) / 100, currency: usdMode ? "USD" : "BDT" });
    }

    if (action === "status") {
      const parsed = z.object({ order: z.string().uuid() }).safeParse({ order: req.body?.order });
      if (!parsed.success) return res.status(400).json({ error: "A valid order ID is required." });
      const result = await pool.query(
        "SELECT id,status,charge_minor,charge_usd_minor,charge_currency,created_at FROM orders WHERE id=? AND user_id=? LIMIT 1",
        [parsed.data.order, apiUser.id]
      );
      if (!result.rowCount) return res.status(404).json({ error: "Order not found." });
      const order = result.rows[0];
      const useUsd = order.charge_currency === "USD" && order.charge_usd_minor != null;
      return res.json({
        order: order.id,
        status: order.status,
        charge: Number(useUsd ? order.charge_usd_minor : order.charge_minor) / 100,
        currency: useUsd ? "USD" : "BDT",
        created_at: order.created_at
      });
    }

    if (action === "add") {
      const parsed = z.object({
        service: z.string().uuid(),
        quantity: z.number().int().positive().safe(),
        link: z.string().max(500).optional(),
        target: z.string().max(500).optional()
      }).safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Provide valid service, quantity and link/target values." });
      }
      const target = String(parsed.data.link ?? parsed.data.target ?? "").trim();
      if (target.length > 500) {
        return res.status(400).json({ error: "Provide valid service, quantity and link/target values." });
      }
      const fakeRes = {
        statusCode: 200,
        payload: null,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.payload = data; return this; }
      };
      await createOrder({
        user: { id: apiUser.id },
        body: { serviceId: parsed.data.service, quantity: parsed.data.quantity, target }
      }, fakeRes);
      const payload = fakeRes.payload || {};
      if (fakeRes.statusCode >= 400) {
        return res.status(fakeRes.statusCode).json({
          error: payload.error || payload.message || "Order could not be submitted.",
          refunded: Boolean(payload.refunded)
        });
      }
      const orderId = payload.order?.id;
      if (!orderId) return res.status(502).json({ error: "Order service returned an invalid response." });
      const details = await pool.query(
        "SELECT charge_minor,charge_usd_minor,charge_currency FROM orders WHERE id=? AND user_id=? LIMIT 1",
        [orderId, apiUser.id]
      );
      const order = details.rows[0];
      const useUsd = order?.charge_currency === "USD" && order.charge_usd_minor != null;
      const chargeMinor = order
        ? (useUsd ? order.charge_usd_minor : order.charge_minor)
        : (payload.order.charge_minor ?? 0);
      return res.json({
        order: orderId,
        status: payload.order.status || "processing",
        charge: Number(chargeMinor) / 100,
        currency: useUsd ? "USD" : "BDT",
        message: payload.message || "Order accepted."
      });
    }

    return res.status(400).json({ error: "Invalid action. Use services, balance, add or status." });
  }));
}

module.exports = { registerMysqlDeveloperApiRoute, asyncRoute };
