"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const auth = require("../server/mysql-auth");

function fakeClient(responses = []) {
  const calls = [];
  return {
    calls,
    async query(sql, params = []) {
      calls.push({ sql, params });
      const next = responses.shift();
      return next || { rows: [], rowCount: 0 };
    }
  };
}

test("Google user lookup uses MySQL placeholders and keeps row lock", async () => {
  const user = { id: "u1", email: "a@example.com" };
  const client = fakeClient([{ rows: [user], rowCount: 1 }]);
  assert.equal(await auth.findGoogleUserForUpdate(client, "a@example.com"), user);
  assert.match(client.calls[0].sql, /LOWER\(email\)=LOWER\(\?\).*FOR UPDATE/);
  assert.deepEqual(client.calls[0].params, ["a@example.com"]);
});

test("username collision lookup is case insensitive", async () => {
  const client = fakeClient([{ rows: [{ found: 1 }], rowCount: 1 }]);
  assert.equal(await auth.usernameExists(client, "SomeUser"), true);
  assert.match(client.calls[0].sql, /LOWER\(username\)=LOWER\(\?\)/);
});

test("user insert uses an application UUID then reads the inserted row", async () => {
  const user = { fullName: "Example User", username: "example_1", email: "a@example.com", passwordHash: "hash", referralCode: "NX12345" };
  const row = { id: "generated", full_name: "Example User" };
  const client = fakeClient([{ rows: [], rowCount: 1 }, { rows: [row], rowCount: 1 }]);
  assert.equal(await auth.insertUserReturning(client, user), row);
  assert.match(client.calls[0].sql, /^INSERT INTO users\(id,/);
  assert.match(client.calls[0].sql, /VALUES\(\?,\?,\?,\?,\?,\?,\?,\?\)/);
  assert.equal(client.calls[0].params[1], user.fullName);
  assert.match(client.calls[1].sql, /SELECT .* FROM users WHERE id=\?/);
  assert.equal(client.calls[1].params[0], client.calls[0].params[0]);
});

test("session creation stores explicit UUID and seven-day expiry", async () => {
  const client = fakeClient([{ rows: [], rowCount: 1 }]);
  const now = new Date("2026-12-20T12:00:00.000Z");
  const result = await auth.createSession(client, "user-1", "token-hash", now);
  assert.equal(result.expires_at.toISOString(), "2026-12-27T12:00:00.000Z");
  assert.match(client.calls[0].sql, /^INSERT INTO sessions\(id,user_id,token_hash,expires_at\)/);
  assert.equal(client.calls[0].params[1], "user-1");
});

test("login lookup and logout deletion use MySQL placeholders", async () => {
  const user = { id: "u1", status: "active" };
  const client = fakeClient([{ rows: [user], rowCount: 1 }, { rows: [], rowCount: 1 }]);
  assert.equal(await auth.findLoginUser(client, "member"), user);
  assert.deepEqual(client.calls[0].params, ["member", "member"]);
  assert.equal(await auth.deleteSession(client, "hash"), 1);
  assert.match(client.calls[1].sql, /^DELETE FROM sessions WHERE token_hash=\?/);
});

test("referral lookup is active-only and case insensitive", async () => {
  const referrer = { id: "referrer-id" };
  const client = fakeClient([{ rows: [referrer], rowCount: 1 }]);
  assert.equal(await auth.findActiveReferrer(client, "nxABC"), referrer);
  assert.match(client.calls[0].sql, /UPPER\(referral_code\)=UPPER\(\?\).*status='active'/);
  assert.deepEqual(client.calls[0].params, ["nxABC"]);
});

test("financial account initialization preserves existing accounts with INSERT IGNORE", async () => {
  const client = fakeClient([
    { rows: [{ migration_state: "dual_write" }], rowCount: 1 },
    { rows: [], rowCount: 0 },
    { rows: [], rowCount: 0 }
  ]);
  await auth.initializeUserFinancialAccounts(client, "user-id");
  assert.match(client.calls[0].sql, /FOR SHARE/);
  assert.match(client.calls[1].sql, /^INSERT IGNORE INTO wallet_accounts/);
  assert.match(client.calls[2].sql, /^INSERT IGNORE INTO commission_accounts/);
  assert.deepEqual(client.calls[1].params, ["user-id", 0]);
  assert.deepEqual(client.calls[2].params, ["user-id", 0]);
});

test("financial account initialization uses NULL USD balances before dual-write", async () => {
  const client = fakeClient([
    { rows: [{ migration_state: "prepared" }], rowCount: 1 },
    { rows: [], rowCount: 1 },
    { rows: [], rowCount: 1 }
  ]);
  await auth.initializeUserFinancialAccounts(client, "user-id");
  assert.deepEqual(client.calls[1].params, ["user-id", null]);
  assert.deepEqual(client.calls[2].params, ["user-id", null]);
});

test("authenticated session lookup requires an unexpired session and active user", async () => {
  const user = { id: "u1", status: "active", email: "a@example.com" };
  const client = fakeClient([{ rows: [user], rowCount: 1 }]);
  assert.equal(await auth.findAuthenticatedUser(client, "token-hash"), user);
  assert.match(client.calls[0].sql, /JOIN users u ON u.id=s.user_id/);
  assert.match(client.calls[0].sql, /s.token_hash=\?/);
  assert.match(client.calls[0].sql, /s.expires_at>CURRENT_TIMESTAMP\(3\)/);
  assert.deepEqual(client.calls[0].params, ["token-hash"]);
});

test("authenticated session lookup rejects blocked users", async () => {
  const client = fakeClient([{ rows: [{ id: "u2", status: "blocked" }], rowCount: 1 }]);
  assert.equal(await auth.findAuthenticatedUser(client, "blocked-token"), null);
});

test("authenticated session lookup returns null for missing or expired sessions", async () => {
  const client = fakeClient([{ rows: [], rowCount: 0 }]);
  assert.equal(await auth.findAuthenticatedUser(client, "expired-token"), null);
});

test("session token extraction supports bearer, custom header, and cookie", () => {
  assert.equal(auth.extractSessionToken({ authorization: "Bearer bearer-token", cookie: "nexora_session=cookie-token" }), "bearer-token");
  assert.equal(auth.extractSessionToken({ "x-session-token": "header-token", cookie: "nexora_session=cookie-token" }), "header-token");
  assert.equal(auth.extractSessionToken({ cookie: "other=value; nexora_session=cookie-token" }), "cookie-token");
  assert.equal(auth.extractSessionToken({ cookie: "other=value" }), null);
});

test("MySQL requireAuth attaches active user from session and continues", async () => {
  const user = { id: "u1", status: "active" };
  const pool = fakeClient([{ rows: [user], rowCount: 1 }]);
  const middleware = auth.createRequireAuth(pool, token => "hashed:" + token);
  const req = { headers: { authorization: "Bearer raw-token" } };
  let nextCalled = false;
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await middleware(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(req.user, user);
  assert.deepEqual(pool.calls[0].params, ["hashed:raw-token"]);
});

test("MySQL requireAuth rejects absent or invalid sessions", async () => {
  const pool = fakeClient([{ rows: [], rowCount: 0 }]);
  const middleware = auth.createRequireAuth(pool, token => token);
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await middleware({ headers: {} }, res, () => assert.fail("next must not run"));
  assert.equal(res.code, 401);
  await middleware({ headers: { "x-session-token": "bad-token" } }, res, () => assert.fail("next must not run"));
  assert.equal(res.code, 401);
});

test("registration resolves referral, creates user accounts, and creates a session", async () => {
  const user = { id: "new-user", full_name: "New Member", status: "active" };
  const client = fakeClient([
    { rows: [{ id: "referrer-id" }], rowCount: 1 },
    { rows: [], rowCount: 1 },
    { rows: [user], rowCount: 1 },
    { rows: [{ migration_state: "prepared" }], rowCount: 1 },
    { rows: [], rowCount: 1 },
    { rows: [], rowCount: 1 },
    { rows: [], rowCount: 1 }
  ]);
  const result = await auth.registerUser(client, {
    fullName: "New Member", username: "new_member", email: "new@example.com",
    passwordHash: "bcrypt-hash", referralCode: "NXREF", referralCodeNew: "NXNEW"
  }, "session-hash", new Date("2026-12-21T00:00:00.000Z"));
  assert.equal(result.user, user);
  assert.equal(client.calls[0].params[0], "NXREF");
  assert.equal(client.calls[1].params[7], "referrer-id");
  assert.equal(client.calls[1].params[6], "NXNEW");
  assert.match(client.calls[3].sql, /platform_currency_settings/);
  assert.match(client.calls[4].sql, /wallet_accounts/);
  assert.match(client.calls[5].sql, /commission_accounts/);
  assert.match(client.calls[6].sql, /INSERT INTO sessions/);
});

test("registration rejects an invalid referral code before inserting a user", async () => {
  const client = fakeClient([{ rows: [], rowCount: 0 }]);
  await assert.rejects(
    auth.registerUser(client, { referralCode: "NOTVALID" }, "session-hash"),
    error => error.code === "INVALID_REFERRAL_CODE"
  );
  assert.equal(client.calls.length, 1);
});

test("password login distinguishes invalid credentials and blocked accounts", async () => {
  const badClient = fakeClient([{ rows: [], rowCount: 0 }]);
  const bcrypt = { async compare() { return false; } };
  assert.deepEqual(await auth.createPasswordSession(badClient, {
    login: "member", password: "wrong", bcrypt, tokenHash: "hash"
  }), { status: "invalid_credentials" });

  const blockedClient = fakeClient([{ rows: [{ id: "u1", password_hash: "hash", status: "blocked" }], rowCount: 1 }]);
  const blocked = await auth.createPasswordSession(blockedClient, {
    login: "member", password: "pass", bcrypt: { async compare() { return true; } }, tokenHash: "hash"
  });
  assert.equal(blocked.status, "blocked");
  assert.equal(blockedClient.calls.length, 1);
});

test("password login creates a seven-day session only for a valid active account", async () => {
  const client = fakeClient([
    { rows: [{ id: "u1", password_hash: "hash", status: "active" }], rowCount: 1 },
    { rows: [], rowCount: 1 }
  ]);
  const result = await auth.createPasswordSession(client, {
    login: "member", password: "pass",
    bcrypt: { async compare(password, hash) { return password === "pass" && hash === "hash"; } },
    tokenHash: "session-hash", now: new Date("2026-12-21T00:00:00.000Z")
  });
  assert.equal(result.status, "authenticated");
  assert.equal(result.session.expires_at.toISOString(), "2026-12-28T00:00:00.000Z");
  assert.match(client.calls[1].sql, /INSERT INTO sessions/);
});

test("Google sign-in creates a user, financial accounts, and session transactionally", async () => {
  const createdUser = { id: "google-user", email: "google@example.com", status: "active" };
  const client = fakeClient([
    { rows: [], rowCount: 0 },
    { rows: [], rowCount: 0 },
    { rows: [], rowCount: 1 },
    { rows: [createdUser], rowCount: 1 },
    { rows: [{ migration_state: "prepared" }], rowCount: 1 },
    { rows: [], rowCount: 1 },
    { rows: [], rowCount: 1 },
    { rows: [], rowCount: 1 }
  ]);
  const result = await auth.googleSignIn(client, {
    email: "google@example.com", fullName: "Google User",
    bcrypt: { async hash() { return "random-password-hash"; } },
    tokenHash: "google-session-hash",
    now: new Date("2026-12-21T00:00:00.000Z")
  });
  assert.equal(result.status, "authenticated");
  assert.equal(result.created, true);
  assert.equal(result.user, createdUser);
  assert.match(client.calls[0].sql, /FOR UPDATE/);
  assert.match(client.calls[1].sql, /LOWER\(username\)=LOWER\(\?\)/);
  assert.match(client.calls[2].sql, /^INSERT INTO users/);
  assert.match(client.calls[7].sql, /INSERT INTO sessions/);
});

test("Google sign-in reuses active accounts and rejects blocked accounts", async () => {
  const existing = { id: "existing-user", email: "google@example.com", status: "active" };
  const activeClient = fakeClient([
    { rows: [existing], rowCount: 1 },
    { rows: [], rowCount: 1 }
  ]);
  const active = await auth.googleSignIn(activeClient, {
    email: existing.email, fullName: "Ignored Name",
    bcrypt: { async hash() { assert.fail("existing user must not be rehashed"); } },
    tokenHash: "existing-session"
  });
  assert.equal(active.created, false);
  assert.equal(active.user, existing);
  assert.equal(activeClient.calls.length, 2);

  const blockedClient = fakeClient([{ rows: [{ ...existing, status: "blocked" }], rowCount: 1 }]);
  const blocked = await auth.googleSignIn(blockedClient, {
    email: existing.email, fullName: "Blocked User",
    bcrypt: { async hash() { assert.fail("blocked account must not be rehashed"); } },
    tokenHash: "blocked-session"
  });
  assert.equal(blocked.status, "blocked");
  assert.equal(blockedClient.calls.length, 1);
});


test("admin middleware returns 403 for authenticated non-admin users", async () => {
  const requireAdmin = auth.createRequireAdmin((_req, _res, next) => {
    _req.user = { id: "u1", role: "user" };
    next();
  });
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  let nextCalled = false;
  await requireAdmin({}, response, () => { nextCalled = true; });
  assert.equal(response.statusCode, 403);
  assert.deepEqual(response.body, { error: "Administrator access required." });
  assert.equal(nextCalled, false);
});

test("admin middleware passes an authenticated administrator", async () => {
  const requireAdmin = auth.createRequireAdmin((_req, _res, next) => {
    _req.user = { id: "admin-1", role: "admin" };
    next();
  });
  let nextCalled = false;
  await requireAdmin({}, {}, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});

test("admin middleware propagates authentication errors", async () => {
  const failure = new Error("session lookup failed");
  const requireAdmin = auth.createRequireAdmin((_req, _res, next) => next(failure));
  let received;
  await requireAdmin({}, {}, error => { received = error; });
  assert.equal(received, failure);
});
