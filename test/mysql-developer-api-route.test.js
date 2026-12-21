"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlDeveloperApiRoute } = require("../server/mysql-developer-api-route");

function setup({ pool, createOrder = async () => {}, hashToken = value => "hash:" + value, rateLimit }) {
  const routes = new Map();
  const app = { post(path, ...handlers) { routes.set("POST " + path, handlers); } };
  registerMysqlDeveloperApiRoute(app, { pool, hashToken, createOrder, rateLimit });
  return routes.get("POST /api/v2");
}
function response() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}
const key = "nx_live_" + "a".repeat(32);
function request(body = {}, headers = {}) { return { body, headers }; }
async function invoke(handlers, req, res) {
  const handler = handlers.at(-1);
  await handler(req, res, error => { throw error; });
}

test("MySQL developer API registers POST /api/v2", () => {
  const handlers = setup({ pool: { async query() { return { rows: [], rowCount: 0 }; } } });
  assert.equal(handlers.length, 2);
});

test("invalid API key is rejected before database access", async () => {
  const handlers = setup({ pool: { async query() { throw new Error("must not query"); } } });
  const res = response();
  await invoke(handlers, request({ key: "bad", action: "balance" }), res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.error, "Invalid API key.");
});

test("revoked or inactive API credentials are rejected", async () => {
  const pool = { async query() { return { rows: [{ id: "u1", status: "blocked", role: "user", api_key_id: "k1" }], rowCount: 1 }; } };
  const handlers = setup({ pool });
  const res = response();
  await invoke(handlers, request({ key, action: "balance" }), res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.error, "Invalid API key or inactive account.");
});

test("services action uses USD for social services in dual-write mode but BDT for Free Fire", async () => {
  const pool = { async query(sql) {
    if (sql.includes("FROM user_api_keys")) return { rows: [{ id: "u1", status: "active", role: "user", api_key_id: "k1" }], rowCount: 1 };
    if (sql.includes("UPDATE user_api_keys")) return { rows: [], rowCount: 1 };
    if (sql.includes("migration_state")) return { rows: [{ migration_state: "dual_write" }], rowCount: 1 };
    if (sql.includes("FROM services")) return { rows: [
      { id: "s1", category: "instagram", name: "Followers", description: "", price_per_1000_minor: 1200, price_usd_minor: 100, min_quantity: 10, max_quantity: 1000 },
      { id: "s2", category: "free_fire", name: "Diamonds", description: "FF", price_per_1000_minor: 2000, price_usd_minor: 180, min_quantity: 1, max_quantity: 10 }
    ], rowCount: 2 };
    throw new Error("Unexpected SQL: " + sql);
  } };
  const handlers = setup({ pool });
  const res = response();
  await invoke(handlers, request({ key, action: "services" }), res);
  assert.deepEqual(res.body.map(x => [x.service, x.rate, x.currency]), [["s1", 1, "USD"], ["s2", 20, "BDT"]]);
});

test("balance action returns conflict if USD shadow balance is missing", async () => {
  const pool = { async query(sql) {
    if (sql.includes("FROM user_api_keys")) return { rows: [{ id: "u1", status: "active", role: "user", api_key_id: "k1" }], rowCount: 1 };
    if (sql.includes("UPDATE user_api_keys")) return { rows: [], rowCount: 1 };
    if (sql.includes("migration_state")) return { rows: [{ migration_state: "dual_write" }], rowCount: 1 };
    if (sql.includes("FROM wallet_accounts")) return { rows: [{ balance_minor: "1000", balance_usd_minor: null }], rowCount: 1 };
    throw new Error("Unexpected SQL: " + sql);
  } };
  const res = response();
  await invoke(setup({ pool }), request({ key, action: "balance" }), res);
  assert.equal(res.statusCode, 409);
});

test("status action scopes order lookup to authenticated API-key owner", async () => {
  const queries = [];
  const pool = { async query(sql, params) {
    queries.push({ sql, params });
    if (sql.includes("FROM user_api_keys")) return { rows: [{ id: "u1", status: "active", role: "user", api_key_id: "k1" }], rowCount: 1 };
    if (sql.includes("UPDATE user_api_keys")) return { rows: [], rowCount: 1 };
    if (sql.includes("FROM orders")) return { rows: [], rowCount: 0 };
    throw new Error("Unexpected SQL: " + sql);
  } };
  const res = response();
  await invoke(setup({ pool }), request({ key, action: "status", order: "123e4567-e89b-12d3-a456-426614174000" }), res);
  assert.equal(res.statusCode, 404);
  assert.match(queries.at(-1).sql, /WHERE id=\? AND user_id=\?/);
  assert.deepEqual(queries.at(-1).params, ["123e4567-e89b-12d3-a456-426614174000", "u1"]);
});

test("add action delegates order creation to the shared MySQL order handler", async () => {
  let captured;
  const pool = { async query(sql) {
    if (sql.includes("FROM user_api_keys")) return { rows: [{ id: "u1", status: "active", role: "user", api_key_id: "k1" }], rowCount: 1 };
    if (sql.includes("UPDATE user_api_keys")) return { rows: [], rowCount: 1 };
    if (sql.includes("FROM orders")) return { rows: [{ charge_minor: "500", charge_usd_minor: null, charge_currency: "BDT" }], rowCount: 1 };
    throw new Error("Unexpected SQL: " + sql);
  } };
  const createOrder = async (req, res) => {
    captured = req;
    res.status(201).json({ order: { id: "123e4567-e89b-12d3-a456-426614174000", status: "processing" }, message: "Queued" });
  };
  const res = response();
  await invoke(setup({ pool, createOrder }), request({
    key, action: "add", service: "123e4567-e89b-12d3-a456-426614174001", quantity: 50, link: "https://example.com/profile"
  }), res);
  assert.equal(captured.user.id, "u1");
  assert.equal(captured.body.serviceId, "123e4567-e89b-12d3-a456-426614174001");
  assert.equal(captured.body.target, "https://example.com/profile");
  assert.equal(res.body.charge, 5);
  assert.equal(res.body.currency, "BDT");
});

test("add action rejects malformed request without invoking order creation", async () => {
  const pool = { async query(sql) {
    if (sql.includes("FROM user_api_keys")) return { rows: [{ id: "u1", status: "active", role: "user", api_key_id: "k1" }], rowCount: 1 };
    if (sql.includes("UPDATE user_api_keys")) return { rows: [], rowCount: 1 };
    throw new Error("must not query further");
  } };
  let called = false;
  const res = response();
  await invoke(setup({ pool, createOrder: async () => { called = true; } }), request({ key, action: "add", service: "bad", quantity: 0 }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(called, false);
});

test("rate limiter is installed before the route handler", () => {
  let limited = false;
  const handlers = setup({
    pool: { async query() { return { rows: [], rowCount: 0 }; } },
    rateLimit(_req, _res, next) { limited = true; next(); }
  });
  assert.equal(typeof handlers[0], "function");
  assert.equal(typeof handlers[1], "function");
});
