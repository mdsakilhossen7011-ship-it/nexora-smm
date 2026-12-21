"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlRoutes, assertMysqlRouteDependencies, createMysqlRouteContext, MYSQL_ROUTE_MODULES } = require("../server/mysql-route-registry");
const { createRequireAdmin } = require("../server/mysql-auth");

test("MySQL route registry exposes the complete isolated route-module set", () => {
  assert.ok(MYSQL_ROUTE_MODULES.includes("registerMysqlHealthRoute"));
  assert.ok(MYSQL_ROUTE_MODULES.includes("registerMysqlAuthRoutes"));
  assert.ok(MYSQL_ROUTE_MODULES.includes("registerMysqlOrderCreateRoutes"));
  assert.ok(MYSQL_ROUTE_MODULES.includes("registerMysqlFFWebhookRoute"));
  assert.ok(MYSQL_ROUTE_MODULES.includes("registerMysqlSupportRoutes"));
  assert.ok(MYSQL_ROUTE_MODULES.includes("registerMysqlAdminOrderActionRoutes"));
  assert.ok(MYSQL_ROUTE_MODULES.includes("registerMysqlAdminCurrencyPreviewRoute"));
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


test("MySQL route registry rejects missing FF supplier helpers before mounting routes", () => {
  assert.throws(
    () => assertMysqlRouteDependencies({}),
    /ffResellerRequest, checkFFResellerUid, ffProviderStatus, createFFWebhookToken/
  );
});

test("MySQL route registry accepts the complete explicit FF helper set", () => {
  const helper = async () => ({});
  assert.doesNotThrow(() => assertMysqlRouteDependencies({
    ffResellerRequest: helper,
    checkFFResellerUid: helper,
    ffProviderStatus: helper,
    createFFWebhookToken: helper
  }));
});

test("MySQL route context resolves authentication, supplier, and rate-limit defaults", () => {
  const request = async () => ({ message: "Player" });
  const context = createMysqlRouteContext({ pool: { query: async () => ({ rows: [], rowCount: 0 }) }, ffResellerRequest: request });
  assert.equal(typeof context.z.object, "function");
  assert.equal(typeof context.bcrypt.hash, "function");
  assert.equal(typeof context.newToken(), "string");
  assert.match(context.hashToken("session"), /^[a-f0-9]{64}$/);
  assert.equal(typeof context.cookieOptions, "object");
  assert.equal(typeof context.smmCoderRequest, "function");
  assert.equal(typeof context.ffResellerRequest, "function");
  assert.equal(typeof context.checkFFResellerUid, "function");
  assert.equal(typeof context.ffProviderStatus, "function");
  assert.equal(typeof context.createFFWebhookToken, "function");
  assert.equal(typeof context.webhookToken, "function");
  assert.equal(typeof context.categoryFor, "function");
  assert.equal(typeof context.serviceKindFor, "function");
  assert.equal(typeof context.selectBalancedServices, "function");
  assert.equal(typeof context.rateLimit, "function");
  assert.equal(typeof context.rateLimiter, "function");
  assert.equal(typeof context.apiRateLimiter, "function");
});

test("MySQL route context binds UID checks to the configured FF supplier client", async () => {
  let requestedPath = "";
  const context = createMysqlRouteContext({
    ffResellerRequest: async path => {
      requestedPath = path;
      return { message: "Bound supplier player" };
    }
  });
  assert.equal(await context.checkFFResellerUid("12345678"), "Bound supplier player");
  assert.equal(requestedPath, "/api/checkuid?uid=12345678");
});
