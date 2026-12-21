"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { createMysqlApp, createMysqlRuntime, cleanupExpiredSupportMessages } = require("../server/mysql-runtime");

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

test("MySQL runtime protects admin pages and does not expose repository source files", async t => {
  const app = createMysqlApp({
    pool: fakePool(),
    env: {
      NODE_ENV: "test",
      SESSION_SECRET: "nexora-test-session-secret-at-least-32-characters",
      APP_ORIGIN: "http://localhost:3000"
    },
    logger: { error() {} }
  });
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const address = server.address();
  const base = "http://127.0.0.1:" + address.port;

  const admin = await fetch(base + "/admin.html", { redirect: "manual" });
  assert.equal(admin.status, 302);
  assert.match(admin.headers.get("location") || "", /next=%2Fadmin\.html/);

  const support = await fetch(base + "/support-admin.html");
  assert.equal(support.status, 401);

  const source = await fetch(base + "/server/index.js");
  assert.equal(source.status, 404);

  const manifest = await fetch(base + "/package.json");
  assert.equal(manifest.status, 404);

  const home = await fetch(base + "/");
  assert.equal(home.status, 200);
});


test("MySQL runtime cleans expired support messages and cascaded attachments", async () => {
  let statement = "";
  const pool = {
    query: async sql => {
      statement = sql;
      return { rows: [], rowCount: 3 };
    }
  };
  assert.equal(await cleanupExpiredSupportMessages(pool), 3);
  assert.match(statement, /DELETE FROM ticket_messages/);
  assert.match(statement, /CURRENT_TIMESTAMP\(3\)\s*-\s*INTERVAL 1 HOUR/i);
});
