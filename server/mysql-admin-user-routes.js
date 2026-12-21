"use strict";

const { randomUUID } = require("node:crypto");
const { z } = require("zod");
const { bdtMinorToUsdMinor } = require("./currency");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlAdminUserRoutes(app, { pool, requireAuth, requireAdmin }) {
  if (!app || !pool || typeof requireAuth !== "function" || typeof requireAdmin !== "function") {
    throw new TypeError("MySQL admin user routes require app, pool, requireAuth and requireAdmin.");
  }

  const userProjection = `
    SELECT u.id,u.full_name,u.username,u.email,u.phone,u.status,u.role,u.created_at,
      w.balance_minor,w.balance_usd_minor,w.total_spent_minor,w.total_spent_usd_minor,
      ca.balance_minor AS commission_balance_minor,ca.balance_usd_minor AS commission_balance_usd_minor,
      (SELECT COUNT(*) FROM orders o WHERE o.user_id=u.id) AS total_orders,
      (SELECT COUNT(*) FROM orders o WHERE o.user_id=u.id AND o.status='completed') AS completed_orders
    FROM users u
    JOIN wallet_accounts w ON w.user_id=u.id
    LEFT JOIN commission_accounts ca ON ca.user_id=u.id
  `;

  app.get("/api/admin/users", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const search = String(req.query.search || "").trim().slice(0, 100);
    const status = ["active", "blocked"].includes(req.query.status) ? req.query.status : null;
    const term = search ? "%" + search + "%" : null;
    const result = await pool.query(
      userProjection + `
        WHERE u.role='user'
          AND (? IS NULL OR u.full_name LIKE ? OR u.username LIKE ? OR u.email LIKE ? OR COALESCE(u.phone,'') LIKE ?)
          AND (? IS NULL OR u.status=?)
        ORDER BY u.created_at DESC LIMIT 200
      `,
      [term, term, term, term, term, status, status]
    );
    return res.json({ users: result.rows });
  }));

  app.get("/api/admin/users/:id", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const user = await pool.query(userProjection + " WHERE u.id=? AND u.role='user' LIMIT 1", [req.params.id]);
    if (!user.rowCount) return res.status(404).json({ error: "User not found." });
    const ledger = await pool.query(
      "SELECT amount_minor,amount_usd_minor,currency,usd_to_bdt_rate_applied,entry_type,note,created_at FROM wallet_ledger WHERE user_id=? ORDER BY created_at DESC LIMIT 10",
      [req.params.id]
    );
    return res.json({ user: user.rows[0], recent_activity: ledger.rows });
  }));

  app.post("/api/admin/users/:id/balance", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const parsed = z.object({
      amount: z.number().finite().multipleOf(0.01).min(-500000).max(500000).refine(v => Math.round(v * 100) !== 0),
      reason: z.string().trim().min(5).max(250)
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter a non-zero amount (maximum ৳500,000) and a reason of 5–250 characters." });

    const amountMinor = BigInt(Math.round(parsed.data.amount * 100));
    const client = await pool.connect();
    try {
      await client.begin();
      const user = await client.query("SELECT id FROM users WHERE id=? AND role='user' LIMIT 1 FOR UPDATE", [req.params.id]);
      if (!user.rowCount) {
        await client.rollback();
        return res.status(404).json({ error: "User not found." });
      }
      const wallet = await client.query("SELECT balance_minor,balance_usd_minor FROM wallet_accounts WHERE user_id=? LIMIT 1 FOR UPDATE", [req.params.id]);
      if (!wallet.rowCount) {
        await client.rollback();
        return res.status(409).json({ error: "Wallet account is missing." });
      }
      const next = BigInt(wallet.rows[0].balance_minor) + amountMinor;
      if (next < 0n) {
        await client.rollback();
        return res.status(400).json({ error: "This adjustment would make the user's balance negative." });
      }
      const currency = await client.query("SELECT usd_to_bdt_rate,migration_state FROM platform_currency_settings WHERE id=TRUE LIMIT 1 FOR UPDATE");
      const dualWrite = currency.rows[0]?.migration_state === "dual_write";
      const rate = Number(currency.rows[0]?.usd_to_bdt_rate || 128);
      if (dualWrite && (!Number.isFinite(rate) || rate <= 0)) throw new Error("Invalid platform USD conversion rate; adjustment blocked.");
      const usdDelta = dualWrite
        ? BigInt(bdtMinorToUsdMinor((amountMinor < 0n ? -amountMinor : amountMinor).toString(), rate)) * (amountMinor < 0n ? -1n : 1n)
        : null;
      let nextUsd = null;
      if (dualWrite) {
        if (wallet.rows[0].balance_usd_minor == null) {
          await client.rollback();
          return res.status(409).json({ error: "USD shadow balance is not initialized; adjustment was not applied." });
        }
        nextUsd = BigInt(wallet.rows[0].balance_usd_minor) + usdDelta;
        if (nextUsd < 0n) {
          await client.rollback();
          return res.status(400).json({ error: "This adjustment would make the user's USD balance negative." });
        }
        await client.query("UPDATE wallet_accounts SET balance_minor=?,balance_usd_minor=?,updated_at=CURRENT_TIMESTAMP(3) WHERE user_id=?", [next.toString(), nextUsd.toString(), req.params.id]);
      } else {
        await client.query("UPDATE wallet_accounts SET balance_minor=?,updated_at=CURRENT_TIMESTAMP(3) WHERE user_id=?", [next.toString(), req.params.id]);
      }
      await client.query(
        "INSERT INTO wallet_ledger(id,user_id,amount_minor,entry_type,note,created_by,amount_usd_minor,currency,usd_to_bdt_rate_applied) VALUES(?,?,?,'admin_adjustment',?,?,?,?,?)",
        [randomUUID(), req.params.id, amountMinor.toString(), parsed.data.reason, req.user.id, dualWrite ? usdDelta.toString() : null, dualWrite ? "USD" : "BDT", dualWrite ? rate : null]
      );
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,entity_type,entity_id,details) VALUES(?,?,'user_balance_adjusted','user',?,?)",
        [randomUUID(), req.user.id, req.params.id, JSON.stringify({ amount_minor: amountMinor.toString(), reason: parsed.data.reason })]
      );
      await client.commit();
      return res.json({ ok: true, balance_minor: next.toString(), ...(dualWrite ? { balance_usd_minor: nextUsd.toString() } : {}) });
    } catch (error) {
      try { await client.rollback(); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }));

  app.patch("/api/admin/users/:id/status", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const parsed = z.object({ status: z.enum(["active", "blocked"]) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Choose active or blocked." });
    const client = await pool.connect();
    try {
      await client.begin();
      const updated = await client.query(
        "UPDATE users SET status=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=? AND role='user'",
        [parsed.data.status, req.params.id]
      );
      if (updated.rowCount !== 1) {
        await client.rollback();
        return res.status(404).json({ error: "User not found." });
      }
      if (parsed.data.status === "blocked") {
        await client.query("DELETE FROM sessions WHERE user_id=?", [req.params.id]);
      }
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)",
        [randomUUID(), req.user.id, "user_" + parsed.data.status, "user", req.params.id, JSON.stringify({ status: parsed.data.status })]
      );
      await client.commit();
      return res.json({ ok: true, status: parsed.data.status });
    } catch (error) {
      try { await client.rollback(); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }));
}

module.exports = { registerMysqlAdminUserRoutes, asyncRoute };
