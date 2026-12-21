"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createFfUidChecker, registerMysqlFreeFireUidRoute } = require("../server/mysql-free-fire-uid-route");

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(body); } };
}

test("validates UID before calling supplier", async () => {
  let called = false;
  const check = createFfUidChecker({ apiKey: "test", fetchImpl: async () => { called = true; return response(200, { message: "Player" }); } });
  await assert.rejects(check("12x"), error => error.invalidUid === true);
  assert.equal(called, false);
});

test("returns supplier player name for a valid UID", async () => {
  let url;
  const check = createFfUidChecker({ apiKey: "test-key", fetchImpl: async value => { url = value; return response(200, { message: "Player Name" }); } });
  assert.equal(await check("12345678"), "Player Name");
  assert.equal(url, "https://buildspare.site/api/checkuid?uid=12345678");
});

test("maps supplier invalid UID response to invalidUid", async () => {
  const check = createFfUidChecker({ apiKey: "test", fetchImpl: async () => response(422, { message: "UID invalid" }) });
  await assert.rejects(check("12345678"), error => error.invalidUid === true);
});

test("does not expose missing API key as an invalid UID", async () => {
  const check = createFfUidChecker({ apiKey: "", fetchImpl: async () => response(200, { message: "Player" }) });
  await assert.rejects(check("12345678"), error => error.status === 503 && !error.invalidUid);
});

test("registers rate-limited route and returns the expected valid response", async () => {
  let handler, limiterOptions;
  const app = { get(path, limiter, route) { assert.equal(path, "/api/free-fire/uid-check"); handler = route; } };
  const middleware = () => {};
  const fetchImpl = async () => response(200, { message: "Player Name" });
  registerMysqlFreeFireUidRoute(app, {
    apiKey: "test",
    fetchImpl,
    rateLimit(options) { limiterOptions = options; return middleware; }
  });
  const res = {
    headers: {}, statusCode: 200, body: null,
    set(key, value) { this.headers[key] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  await handler({ query: { uid: "12345678" } }, res, error => { throw error; });
  assert.equal(limiterOptions.limit, 25);
  assert.equal(limiterOptions.windowMs, 60000);
  assert.deepEqual(res.body, { valid: true, uid: "12345678", playerName: "Player Name" });
  assert.equal(res.headers["Cache-Control"], "no-store");
});

test("route maps invalid UID to 422", async () => {
  let handler;
  const app = { get(_path, _limiter, route) { handler = route; } };
  registerMysqlFreeFireUidRoute(app, {
    apiKey: "test",
    fetchImpl: async () => response(200, { message: "UID invalid" }),
    rateLimit: () => () => {}
  });
  const res = {
    statusCode: 200, body: null,
    set() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  await handler({ query: { uid: "12345678" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 422);
  assert.deepEqual(res.body, { valid: false, error: "Invalid Free Fire UID." });
});
