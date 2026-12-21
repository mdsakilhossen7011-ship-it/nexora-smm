"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlHealthRoute } = require("../server/mysql-health-route");

function response() {
  return {
    headers: {},
    body: null,
    set(name, value) { this.headers[name] = value; return this; },
    json(body) { this.body = body; return this; }
  };
}

test("MySQL health route verifies the database and returns the existing health contract", async () => {
  const routes = new Map();
  const calls = [];
  const app = { get(path, ...handlers) { routes.set(path, handlers); } };
  const pool = { async query(sql) { calls.push(sql); return { rows: [{ 1: 1 }], rowCount: 1 }; } };

  const registration = registerMysqlHealthRoute(app, { pool });
  assert.equal(registration.routesRegistered, true);
  const handler = routes.get("/api/health")?.at(-1);
  assert.equal(typeof handler, "function");

  const res = response();
  await handler({}, res, error => { throw error; });
  assert.deepEqual(calls, ["SELECT 1"]);
  assert.deepEqual(res.body, { status: "ok", database: "connected" });
  assert.equal(res.headers["Cache-Control"], "no-store");
});

test("MySQL health route forwards database errors to Express", async () => {
  const app = { get(_path, ...handlers) { this.handler = handlers.at(-1); } };
  const expected = new Error("database unavailable");
  registerMysqlHealthRoute(app, { pool: { async query() { throw expected; } } });
  let forwarded;
  await app.handler({}, response(), error => { forwarded = error; });
  assert.equal(forwarded, expected);
});

test("MySQL health route rejects missing dependencies", () => {
  assert.throws(() => registerMysqlHealthRoute({}, { pool: {} }), /requires an Express app and MySQL pool/);
});
