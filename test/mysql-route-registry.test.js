"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlRoutes, MYSQL_ROUTE_MODULES } = require("../server/mysql-route-registry");
const { createRequireAdmin } = require("../server/mysql-auth");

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

test("MySQL registry admin middleware can be derived from authenticated MySQL sessions", () => {
  const calls = [];
  const app = new Proxy({}, {
    get(_target, method) {
      return (...args) => calls.push([method, ...args]);
    }
  });
  const requireAuth = (_req, _res, next) => next();
  const requireAdmin = createRequireAdmin(requireAuth);
  assert.equal(typeof requireAdmin, "function");
  assert.equal(calls.length, 0);
});
