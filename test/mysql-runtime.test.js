"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createMysqlApp, createMysqlRuntime } = require("../server/mysql-runtime");

function fakePool() {
  const client = {
    query: async () => ({ rows: [], rowCount: 0 }),
    begin: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {}
  };
  return {
    query: async () => ({ rows: [], rowCount: 0 }),
    connect: async () => client,
    end: async () => {}
  };
}

test("MySQL runtime refuses to start without a strong session secret", () => {
  assert.throws(
    () => createMysqlApp({ pool: fakePool(), env: { SESSION_SECRET: "short" } }),
    /SESSION_SECRET/
  );
});

test("MySQL runtime refuses to infer a MySQL URL from PostgreSQL DATABASE_URL", () => {
  assert.throws(
    () => createMysqlRuntime({ env: { DATABASE_URL: "postgres://localhost/legacy", SESSION_SECRET: "x".repeat(48) } }),
    /MYSQL_DATABASE_URL/
  );
});

test("MySQL runtime registers all isolated routes against a fake pool", () => {
  const app = createMysqlApp({
    pool: fakePool(),
    env: {
      NODE_ENV: "test",
      SESSION_SECRET: "nexora-test-session-secret-at-least-32-characters",
      APP_ORIGIN: "http://localhost:3000",
      GOOGLE_CLIENT_ID: ""
    },
    logger: { error() {} }
  });
  assert.ok(app && typeof app.listen === "function");
  const routes = app._router.stack
    .filter(layer => layer.route)
    .map(layer => layer.route.path);
  assert.ok(routes.includes("/api/health") || routes.includes("/api/health/mysql"));
  assert.ok(routes.includes("/api/admin/platform-currency/preview"));
  assert.ok(routes.includes("/api/auth/register"));
  assert.ok(routes.includes("/api/orders"));
});
