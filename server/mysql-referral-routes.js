"use strict";

const { randomUUID } = require("node:crypto");

function registerMysqlReferralRoutes(app, {
  pool,
  requireAuth = (_req, _res, next) => next(),
  requireAdmin = (_req, _res, next) => next(),
  asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next)
} = {}) {
  if (!app || !pool || typeof pool.query !== "function") {
    throw new TypeError("MySQL referral routes require an Express app and MySQL pool.");
  }

  app.get("/api/referrals/me", requireAuth, asyncRoute(async (req, res) => {
    const result = await pool.query(
      "SELECT u.referral_code,(SELECT COUNT(*) FROM users child WHERE child.referred_by=u.id) AS referred_count FROM users u WHERE u.id=?",
      [req.user.id]
    );
    return res.json(result.rows[0] || {});
  }));

  app.get("/api/referrals/leaderboard", requireAuth, asyncRoute(async (_req, res) => {
    const result = await pool.query(
      "SELECT u.username,COUNT(child.id) AS referrals FROM users u LEFT JOIN users child ON child.referred_by=u.id WHERE u.role=? GROUP BY u.id,u.username HAVING COUNT(child.id)>0 ORDER BY referrals DESC,u.created_at ASC LIMIT 10",
      ["user"]
    );
    return res.json({ leaders: result.rows });
  }));

  app.get("/api/admin/growth", requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    const [settings, stats, referrals, leaders] = await Promise.all([
      pool.query("SELECT commission_percent,enabled,updated_at FROM referral_settings WHERE id=TRUE"),
      pool.query("SELECT COUNT(*) AS total_users,SUM(CASE WHEN referred_by IS NOT NULL THEN 1 ELSE 0 END) AS referred_users,COUNT(DISTINCT referred_by) AS active_referrers FROM users WHERE role=?", ["user"]),
      pool.query("SELECT child.id,child.full_name,child.username,child.email,child.created_at,ref.full_name AS referrer_name,ref.username AS referrer_username,ref.referral_code FROM users child JOIN users ref ON ref.id=child.referred_by ORDER BY child.created_at DESC LIMIT 200"),
      pool.query("SELECT ref.id,ref.full_name,ref.username,ref.referral_code,COUNT(child.id) AS referral_count FROM users ref JOIN users child ON child.referred_by=ref.id WHERE ref.role=? GROUP BY ref.id,ref.full_name,ref.username,ref.referral_code,ref.created_at ORDER BY referral_count DESC,ref.created_at ASC LIMIT 10", ["user"])
    ]);
    return res.json({
      settings: settings.rows[0] || { commission_percent: "5.00", enabled: false },
      stats: stats.rows[0] || { total_users: 0, referred_users: 0, active_referrers: 0 },
      referrals: referrals.rows,
      leaders: leaders.rows
    });
  }));

  app.patch("/api/admin/growth/settings", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const body = req.body || {};
    const rate = body.commissionPercent;
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0 || rate > 50 || typeof body.enabled !== "boolean") {
      return res.status(400).json({ error: "Commission rate must be between 0 and 50 percent." });
    }
    // Keep the setting change and its audit record atomic. A failed audit
    // insert must never leave an unaudited commission-rate change committed.
    const client = await pool.connect();
    try {
      await client.begin();
      await client.query(
        "INSERT INTO referral_settings(id,commission_percent,enabled,updated_at) VALUES(TRUE,?,?,CURRENT_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE commission_percent=VALUES(commission_percent),enabled=VALUES(enabled),updated_at=CURRENT_TIMESTAMP(3)",
        [rate, body.enabled]
      );
      const result = await client.query(
        "SELECT commission_percent,enabled,updated_at FROM referral_settings WHERE id=TRUE"
      );
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,entity_type,details) VALUES(?,?,?,?,?)",
        [randomUUID(), req.user.id, "referral_settings_updated", "referral_settings", JSON.stringify({ commissionPercent: rate, enabled: body.enabled })]
      );
      await client.commit();
      return res.json({ settings: result.rows[0] });
    } catch (error) {
      try { await client.rollback(); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }));

  return { routesRegistered: true };
}

module.exports = { registerMysqlReferralRoutes };
