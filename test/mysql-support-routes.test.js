"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlSupportRoutes, decodeSupportImages } = require("../server/mysql-support-routes");

function setup({ responses = [] } = {}) {
  const routes = new Map(), calls = [];
  const app = {
    get(path, ...handlers) { routes.set("GET " + path, handlers[handlers.length - 1]); },
    post(path, ...handlers) { routes.set("POST " + path, handlers[handlers.length - 1]); },
    patch(path, ...handlers) { routes.set("PATCH " + path, handlers[handlers.length - 1]); }
  };
  const pool = {
    async query(sql, params = []) { calls.push({ sql, params }); return responses.shift() || { rows: [], rowCount: 0 }; },
    getConnection() { throw new Error("Unexpected transaction connection"); }
  };
  registerMysqlSupportRoutes(app, { pool, asyncRoute: handler => handler });
  const res = {
    statusCode: 200, body: null, headers: {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    set(headers) { Object.assign(this.headers, headers); return this; },
    send(body) { this.body = body; return this; }
  };
  return { routes, calls, res };
}

test("registers customer and administrator support endpoints", () => {
  const { routes } = setup();
  for (const route of [
    "GET /api/support/tickets", "POST /api/support/tickets",
    "GET /api/support/tickets/:id/messages", "POST /api/support/tickets/:id/messages",
    "GET /api/support/attachments/:id", "GET /api/admin/support/tickets",
    "PATCH /api/admin/support/tickets/:id/status"
  ]) assert.equal(routes.has(route), true, route);
});

test("customer ticket listing is scoped to the signed-in user", async () => {
  const { routes, calls, res } = setup({ responses: [{ rows: [{ id: "t1" }], rowCount: 1 }] });
  await routes.get("GET /api/support/tickets")({ user: { id: "u1" } }, res);
  assert.deepEqual(res.body.tickets, [{ id: "t1" }]);
  assert.match(calls[0].sql, /WHERE t\.user_id=\?/);
  assert.deepEqual(calls[0].params, ["u1"]);
});

test("invalid ticket input is rejected before opening a transaction", async () => {
  const { routes, res } = setup();
  await routes.get("POST /api/support/tickets")({ body: { subject: "x", message: "" }, user: { id: "u1" } }, res);
  assert.equal(res.statusCode, 400);
});

test("image decoder rejects invalid data URLs and accepts valid PNG signatures", () => {
  assert.throws(() => decodeSupportImages(["data:image/png;base64,AAAA"]), /Image content/);
  const png = Buffer.from([137,80,78,71,13,10,26,10]).toString("base64");
  assert.equal(decodeSupportImages(["data:image/png;base64," + png])[0].mime, "image/png");
});

test("admin ticket search uses bounded result size and optional status/search filters", async () => {
  const { routes, calls, res } = setup({ responses: [{ rows: [], rowCount: 0 }] });
  await routes.get("GET /api/admin/support/tickets")({ query: { status: "open", search: "test" }, user: { id: "a1", role: "admin" } }, res);
  assert.match(calls[0].sql, /LIMIT 250/);
  assert.deepEqual(calls[0].params, ["open", "open", "%test%", "%test%", "%test%", "%test%", "%test%", "%test%"]);
});

test("invalid admin status is rejected without a database write", async () => {
  const { routes, calls, res } = setup();
  await routes.get("PATCH /api/admin/support/tickets/:id/status")({ params: { id: "t1" }, body: { status: "deleted" }, user: { id: "a1", role: "admin" } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test("missing admin ticket status update returns 404", async () => {
  const { routes, calls, res } = setup({ responses: [{ rows: [], rowCount: 0 }] });
  await routes.get("PATCH /api/admin/support/tickets/:id/status")({ params: { id: "t1" }, body: { status: "closed" }, user: { id: "a1", role: "admin" } }, res);
  assert.equal(res.statusCode, 404);
  assert.equal(calls.length, 1);
});
