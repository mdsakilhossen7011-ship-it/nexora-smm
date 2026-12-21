"use strict";

// MySQL-specific auth/session queries. These helpers are intentionally isolated
// until the route-by-route conversion is complete; server/index.js remains on pg.
const crypto = require("node:crypto");

async function findGoogleUserForUpdate(client, email) {
  const result = await client.query(
    "SELECT id,full_name,username,email,phone,role,status,created_at FROM users WHERE LOWER(email)=LOWER(?) LIMIT 1 FOR UPDATE",
    [email]
  );
  return result.rows[0] || null;
}

async function usernameExists(client, username) {
  const result = await client.query(
    "SELECT 1 AS found FROM users WHERE LOWER(username)=LOWER(?) LIMIT 1",
    [username]
  );
  return result.rowCount > 0;
}

async function insertUserReturning(client, user) {
  const id = crypto.randomUUID();
  await client.query(
    "INSERT INTO users(id,full_name,username,email,phone,password_hash,referral_code,referred_by) VALUES(?,?,?,?,?,?,?,?)",
    [id, user.fullName, user.username, user.email, user.phone ?? null, user.passwordHash, user.referralCode, user.referredBy ?? null]
  );
  const result = await client.query(
    "SELECT id,full_name,username,email,phone,role,status,created_at FROM users WHERE id=? LIMIT 1",
    [id]
  );
  if (result.rowCount !== 1) throw new Error("Inserted MySQL user could not be read back.");
  return result.rows[0];
}

async function createSession(client, userId, tokenHash, now = new Date()) {
  const id = crypto.randomUUID();
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  await client.query(
    "INSERT INTO sessions(id,user_id,token_hash,expires_at) VALUES(?,?,?,?)",
    [id, userId, tokenHash, expiresAt]
  );
  return { id, user_id: userId, token_hash: tokenHash, expires_at: expiresAt };
}

async function findActiveReferrer(client, referralCode) {
  const result = await client.query(
    "SELECT id FROM users WHERE UPPER(referral_code)=UPPER(?) AND status='active' LIMIT 1",
    [referralCode]
  );
  return result.rows[0] || null;
}

async function initializeUserFinancialAccounts(client, userId) {
  const currency = await client.query(
    "SELECT migration_state FROM platform_currency_settings WHERE id=TRUE LIMIT 1 FOR SHARE"
  );
  const dualWrite = currency.rows[0]?.migration_state === "dual_write";
  const usdBalance = dualWrite ? 0 : null;
  await client.query(
    "INSERT IGNORE INTO wallet_accounts(user_id,balance_usd_minor) VALUES(?,?)",
    [userId, usdBalance]
  );
  await client.query(
    "INSERT IGNORE INTO commission_accounts(user_id,balance_usd_minor) VALUES(?,?)",
    [userId, usdBalance]
  );
}

async function findLoginUser(client, login) {
  const result = await client.query(
    "SELECT id,password_hash,status FROM users WHERE LOWER(email)=LOWER(?) OR LOWER(username)=LOWER(?) LIMIT 1",
    [login, login]
  );
  return result.rows[0] || null;
}

// Caller must wrap registration in a transaction so user, financial accounts,
// and session are committed or rolled back together.
async function registerUser(client, userInput, tokenHash, now = new Date()) {
  const referrer = userInput.referralCode
    ? await findActiveReferrer(client, userInput.referralCode)
    : null;
  if (userInput.referralCode && !referrer) {
    const error = new Error("This referral code is invalid or inactive.");
    error.code = "INVALID_REFERRAL_CODE";
    throw error;
  }
  const { referralCode, referralCodeNew, ...profile } = userInput;
  const user = await insertUserReturning(client, {
    ...profile,
    referralCode: referralCodeNew,
    referredBy: referrer?.id || null
  });
  await initializeUserFinancialAccounts(client, user.id);
  const session = await createSession(client, user.id, tokenHash, now);
  return { user, session };
}

async function createPasswordSession(client, { login, password, bcrypt, tokenHash, now = new Date() }) {
  if (!bcrypt || typeof bcrypt.compare !== "function") {
    throw new TypeError("Password authentication requires bcrypt.compare.");
  }
  const user = await findLoginUser(client, login);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return { status: "invalid_credentials" };
  }
  if (user.status !== "active") return { status: "blocked", user };
  const session = await createSession(client, user.id, tokenHash, now);
  return { status: "authenticated", user, session };
}

function extractSessionToken(headers = {}) {
  const bearer = headers.authorization?.startsWith("Bearer ")
    ? headers.authorization.slice(7)
    : headers["x-session-token"];
  if (bearer) return bearer;
  return headers.cookie?.split(";")
    .map(value => value.trim())
    .find(value => value.startsWith("nexora_session="))
    ?.slice("nexora_session=".length) || null;
}

function createRequireAuth(pool, hashToken) {
  if (!pool || typeof pool.query !== "function" || typeof hashToken !== "function") {
    throw new TypeError("MySQL auth middleware requires a query pool and token hash function.");
  }
  return async function requireAuth(req, res, next) {
    try {
      const raw = extractSessionToken(req.headers);
      if (!raw) return res.status(401).json({ error: "Authentication required." });
      const user = await findAuthenticatedUser(pool, hashToken(decodeURIComponent(raw)));
      if (!user) return res.status(401).json({ error: "Session expired or account unavailable." });
      req.user = user;
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

async function findAuthenticatedUser(client, tokenHash) {
  const result = await client.query(
    "SELECT u.id,u.full_name,u.username,u.email,u.phone,u.role,u.status,u.created_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>CURRENT_TIMESTAMP(3) LIMIT 1",
    [tokenHash]
  );
  const user = result.rows[0] || null;
  return user && user.status === "active" ? user : null;
}

async function deleteSession(client, tokenHash) {
  const result = await client.query("DELETE FROM sessions WHERE token_hash=?", [tokenHash]);
  return result.rowCount;
}

module.exports = {
  findGoogleUserForUpdate,
  usernameExists,
  insertUserReturning,
  createSession,
  findActiveReferrer,
  initializeUserFinancialAccounts,
  findLoginUser,
  findAuthenticatedUser,
  deleteSession
};
