"use strict";

const crypto = require("node:crypto");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlDeveloperRoutes(app, { pool, requireAuth, hashToken }) {
  if (!app || !pool || typeof pool.query !== "function" || typeof pool.connect !== "function" ||
      typeof requireAuth !== "function" || typeof hashToken !== "function") {
    throw new TypeError("MySQL developer routes require app, pool, requireAuth and hashToken.");
  }

  app.get("/api/developer/api-key", requireAuth, asyncRoute(async (req, res) => {
    const result = await pool.query(
      "SELECT key_prefix,created_at,last_used_at FROM user_api_keys WHERE user_id=? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1",
      [req.user.id]
    );
    const key = result.rows[0] || null;
    res.set("Cache-Control", "no-store").json({
      active: Boolean(key),
      key_prefix: key?.key_prefix || null,
      created_at: key?.created_at || null,
      last_used_at: key?.last_used_at || null
    });
  }));

  app.post("/api/developer/api-key", requireAuth, asyncRoute(async (req, res) => {
    const key = "nx_live_" + crypto.randomBytes(32).toString("base64url");
    const prefix = key.slice(0, 15);
    const client = await pool.connect();
    try {
      await client.begin();
      await client.query(
        "UPDATE user_api_keys SET revoked_at=CURRENT_TIMESTAMP(3) WHERE user_id=? AND revoked_at IS NULL",
        [req.user.id]
      );
      await client.query(
        "INSERT INTO user_api_keys(id,user_id,key_hash,key_prefix,created_at) VALUES(?,?,?,?,CURRENT_TIMESTAMP(3))",
        [crypto.randomUUID(), req.user.id, hashToken(key), prefix]
      );
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,entity_type,details) VALUES(?,?,?,?,?)",
        [crypto.randomUUID(), req.user.id, "customer_api_key_created", "user_api_key", JSON.stringify({ key_prefix: prefix })]
      );
      await client.commit();
    } catch (error) {
      try { await client.rollback(); } catch {}
      throw error;
    } finally {
      client.release();
    }
    res.set("Cache-Control", "no-store").json({
      ok: true,
      key,
      warning: "Copy this key now. It will not be shown again."
    });
  }));

  app.delete("/api/developer/api-key", requireAuth, asyncRoute(async (req, res) => {
    const client = await pool.connect();
    try {
      await client.begin();
      await client.query(
        "UPDATE user_api_keys SET revoked_at=CURRENT_TIMESTAMP(3) WHERE user_id=? AND revoked_at IS NULL",
        [req.user.id]
      );
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,entity_type,details) VALUES(?,?,?,?,?)",
        [crypto.randomUUID(), req.user.id, "customer_api_key_revoked", "user_api_key", JSON.stringify({})]
      );
      await client.commit();
    } catch (error) {
      try { await client.rollback(); } catch {}
      throw error;
    } finally {
      client.release();
    }
    res.set("Cache-Control", "no-store").json({ ok: true });
  }));
}

module.exports = { registerMysqlDeveloperRoutes };
