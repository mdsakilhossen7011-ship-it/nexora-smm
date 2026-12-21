"use strict";

const { randomUUID } = require("node:crypto");
const { z } = require("zod");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlProfileRealAdsRoutes(app, { pool, requireAuth, requireAdmin }) {
  if (!app || !pool || typeof requireAuth !== "function" || typeof requireAdmin !== "function") {
    throw new TypeError("MySQL profile and Real Ads routes require app, pool, requireAuth and requireAdmin.");
  }

  app.get("/api/me", requireAuth, asyncRoute(async (req, res) => {
    const result = await pool.query(
      "SELECT u.id,u.full_name,u.username,u.email,u.phone,u.role,u.created_at,w.balance_minor,w.total_spent_minor,w.balance_usd_minor,w.total_spent_usd_minor,COALESCE(p.migration_state,'not_prepared') AS currency_migration_state,COALESCE(p.usd_to_bdt_rate,128) AS usd_to_bdt_rate,(SELECT COUNT(*) FROM orders o WHERE o.user_id=u.id AND o.status='completed') AS completed_orders FROM users u JOIN wallet_accounts w ON w.user_id=u.id LEFT JOIN platform_currency_settings p ON p.id=TRUE WHERE u.id=? LIMIT 1",
      [req.user.id]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Account not found." });
    return res.set("Cache-Control", "no-store").json({ user: result.rows[0] });
  }));

  app.patch("/api/me", requireAuth, asyncRoute(async (req, res) => {
    const parsed = z.object({
      fullName: z.string().trim().min(2).max(120),
      phone: z.string().trim().max(32).optional().default("")
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter a valid name and phone number." });
    const result = await pool.query(
      "UPDATE users SET full_name=?,phone=? WHERE id=?",
      [parsed.data.fullName, parsed.data.phone || null, req.user.id]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Account not found." });
    const updated = await pool.query(
      "SELECT id,full_name,username,email,phone,role,created_at FROM users WHERE id=? LIMIT 1",
      [req.user.id]
    );
    return res.json({ user: updated.rows[0] });
  }));

  app.post("/api/real-ads/orders", requireAuth, asyncRoute(async (req, res) => {
    const parsed = z.object({
      videoUrl: z.string().trim().url().max(500),
      budgetBdt: z.number().int().min(100).max(100000),
      note: z.string().trim().max(500).optional().default("")
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter a valid Facebook video link and a budget between ৳100 and ৳100,000." });
    let video;
    try { video = new URL(parsed.data.videoUrl); } catch { return res.status(400).json({ error: "Enter a valid Facebook video link." }); }
    const host = video.hostname.toLowerCase().replace(/^www\\./, "");
    if (!["facebook.com", "m.facebook.com", "fb.watch", "web.facebook.com"].includes(host)) {
      return res.status(400).json({ error: "Only Facebook video, Reel or post links are accepted." });
    }
    if (video.protocol !== "https:") return res.status(400).json({ error: "Use a secure https:// Facebook link." });
    const id = randomUUID();
    await pool.query(
      "INSERT INTO real_ads_orders(id,user_id,video_url,budget_bdt,note,status,created_at,updated_at) VALUES(?,?,?,?,?,'pending',CURRENT_TIMESTAMP(3),CURRENT_TIMESTAMP(3))",
      [id, req.user.id, video.toString(), parsed.data.budgetBdt, parsed.data.note]
    );
    const created = await pool.query(
      "SELECT id,video_url,budget_bdt,note,status,created_at FROM real_ads_orders WHERE id=? LIMIT 1",
      [id]
    );
    return res.status(201).json({ order: created.rows[0], message: "Your Real Ads request was saved. No wallet balance was deducted." });
  }));

  app.get("/api/real-ads/orders", requireAuth, asyncRoute(async (req, res) => {
    const result = await pool.query(
      "SELECT id,video_url,budget_bdt,note,status,admin_note,created_at,updated_at FROM real_ads_orders WHERE user_id=? ORDER BY created_at DESC LIMIT 30",
      [req.user.id]
    );
    return res.set("Cache-Control", "no-store").json({ orders: result.rows });
  }));

  app.get("/api/admin/real-ads/orders", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const allowed = ["pending", "reviewing", "approved", "rejected", "completed", "canceled"];
    const status = allowed.includes(req.query.status) ? req.query.status : null;
    const search = String(req.query.search || "").trim().slice(0, 100);
    const term = search ? "%" + search + "%" : null;
    const result = await pool.query(
      "SELECT r.id,r.video_url,r.budget_bdt,r.note,r.status,r.admin_note,r.created_at,r.updated_at,u.full_name,u.username,u.email,u.phone FROM real_ads_orders r JOIN users u ON u.id=r.user_id WHERE (? IS NULL OR r.status=?) AND (? IS NULL OR r.video_url LIKE ? OR u.full_name LIKE ? OR u.username LIKE ? OR u.email LIKE ? OR CAST(r.id AS CHAR) LIKE ?) ORDER BY r.created_at DESC LIMIT 200",
      [status, status, term, term, term, term, term, term]
    );
    return res.set("Cache-Control", "no-store").json({ orders: result.rows });
  }));

  app.patch("/api/admin/real-ads/orders/:id", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const parsed = z.object({
      status: z.enum(["pending", "reviewing", "approved", "rejected", "completed", "canceled"]),
      adminNote: z.string().trim().max(1000).optional().default("")
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Choose a valid request status." });
    const client = await pool.connect();
    try {
      await client.begin();
      const updated = await client.query(
        "UPDATE real_ads_orders SET status=?,admin_note=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=?",
        [parsed.data.status, parsed.data.adminNote, req.params.id]
      );
      if (!updated.rowCount) {
        await client.rollback();
        return res.status(404).json({ error: "Real Ads request not found." });
      }
      const row = await client.query(
        "SELECT id,status,admin_note,updated_at FROM real_ads_orders WHERE id=? LIMIT 1",
        [req.params.id]
      );
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)",
        [randomUUID(), req.user.id, "real_ads_" + parsed.data.status, "real_ads_order", req.params.id, JSON.stringify({ status: parsed.data.status, adminNote: parsed.data.adminNote })]
      );
      await client.commit();
      return res.json({ ok: true, order: row.rows[0] });
    } catch (error) {
      try { await client.rollback(); } catch {}
      throw error;
    } finally { client.release(); }
  }));
}

module.exports = { registerMysqlProfileRealAdsRoutes };
