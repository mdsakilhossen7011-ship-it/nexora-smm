"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { createMysqlApp, createMysqlRuntime, cleanupExpiredSupportMessages } = require("../server/mysql-runtime");

function fakeClient() {
  return { query: async () => ({ rows: [], rowCount: 0 }), begin: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {} };
}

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


test("MySQL runtime refuses to start background jobs before versioned migrations", async () => {
  const calls = [];
  let ended = false;
  const pool = {
    query: async sql => {
      calls.push(sql);
      return { rows: [], rowCount: 0 };
    },
    connect: async () => fakeClient(),
    end: async () => { ended = true; }
  };
  const runtime = createMysqlRuntime({
    env: {
      MYSQL_DATABASE_URL: "mysql://test:test@127.0.0.1/nexora_test",
      SESSION_SECRET: "nexora-runtime-startup-test-secret-at-least-32-chars",
      NODE_ENV: "test"
    },
    logger: { error() {} },
    pool
  });
  await assert.rejects(runtime.startBackgroundJobs(), /schema migrations are incomplete/);
  assert.match(calls[0], /FROM schema_migrations/);
  await runtime.close();
  assert.equal(ended, true);
});

test("MySQL runtime refuses startup when the initial schema migration is missing", async () => {
  const pool = {
    query: async () => ({
      rows: [{ version: "20261221_startup_data_backfill.sql" }],
      rowCount: 1
    }),
    connect: async () => fakeClient(),
    end: async () => {}
  };
  const runtime = createMysqlRuntime({
    env: { SESSION_SECRET: "nexora-test-session-secret-at-least-32-characters" },
    pool
  });
  await assert.rejects(runtime.startBackgroundJobs(), /schema migrations are incomplete/);
  await runtime.close();
});

test("MySQL runtime starts cleanup only after the startup migration is recorded", async () => {
  const calls = [];
  let ended = false;
  const pool = {
    query: async sql => {
      calls.push(sql);
      if (/FROM schema_migrations/.test(sql)) {
        return { rows: [{ version: "20261221_initial_schema.sql" }, { version: "20261221_startup_data_backfill.sql" }], rowCount: 2 };
      }
      return { rows: [], rowCount: 0 };
    },
    connect: async () => fakeClient(),
    end: async () => { ended = true; }
  };
  const runtime = createMysqlRuntime({
    env: {
      MYSQL_DATABASE_URL: "mysql://test:test@127.0.0.1/nexora_test",
      SESSION_SECRET: "nexora-runtime-startup-test-secret-at-least-32-chars",
      NODE_ENV: "test"
    },
    logger: { error() {} },
    pool
  });
  await runtime.startBackgroundJobs();
  assert.equal(calls.length, 2, "startup should check schema then run initial support cleanup");
  assert.match(calls[1], /DELETE FROM ticket_messages/);
  await runtime.close();
  assert.equal(ended, true);
});

test("MySQL runtime refuses background jobs until versioned migrations are applied", async () => {
  const pool = fakePool();
  const runtime = createMysqlRuntime({
    env: { SESSION_SECRET: "nexora-test-session-secret-at-least-32-characters" },
    pool
  });
  await assert.rejects(runtime.startBackgroundJobs(), /schema migrations are incomplete/);
  await runtime.close();
});

test("MySQL runtime starts recurring cleanup only after startup backfill is recorded", async () => {
  const statements = [];
  const pool = {
    connect: async () => ({ query: async () => ({ rows: [], rowCount: 0 }), release() {}, begin: async () => {}, commit: async () => {}, rollback: async () => {} }),
    query: async sql => {
      statements.push(sql);
      if (/SELECT version FROM schema_migrations/i.test(sql)) {
        return { rows: [{ version: "20261221_initial_schema.sql" }, { version: "20261221_startup_data_backfill.sql" }], rowCount: 2 };
      }
      return { rows: [], rowCount: 0 };
    },
    connect: async () => fakeClient(),
    end: async () => {}
  };
  const runtime = createMysqlRuntime({
    env: { SESSION_SECRET: "nexora-test-session-secret-at-least-32-characters" },
    pool
  });
  await runtime.startBackgroundJobs();
  const afterFirstStart = statements.length;
  await runtime.startBackgroundJobs();
  assert.equal(statements.length, afterFirstStart, "background cleanup should only be scheduled once");
  assert.ok(statements.some(sql => /DELETE FROM ticket_messages/i.test(sql)));
  await runtime.close();
});


test("MySQL runtime preserves maintenance blocking and admin-only bypass", async t => {
  const pool = {
    connect: async () => fakeClient(),
    query: async sql => {
      if (/SELECT enabled,message FROM site_settings/i.test(sql)) {
        return { rows: [{ enabled: true, message: "Planned maintenance test" }], rowCount: 1 };
      }
      if (/SELECT 1 FROM sessions s JOIN users u/i.test(sql)) {
        return { rows: [{ allowed: 1 }], rowCount: 1 };
      }
      if (/FROM sessions s JOIN users u/i.test(sql)) {
        return {
          rows: [{
            id: "00000000-0000-4000-8000-000000000001",
            full_name: "Test Admin",
            username: "testadmin",
            email: "admin@example.invalid",
            phone: null,
            role: "admin",
            status: "active",
            created_at: new Date()
          }],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    },
    end: async () => {}
  };
  const app = createMysqlApp({
    pool,
    env: {
      NODE_ENV: "test",
      SESSION_SECRET: "nexora-test-session-secret-at-least-32-characters",
      APP_ORIGIN: "http://localhost"
    },
    logger: { error() {}, info() {}, warn() {} }
  });
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;

  const publicHome = await fetch(base + "/");
  assert.equal(publicHome.status, 503);
  assert.match(await publicHome.text(), /Planned maintenance test/);

  const publicApi = await fetch(base + "/api/health");
  assert.equal(publicApi.status, 503);
  assert.equal((await publicApi.json()).maintenance, true);

  const adminPage = await fetch(base + "/admin.html", {
    headers: { Cookie: "nexora_session=test-session-token" }
  });
  assert.equal(adminPage.status, 200, "verified admin session should bypass maintenance for admin pages");
});
