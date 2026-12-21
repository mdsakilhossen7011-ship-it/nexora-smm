"use strict";

const { randomUUID } = require("node:crypto");
const { z } = require("zod");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlAdminSettingsRoutes(app, { pool, requireAuth, requireAdmin }) {
  if (!app || !pool || typeof requireAuth !== "function" || typeof requireAdmin !== "function") {
    throw new TypeError("MySQL admin settings routes require app, pool, requireAuth and requireAdmin.");
  }

  async function audit(executor, actorId, action, entityType, details) {
    await executor.query(
      "INSERT INTO audit_logs(id,actor_id,action,entity_type,details) VALUES(?,?,?,?,?)",
      [randomUUID(), actorId, action, entityType, JSON.stringify(details || {})]
    );
  }

  app.get("/api/admin/maintenance", requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    const r = await pool.query("SELECT enabled,message FROM site_settings WHERE id=TRUE LIMIT 1");
    res.set("Cache-Control", "no-store").json(r.rows[0] || { enabled: false, message: "" });
  }));

  app.put("/api/admin/maintenance", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const parsed = z.object({
      enabled: z.boolean(),
      message: z.string().trim().max(1000)
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter a valid maintenance setting and message." });
    const { enabled, message } = parsed.data;
    if (enabled && message.length < 5) return res.status(400).json({ error: "When maintenance is ON, write a reason of at least 5 characters." });
    const client = await pool.connect();
    try {
      await client.begin();
      await client.query(
        "INSERT INTO site_settings(id,enabled,message,updated_at,updated_by) VALUES(TRUE,?,?,CURRENT_TIMESTAMP(3),?) ON DUPLICATE KEY UPDATE enabled=VALUES(enabled),message=VALUES(message),updated_at=CURRENT_TIMESTAMP(3),updated_by=VALUES(updated_by)",
        [enabled, message, req.user.id]
      );
      await audit(client, req.user.id, "site_maintenance_updated", "site_settings", { enabled, message });
      await client.commit();
      res.set("Cache-Control", "no-store").json({ ok: true, enabled, message });
    } catch (error) {
      try { await client.rollback(); } catch {}
      throw error;
    } finally { client.release(); }
  }));

  app.get("/api/admin/currency", requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    const r = await pool.query("SELECT usd_to_bdt_rate,updated_at FROM currency_settings WHERE id=TRUE LIMIT 1");
    res.set("Cache-Control", "no-store").json({
      usd_to_bdt_rate: Number(r.rows[0]?.usd_to_bdt_rate || 0),
      updated_at: r.rows[0]?.updated_at || null
    });
  }));

  app.put("/api/admin/currency", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const parsed = z.object({ usdToBdtRate: z.number().finite().min(1).max(10000) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter a valid USD to BDT rate between 1 and 10,000." });
    const rate = parsed.data.usdToBdtRate;
    const client = await pool.connect();
    try {
      await client.begin();
      await client.query(
        "INSERT INTO currency_settings(id,usd_to_bdt_rate,updated_at,updated_by) VALUES(TRUE,?,CURRENT_TIMESTAMP(3),?) ON DUPLICATE KEY UPDATE usd_to_bdt_rate=VALUES(usd_to_bdt_rate),updated_at=CURRENT_TIMESTAMP(3),updated_by=VALUES(updated_by)",
        [rate, req.user.id]
      );
      await audit(client, req.user.id, "currency_rate_updated", "currency_settings", { usd_to_bdt_rate: rate });
      await client.commit();
      const r = await client.query("SELECT usd_to_bdt_rate,updated_at FROM currency_settings WHERE id=TRUE LIMIT 1");
      res.set("Cache-Control", "no-store").json({ settings: r.rows[0] });
    } catch (error) {
      try { await client.rollback(); } catch {}
      throw error;
    } finally { client.release(); }
  }));

  app.get("/api/platform-currency", asyncRoute(async (_req, res) => {
    let setting = null;
    try {
      const r = await pool.query(
        "SELECT wallet_currency,target_currency,usd_to_bdt_rate,migration_state FROM platform_currency_settings WHERE id=TRUE LIMIT 1"
      );
      setting = r.rows[0] || null;
    } catch (error) {
      if (error.code !== "ER_NO_SUCH_TABLE") throw error;
    }
    res.set("Cache-Control", "no-store").json({ currency: {
      wallet_currency: setting?.wallet_currency || "BDT",
      target_currency: setting?.target_currency || "USD",
      usd_to_bdt_rate: Number(setting?.usd_to_bdt_rate || 128),
      migration_state: setting?.migration_state || "not_prepared",
      live: false
    }});
  }));

  app.get("/api/admin/platform-currency", requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    const r = await pool.query("SELECT wallet_currency,target_currency,usd_to_bdt_rate,migration_state,updated_at FROM platform_currency_settings WHERE id=TRUE LIMIT 1");
    const x = r.rows[0];
    if (!x) return res.status(503).json({ error: "USD currency preparation migration has not been applied yet." });
    res.set("Cache-Control", "no-store").json({ settings: {
      wallet_currency: x.wallet_currency,
      target_currency: x.target_currency,
      usd_to_bdt_rate: Number(x.usd_to_bdt_rate),
      migration_state: x.migration_state,
      updated_at: x.updated_at
    }});
  }));

  app.put("/api/admin/platform-currency", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const parsed = z.object({ usdToBdtRate: z.number().finite().min(1).max(10000) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter a valid USD to BDT rate between 1 and 10,000." });
    const client = await pool.connect();
    try {
      await client.begin();
      const r = await client.query(
        "UPDATE platform_currency_settings SET usd_to_bdt_rate=?,updated_at=CURRENT_TIMESTAMP(3),updated_by=? WHERE id=TRUE AND migration_state IN ('prepared','dual_write')",
        [parsed.data.usdToBdtRate, req.user.id]
      );
      if (!r.rowCount) {
        await client.rollback();
        return res.status(409).json({ error: "The currency setting is unavailable or the USD cutover has already started. No rate was changed." });
      }
      await audit(client, req.user.id, "platform_usd_exchange_rate_updated", "platform_currency_settings", { usd_to_bdt_rate: parsed.data.usdToBdtRate });
      const current = await client.query("SELECT wallet_currency,target_currency,usd_to_bdt_rate,migration_state,updated_at FROM platform_currency_settings WHERE id=TRUE");
      await client.commit();
      res.set("Cache-Control", "no-store").json({ settings: current.rows[0] });
    } catch (error) {
      try { await client.rollback(); } catch {}
      throw error;
    } finally { client.release(); }
  }));

  app.get("/api/admin/system", requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    const counts = await pool.query(`
      SELECT
        (SELECT COUNT(*) FROM users WHERE role='user') AS users,
        (SELECT COUNT(*) FROM orders) AS orders,
        (SELECT COUNT(*) FROM services) AS services,
        (SELECT COUNT(*) FROM money_requests WHERE status='pending') AS pending_money,
        (SELECT COUNT(*) FROM support_tickets WHERE status IN ('open','in_progress')) AS open_tickets
    `);
    res.set("Cache-Control", "no-store").json({
      database: true,
      environment: process.env.NODE_ENV || "development",
      orderFulfilmentEnabled: process.env.ORDER_FULFILMENT_ENABLED === "true",
      counts: counts.rows[0],
      paymentMode: "Manual review (bKash, Nagad, Rocket, upay)",
      secretsEditable: false
    });
  }));
}

module.exports = { registerMysqlAdminSettingsRoutes };
