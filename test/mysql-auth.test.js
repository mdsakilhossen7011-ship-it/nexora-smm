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
