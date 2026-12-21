"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlDeveloperRoutes } = require("../server/mysql-developer-routes");

function setup(pool) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set("GET " + path, handlers); },
    post(path, ...handlers) { routes.set("POST " + path, handlers); },
    delete(path, ...handlers) { routes.set("DELETE " + path, handlers); }
  };
  const pass = (_req, _res, next) => next();
  registerMysqlDeveloperRoutes(app, { pool, requireAuth: pass, hashToken: value => "hash:" + value });
  return routes;
}

function response() {
  return {
    statusCode: 200, body: null, headers: {},
    status(code) { this.statusCode = code; return this; },
    set(name, value) { this.headers[name] = value; return this; },
    json(body) { this.body = body; return this; }
  };
}

test("developer API key routes register all existing endpoints", () => {
  const routes = setup({ async query() { return { rows: [], rowCount: 0 }; }, async connect() {} });
  for (const key of [
    "GET /api/developer/api-key",
    "POST /api/developer/api-key",
    "DELETE /api/developer/api-key"
  ]) assert.ok(routes.has(key), "missing " + key);
});

test("API key status never returns the secret and disables caching", async () => {
  const pool = { async query(sql, params) {
    assert.match(sql, /FROM user_api_keys/);
    assert.deepEqual(params, ["user-1"]);
    return { rows: [{ key_prefix: "nx_live_123456", created_at: "2026-01-01", last_used_at: null }], rowCount: 1 };
  }, async connect() { throw new Error("unused"); }};
  const handler = setup(pool).get("GET /api/developer/api-key").at(-1);
  const res = response();
  await handler({ user: { id: "user-1" } }, res, error => { throw error; });
  assert.equal(res.body.active, true);
  assert.equal(res.body.key_prefix, "nx_live_123456");
  assert.equal("key" in res.body, false);
  assert.equal(res.headers["Cache-Control"], "no-store");
});

test("API key rotation revokes old keys and writes the new hash and audit in one transaction", async () => {
  const calls = [];
  const client = {
    async begin() { calls.push("BEGIN"); },
    async query(sql, params) { calls.push({ sql, params }); return { rows: [], rowCount: 1 }; },
    async commit() { calls.push("COMMIT"); },
    async rollback() { calls.push("ROLLBACK"); },
    release() { calls.push("RELEASE"); }
  };
  const pool = { async query() { return { rows: [], rowCount: 0 }; }, async connect() { return client; } };
  const handler = setup(pool).get("POST /api/developer/api-key").at(-1);
  const res = response();
  await handler({ user: { id: "user-1" } }, res, error => { throw error; });
  assert.match(res.body.key, /^nx_live_/);
  assert.equal(res.body.warning, "Copy this key now. It will not be shown again.");
  assert.ok(calls.some(x => typeof x === "object" && x.sql.startsWith("UPDATE user_api_keys")));
  const insert = calls.find(x => typeof x === "object" && x.sql.startsWith("INSERT INTO user_api_keys"));
  assert.ok(insert);
  assert.equal(insert.params[1], "user-1");
  assert.equal(insert.params[2], "hash:" + res.body.key);
  assert.ok(calls.some(x => typeof x === "object" && x.sql.startsWith("INSERT INTO audit_logs")));
  assert.ok(calls.includes("COMMIT"));
  assert.equal(calls.includes("ROLLBACK"), false);
});

test("API key revoke is transactional and does not return key material", async () => {
  const calls = [];
  const client = {
    async begin() { calls.push("BEGIN"); },
    async query(sql) { calls.push(sql); return { rows: [], rowCount: 1 }; },
    async commit() { calls.push("COMMIT"); },
    async rollback() { calls.push("ROLLBACK"); },
    release() { calls.push("RELEASE"); }
  };
  const handler = setup({ async query() { return { rows: [], rowCount: 0 }; }, async connect() { return client; } }).get("DELETE /api/developer/api-key").at(-1);
  const res = response();
  await handler({ user: { id: "user-1" } }, res, error => { throw error; });
  assert.deepEqual(res.body, { ok: true });
  assert.ok(calls.some(x => typeof x === "string" && x.startsWith("UPDATE user_api_keys")));
  assert.ok(calls.some(x => typeof x === "string" && x.startsWith("INSERT INTO audit_logs")));
  assert.ok(calls.includes("COMMIT"));
});
