"use strict";

const defaultAuth = require("./mysql-auth");

function defaultAsyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlAuthRoutes(app, dependencies = {}) {
  const {
    pool,
    z,
    bcrypt,
    newToken,
    hashToken,
    cookieOptions,
    asyncRoute = defaultAsyncRoute,
    fetchImpl = global.fetch,
    auth = defaultAuth,
    googleClientId = process.env.GOOGLE_CLIENT_ID || ""
  } = dependencies;

  if (!app || !pool || typeof pool.connect !== "function" || typeof pool.query !== "function") {
    throw new TypeError("MySQL auth routes require an Express app and MySQL adapter pool.");
  }
  if (!z || !bcrypt || typeof newToken !== "function" || typeof hashToken !== "function" || !cookieOptions) {
    throw new TypeError("MySQL auth routes require zod, bcrypt, token helpers, and cookie options.");
  }

  const publicUser = user => ({
    id: user.id,
    full_name: user.full_name,
    username: user.username,
    email: user.email,
    phone: user.phone ?? null,
    role: user.role,
    created_at: user.created_at
  });

  app.get("/api/auth/google-config", (_req, res) => {
    res.set("Cache-Control", "no-store").json({ clientId: googleClientId });
  });

  app.post("/api/auth/register", asyncRoute(async (req, res) => {
    const schema = z.object({
      fullName: z.string().trim().min(2).max(120),
      username: z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9_.]+$/),
      email: z.string().trim().email().max(254),
      phone: z.string().trim().max(24).optional().or(z.literal("")),
      referralCode: z.string().trim().max(32).optional().default(""),
      password: z.string().min(10).max(72)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      const fields = parsed.error.flatten().fieldErrors;
      const messages = [];
      if (fields.fullName) messages.push("Full name: enter 2–120 characters.");
      if (fields.username) messages.push("Username: use 3–32 characters (letters, numbers, dot or underscore only).");
      if (fields.email) messages.push("Enter a valid email address (maximum 254 characters).");
      if (fields.phone) messages.push("Phone number must be 24 characters or fewer.");
      if (fields.referralCode) messages.push("Referral code must be 32 characters or fewer.");
      if (fields.password) messages.push("Password must be 10–72 characters.");
      return res.status(400).json({ error: messages.join(" ") || "Please check your registration details." });
    }

    const { fullName, username, email, phone, password, referralCode } = parsed.data;
    const passwordHash = await bcrypt.hash(password, 12);
    const raw = newToken();
    const client = await pool.connect();
    let transaction = false;
    try {
      await client.begin();
      transaction = true;
      const result = await auth.registerUser(client, {
        fullName,
        username,
        email: email.toLowerCase(),
        phone: phone || null,
        passwordHash,
        referralCode,
        referralCodeNew: "NX" + require("node:crypto").randomBytes(5).toString("hex").toUpperCase()
      }, hashToken(raw));
      await client.commit();
      transaction = false;
      return res.cookie("nexora_session", raw, cookieOptions).status(201).json({ user: publicUser(result.user) });
    } catch (error) {
      if (transaction) await client.rollback();
      if (error.code === "INVALID_REFERRAL_CODE") return res.status(400).json({ error: "This referral code is invalid or inactive." });
      if (error.code === "23505") return res.status(409).json({ error: "Username or email already exists." });
      throw error;
    } finally {
      client.release();
    }
  }));

  app.post("/api/auth/login", asyncRoute(async (req, res) => {
    const parsed = z.object({
      login: z.string().trim().min(3).max(254),
      password: z.string().min(1).max(72)
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter your username/email and password." });

    const raw = newToken();
    const client = await pool.connect();
    let transaction = false;
    try {
      await client.begin();
      transaction = true;
      const result = await auth.createPasswordSession(client, {
        login: parsed.data.login,
        password: parsed.data.password,
        bcrypt,
        tokenHash: hashToken(raw)
      });
      if (result.status === "invalid_credentials") {
        await client.rollback();
        transaction = false;
        return res.status(401).json({ error: "Invalid login credentials." });
      }
      if (result.status === "blocked") {
        await client.rollback();
        transaction = false;
        return res.status(403).json({ error: "This account is blocked. Contact support." });
      }
      await client.commit();
      transaction = false;
      return res.cookie("nexora_session", raw, cookieOptions).json({ ok: true });
    } catch (error) {
      if (transaction) await client.rollback();
      throw error;
    } finally {
      client.release();
    }
  }));

  app.post("/api/auth/google", asyncRoute(async (req, res) => {
    const parsed = z.object({ credential: z.string().min(100).max(10000) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Google sign-in credential is missing or invalid." });
    if (!googleClientId) return res.status(503).json({ error: "Google sign-in is not configured yet." });

    let identity;
    try {
      const verification = await fetchImpl(
        "https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(parsed.data.credential),
        { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10000) }
      );
      if (!verification.ok) return res.status(401).json({ error: "Google could not verify this sign-in. Please try again." });
      identity = await verification.json();
    } catch (_error) {
      return res.status(502).json({ error: "Google verification is temporarily unavailable. Please try again." });
    }

    const issuerOk = identity.iss === "https://accounts.google.com" || identity.iss === "accounts.google.com";
    const expiryOk = Number(identity.exp) > Math.floor(Date.now() / 1000);
    const emailOk = identity.email_verified === true || identity.email_verified === "true";
    if (identity.aud !== googleClientId || !issuerOk || !expiryOk || !emailOk || !identity.sub || !identity.email) {
      return res.status(401).json({ error: "Google account verification failed. Use a verified Google account." });
    }

    const email = String(identity.email).trim().toLowerCase();
    const fullName = String(identity.name || identity.given_name || email.split("@")[0]).trim().slice(0, 120) || "NEXORA User";
    const raw = newToken();
    const client = await pool.connect();
    let transaction = false;
    try {
      await client.begin();
      transaction = true;
      const result = await auth.googleSignIn(client, {
        email, fullName, bcrypt, tokenHash: hashToken(raw)
      });
      if (result.status === "blocked") {
        await client.rollback();
        transaction = false;
        return res.status(403).json({ error: "This account is blocked. Contact support." });
      }
      await client.commit();
      transaction = false;
      return res.cookie("nexora_session", raw, cookieOptions)
        .status(result.created ? 201 : 200)
        .json({
          ok: true,
          created: result.created,
          user: {
            id: result.user.id,
            full_name: result.user.full_name,
            username: result.user.username,
            email: result.user.email,
            role: result.user.role
          }
        });
    } catch (error) {
      if (transaction) await client.rollback();
      if (error.code === "23505") {
        return res.status(409).json({ error: "An account with this Google email or generated username already exists. Please retry Google sign-in." });
      }
      throw error;
    } finally {
      client.release();
    }
  }));

  const requireAuth = auth.createRequireAuth(pool, hashToken);

  app.get("/api/me", requireAuth, asyncRoute(async (req, res) => {
    const result = await pool.query(
      "SELECT u.id,u.full_name,u.username,u.email,u.phone,u.role,u.created_at,w.balance_minor,w.total_spent_minor,w.balance_usd_minor,w.total_spent_usd_minor,COALESCE(p.migration_state,'not_prepared') AS currency_migration_state,COALESCE(p.usd_to_bdt_rate,128) AS usd_to_bdt_rate,(SELECT COUNT(*) FROM orders o WHERE o.user_id=u.id AND o.status='completed') AS completed_orders FROM users u JOIN wallet_accounts w ON w.user_id=u.id LEFT JOIN platform_currency_settings p ON p.id=TRUE WHERE u.id=? LIMIT 1",
      [req.user.id]
    );
    if (!result.rows[0]) return res.set("Cache-Control", "no-store").status(404).json({ error: "User account not found." });
    return res.set("Cache-Control", "no-store").json({ user: result.rows[0] });
  }));

  app.patch("/api/me", requireAuth, asyncRoute(async (req, res) => {
    const parsed = z.object({
      fullName: z.string().trim().min(2).max(120),
      phone: z.string().trim().max(32).optional().default("")
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter a valid name and phone number." });
    const phone = parsed.data.phone || null;
    await pool.query(
      "UPDATE users SET full_name=?,phone=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=?",
      [parsed.data.fullName, phone, req.user.id]
    );
    const updated = await pool.query(
      "SELECT id,full_name,username,email,phone,role,created_at FROM users WHERE id=? LIMIT 1",
      [req.user.id]
    );
    return res.json({ user: updated.rows[0] });
  }));

  app.post("/api/auth/logout", asyncRoute(async (req, res) => {
    const raw = auth.extractSessionToken(req.headers);
    if (raw) {
      let token = raw;
      try { token = decodeURIComponent(raw); } catch (_error) {}
      await pool.query("DELETE FROM sessions WHERE token_hash=?", [hashToken(token)]);
    }
    return res.set("Cache-Control", "no-store")
      .clearCookie("nexora_session", { ...cookieOptions, maxAge: undefined })
      .json({ ok: true });
  }));

  return { requireAuth };
}

module.exports = { registerMysqlAuthRoutes };
