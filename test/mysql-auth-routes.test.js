"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { z } = require("zod");
const { registerMysqlAuthRoutes } = require("../server/mysql-auth-routes");

function setup(overrides = {}) {
  const routes = new Map();
  const calls = [];
  const app = {
    get(path, ...handlers) { routes.set("GET " + path, handlers); },
    post(path, ...handlers) { routes.set("POST " + path, handlers); },
    patch(path, ...handlers) { routes.set("PATCH " + path, handlers); }
  };
  const client = {
    async begin() { calls.push("begin"); },
    async commit() { calls.push("commit"); },
    async rollback() { calls.push("rollback"); },
    release() { calls.push("release"); }
  };
  const pool = {
    async connect() { calls.push("connect"); return client; },
    async query(sql, params) { calls.push({ sql, params }); return { rows: [], rowCount: 1 }; }
  };
  const auth = {
    async registerUser(_client, input, tokenHash) {
      calls.push({ registerInput: input, tokenHash });
      return { user: { id: "u1", full_name: input.fullName, username: input.username, email: input.email, phone: input.phone, role: "user", created_at: "2026-12-21" } };
    },
    async createPasswordSession(_client, input) {
      calls.push({ loginInput: input });
      return { status: "authenticated" };
    },
    async googleSignIn() { return { status: "authenticated", created: false, user: { id: "u1", full_name: "Google", username: "google_1", email: "g@example.com", role: "user" } }; },
    extractSessionToken: () => "cookie-token",
    createRequireAuth: () => function requireAuth() {}
  };
  const deps = {
    pool, z, bcrypt: { async hash() { return "password-hash"; }, async compare() { return true; } },
    newToken: () => "raw-token", hashToken: token => "hashed:" + token,
    cookieOptions: { httpOnly: true }, auth, googleClientId: "google-client",
    asyncRoute: handler => handler,
    fetchImpl: async () => ({ ok: true, async json() { return { aud: "google-client", iss: "https://accounts.google.com", exp: String(Math.floor(Date.now()/1000)+3600), email_verified: "true", sub: "sub1", email: "g@example.com", name: "Google User" }; } }),
    ...overrides
  };
  const result = registerMysqlAuthRoutes(app, deps);
  return { app, routes, calls, result };
}

function response() {
  return {
    statusCode: 200, body: null, cookieValue: null, clearedCookie: null, headers: {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    cookie(name, value) { this.cookieValue = { name, value }; return this; },
    clearCookie(name) { this.clearedCookie = name; return this; },
    set(name, value) { this.headers[name] = value; return this; }
  };
}

test("registers the complete MySQL authentication endpoint set", () => {
  const { routes, result } = setup();
  for (const key of [
    "GET /api/auth/google-config",
    "POST /api/auth/register",
    "POST /api/auth/login",
    "POST /api/auth/google",
    "POST /api/auth/logout"
  ]) assert.equal(typeof routes.get(key)?.at(-1), "function", key);
  assert.equal(typeof result.requireAuth, "function");
});

test("registration validates input and creates a cookie session on success", async () => {
  const { routes, calls } = setup();
  const handler = routes.get("POST /api/auth/register").at(-1);
  const bad = response();
  await handler({ body: {} }, bad, error => { throw error; });
  assert.equal(bad.statusCode, 400);
  assert.equal(calls.length, 0);

  const good = response();
  await handler({ body: {
    fullName: "New Member", username: "new_member", email: "NEW@example.com",
    phone: "", referralCode: "", password: "long-password-123"
  } }, good, error => { throw error; });
  assert.equal(good.statusCode, 201);
  assert.deepEqual(good.body.user, {
    id: "u1", full_name: "New Member", username: "new_member",
    email: "new@example.com", phone: null, role: "user", created_at: "2026-12-21"
  });
  assert.deepEqual(good.cookieValue, { name: "nexora_session", value: "raw-token" });
  assert.ok(calls.includes("begin"));
  assert.ok(calls.includes("commit"));
  assert.ok(calls.includes("release"));
});

test("login and logout preserve the cookie/session API contract", async () => {
  const { routes, calls } = setup();
  const loginRes = response();
  await routes.get("POST /api/auth/login").at(-1)({
    body: { login: "member", password: "correct-password" }
  }, loginRes, error => { throw error; });
  assert.deepEqual(loginRes.body, { ok: true });
  assert.deepEqual(loginRes.cookieValue, { name: "nexora_session", value: "raw-token" });
  assert.ok(calls.some(call => call && call.loginInput?.login === "member"));

  const logoutRes = response();
  await routes.get("POST /api/auth/logout").at(-1)({ headers: { cookie: "nexora_session=old" } }, logoutRes, error => { throw error; });
  assert.deepEqual(logoutRes.body, { ok: true });
  assert.equal(logoutRes.clearedCookie, "nexora_session");
  assert.equal(logoutRes.headers["Cache-Control"], "no-store");
});

test("Google sign-in verifies identity before creating a MySQL session", async () => {
  const { routes, calls } = setup();
  const res = response();
  await routes.get("POST /api/auth/google").at(-1)({
    body: { credential: "g".repeat(120) }
  }, res, error => { throw error; });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.created, false);
  assert.deepEqual(res.cookieValue, { name: "nexora_session", value: "raw-token" });
  assert.ok(calls.includes("connect"));
  assert.ok(calls.includes("commit"));
});

test("registers protected profile endpoints and rejects invalid profile updates", async () => {
  const { routes, calls } = setup();
  const getHandlers = routes.get("GET /api/me");
  const patchHandlers = routes.get("PATCH /api/me");
  assert.equal(getHandlers.length, 2);
  assert.equal(patchHandlers.length, 2);
  assert.equal(typeof getHandlers[0], "function");
  const res = response();
  await patchHandlers.at(-1)({ user: { id: "u1" }, body: { fullName: "x" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test("current-user and profile routes use MySQL placeholders", async () => {
  const { routes, calls } = setup();
  const getRes = response();
  await routes.get("GET /api/me").at(-1)({ user: { id: "u1" } }, getRes, error => { throw error; });
  assert.deepEqual(calls[0].params, ["u1"]);
  assert.match(calls[0].sql, /WHERE u\.id=\?/);
  assert.doesNotMatch(calls[0].sql, /\$1/);

  const patchRes = response();
  await routes.get("PATCH /api/me").at(-1)({
    user: { id: "u1" }, body: { fullName: "Updated Member", phone: "01700000000" }
  }, patchRes, error => { throw error; });
  assert.deepEqual(calls[1].params, ["Updated Member", "01700000000", "u1"]);
  assert.match(calls[1].sql, /^UPDATE users SET full_name=\?,phone=\?/);
  assert.deepEqual(calls[2].params, ["u1"]);
  assert.match(calls[2].sql, /WHERE id=\? LIMIT 1/);
});
