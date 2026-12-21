"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlRoutes, MYSQL_ROUTE_MODULES } = require("../server/mysql-route-registry");

test("MySQL route registry exposes the complete isolated route-module set", () => {
  assert.ok(MYSQL_ROUTE_MODULES.includes("registerMysqlHealthRoute"));
  assert.ok(MYSQL_ROUTE_MODULES.includes("registerMysqlAuthRoutes"));
  assert.ok(MYSQL_ROUTE_MODULES.includes("registerMysqlOrderCreateRoutes"));
  assert.ok(MYSQL_ROUTE_MODULES.includes("registerMysqlFFWebhookRoute"));
  assert.ok(MYSQL_ROUTE_MODULES.includes("registerMysqlSupportRoutes"));
  assert.ok(MYSQL_ROUTE_MODULES.includes("registerMysqlAdminOrderActionRoutes"));
  assert.equal(new Set(MYSQL_ROUTE_MODULES).size, MYSQL_ROUTE_MODULES.length);
});

test("MySQL route registry fails before mounting routes without a pool", () => {
  const calls = [];
  const app = new Proxy({}, {
    get(_target, method) {
      return (...args) => calls.push([method, ...args]);
    }
  });
  assert.throws(
    () => registerMysqlRoutes(app, { requireAuth() {}, requireAdmin() {} }),
    /MySQL adapter pool/
  );
  assert.equal(calls.length, 0);
});

test("MySQL route registry requires explicit auth and admin middleware", () => {
  const calls = [];
  const app = new Proxy({}, {
    get(_target, method) {
      return (...args) => calls.push([method, ...args]);
    }
  });
  const pool = { query() {}, connect() {} };
  assert.throws(
    () => registerMysqlRoutes(app, { pool, requireAuth() {} }),
    /authentication and admin middleware/
  );
  assert.equal(calls.length, 0);
});
