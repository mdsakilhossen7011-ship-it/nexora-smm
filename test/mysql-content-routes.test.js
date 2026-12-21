"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlContentRoutes } = require("../server/mysql-content-routes");

function setup({ responses = [] } = {}) {
  const routes = new Map();
  const calls = [];
  const app = {
    get(path, ...handlers) { routes.set("GET " + path, handlers[handlers.length - 1]); },
    post(path, ...handlers) { routes.set("POST " + path, handlers[handlers.length - 1]); },
    patch(path, ...handlers) { routes.set("PATCH " + path, handlers[handlers.length - 1]); },
    delete(path, ...handlers) { routes.set("DELETE " + path, handlers[handlers.length - 1]); }
  };
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      return responses.shift() || { rows: [], rowCount: 0 };
    }
  };
  registerMysqlContentRoutes(app, { pool, asyncRoute: handler => handler });
  const res = {
    statusCode: 200, body: null, headers: {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    set(name, value) { this.headers[name] = value; return this; }
  };
  return { routes, calls, res };
}

test("registers public and admin announcement and notification routes", () => {
  const { routes } = setup();
  for (const path of [
    "GET /api/public/announcements", "GET /api/admin/announcements",
    "POST /api/admin/announcements", "PATCH /api/admin/announcements/:id",
    "DELETE /api/admin/announcements/:id", "GET /api/public/notifications",
    "GET /api/admin/notifications", "POST /api/admin/notifications",
    "PATCH /api/admin/notifications/:id", "DELETE /api/admin/notifications/:id"
  ]) assert.equal(routes.has(path), true, path);
});

test("public announcements preserve cache policy and active-only limit", async () => {
  const { routes, calls, res } = setup({ responses: [{ rows: [{ id: "a1" }], rowCount: 1 }] });
  await routes.get("GET /api/public/announcements")({}, res);
  assert.equal(res.headers["Cache-Control"], "public, max-age=30");
  assert.deepEqual(res.body.announcements, [{ id: "a1" }]);
  assert.match(calls[0].sql, /active=TRUE.*LIMIT 5/);
});

test("public notifications are not cached and return at most 50 active records", async () => {
  const { routes, calls, res } = setup({ responses: [{ rows: [], rowCount: 0 }] });
  await routes.get("GET /api/public/notifications")({}, res);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.match(calls[0].sql, /active=TRUE.*LIMIT 50/);
});

test("announcement creation validates fields before database writes", async () => {
  const { routes, calls, res } = setup();
  await routes.get("POST /api/admin/announcements")({ body: { title: "x", body: "y" }, user: { id: "u1" } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test("notification creation inserts content and audit entry", async () => {
  const { routes, calls, res } = setup({
    responses: [
      { rows: [], rowCount: 1 },
      { rows: [{ id: "n1", title: "Maintenance", body: "Soon", active: true }], rowCount: 1 },
      { rows: [], rowCount: 1 }
    ]
  });
  await routes.get("POST /api/admin/notifications")({
    body: { title: "Maintenance", body: "Soon" }, user: { id: "u1" }
  }, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.notification.id, "n1");
  assert.match(calls[0].sql, /INSERT INTO notifications/);
  assert.match(calls[2].sql, /INSERT INTO audit_logs/);
});

test("missing announcement update returns 404 without audit write", async () => {
  const { routes, calls, res } = setup({ responses: [{ rows: [], rowCount: 0 }] });
  await routes.get("PATCH /api/admin/announcements/:id")({
    params: { id: "missing" }, body: { active: false }, user: { id: "u1" }
  }, res);
  assert.equal(res.statusCode, 404);
  assert.equal(calls.length, 1);
});

test("announcement delete records audit only after finding the row", async () => {
  const { routes, calls, res } = setup({
    responses: [
      { rows: [{ id: "a1", title: "Notice" }], rowCount: 1 },
      { rows: [], rowCount: 1 },
      { rows: [], rowCount: 1 }
    ]
  });
  await routes.get("DELETE /api/admin/announcements/:id")({
    params: { id: "a1" }, user: { id: "u1" }
  }, res);
  assert.equal(res.body.ok, true);
  assert.match(calls[1].sql, /DELETE FROM announcements/);
  assert.match(calls[2].sql, /INSERT INTO audit_logs/);
});
