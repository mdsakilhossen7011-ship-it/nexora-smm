"use strict";

// One place to mount the isolated MySQL route modules. The PostgreSQL
// server/index.js intentionally does not import this registry: the dedicated
// MySQL entry point must opt in explicitly after supplying its own pool and
// authentication/supplier helpers.
const { createRequireAdmin } = require("./mysql-auth");
const smmCoder = require("./smmcoder");
const orderSync = require("./mysql-order-sync");
const ffProvider = require("./ff-reseller-provider");
const expressRateLimit = require("express-rate-limit");
const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const { z } = require("zod");

const routeModules = [
  ["./mysql-health-route", "registerMysqlHealthRoute"],
  ["./mysql-auth-routes", "registerMysqlAuthRoutes"],
  ["./mysql-profile-realads-routes", "registerMysqlProfileRealAdsRoutes"],
  ["./mysql-public-service-routes", "registerMysqlPublicServiceRoutes"],
  ["./mysql-order-create-routes", "registerMysqlOrderCreateRoutes"],
  ["./mysql-order-read-routes", "registerMysqlOrderReadRoutes"],
  ["./mysql-money-routes", "registerMysqlMoneyRoutes"],
  ["./mysql-referral-routes", "registerMysqlReferralRoutes"],
  ["./mysql-content-routes", "registerMysqlContentRoutes"],
  ["./mysql-support-routes", "registerMysqlSupportRoutes"],
  ["./mysql-developer-routes", "registerMysqlDeveloperRoutes"],
  ["./mysql-developer-api-route", "registerMysqlDeveloperApiRoute"],
  ["./mysql-ff-webhook-route", "registerMysqlFFWebhookRoute"],
  ["./mysql-admin-activity-routes", "registerMysqlAdminActivityRoutes"],
  ["./mysql-admin-user-routes", "registerMysqlAdminUserRoutes"],
  ["./mysql-admin-service-routes", "registerMysqlAdminServiceRoutes"],
  ["./mysql-admin-settings-routes", "registerMysqlAdminSettingsRoutes"],
  ["./mysql-admin-order-read-routes", "registerMysqlAdminOrderReadRoutes"],
  ["./mysql-admin-order-action-routes", "registerMysqlAdminOrderActionRoutes"],
  ["./mysql-admin-money-request-read-route", "registerMysqlAdminMoneyRequestReadRoute"],
  ["./mysql-admin-ff-reconciliation-route", "registerMysqlAdminFfReconciliationRoute"],
  ["./mysql-admin-currency-preview-route", "registerMysqlAdminCurrencyPreviewRoute"],
  ["./mysql-smmcoder-admin-routes", "registerMysqlSmmCoderAdminRoutes"],
  ["./mysql-ff-catalogue-route", "registerMysqlFFCatalogueRoute"],
  ["./mysql-free-fire-uid-route", "registerMysqlFreeFireUidRoute"]
];

const REQUIRED_FF_HELPERS = [
  "ffResellerRequest",
  "checkFFResellerUid",
  "ffProviderStatus",
  "createFFWebhookToken"
];

function assertMysqlRouteDependencies(dependencies) {
  const missing = REQUIRED_FF_HELPERS.filter(name => typeof dependencies[name] !== "function");
  if (missing.length) {
    throw new TypeError("MySQL route registry requires verified FF Reseller helpers: " + missing.join(", "));
  }
}

function createMysqlRouteContext(dependencies = {}) {
  const context = {
    ...dependencies,
    z: dependencies.z || z,
    bcrypt: dependencies.bcrypt || bcrypt,
    newToken: dependencies.newToken || (() => crypto.randomBytes(32).toString("base64url")),
    hashToken: dependencies.hashToken || (token => crypto.createHash("sha256").update(token).digest("hex")),
    cookieOptions: dependencies.cookieOptions || {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production" || process.env.SESSION_COOKIE_SECURE === "true",
      sameSite: "lax",
      path: "/",
      maxAge: 7 * 24 * 60 * 60 * 1000
    },
    smmCoderRequest: dependencies.smmCoderRequest || smmCoder.request,
    ffResellerRequest: dependencies.ffResellerRequest || ffProvider.ffResellerRequest,
    checkFFResellerUid: dependencies.checkFFResellerUid,
    ffProviderStatus: dependencies.ffProviderStatus || ffProvider.ffProviderStatus,
    createFFWebhookToken: dependencies.createFFWebhookToken || ffProvider.createFFWebhookToken,
    webhookToken: dependencies.webhookToken || dependencies.createFFWebhookToken || ffProvider.createFFWebhookToken,
    categoryFor: dependencies.categoryFor || smmCoder.categoryFor,
    serviceKindFor: dependencies.serviceKindFor || smmCoder.serviceKindFor,
    selectBalancedServices: dependencies.selectBalancedServices || smmCoder.selectBalancedServices,
    apiKey: dependencies.apiKey || process.env.SMM_PROVIDER_API_KEY,
    rateLimit: dependencies.rateLimit || expressRateLimit,
    rateLimiter: dependencies.rateLimiter || expressRateLimit({
      windowMs: 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false,
      message: { error: "Too many supplier webhook requests. Try again later." }
    }),
    apiRateLimiter: dependencies.apiRateLimiter || expressRateLimit({
      windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false,
      message: { error: "Too many developer API requests. Try again later." }
    })
  };
  if (typeof context.checkFFResellerUid !== "function") {
    context.checkFFResellerUid = uid => ffProvider.checkFFResellerUid(uid, context.ffResellerRequest);
  }
  return context;
}

function registerMysqlRoutes(app, dependencies = {}) {
  if (!app || typeof app.get !== "function" || typeof app.post !== "function") {
    throw new TypeError("MySQL route registry requires an Express-compatible app.");
  }
  if (!dependencies.pool || typeof dependencies.pool.query !== "function") {
    throw new TypeError("MySQL route registry requires a MySQL adapter pool.");
  }

  const context = createMysqlRouteContext(dependencies);
  // Validate the fully resolved dependencies before mounting any route.
  assertMysqlRouteDependencies(context);
  const registered = [];

  for (const [modulePath, exportName] of routeModules) {
    const register = require(modulePath)[exportName];
    if (typeof register !== "function") {
      throw new TypeError("Missing MySQL route registration export: " + modulePath + "." + exportName);
    }

    if (exportName === "registerMysqlAuthRoutes") {
      const result = register(app, context);
      if (!result || typeof result.requireAuth !== "function") {
        throw new TypeError("MySQL auth route module did not provide requireAuth middleware.");
      }
      context.requireAuth = result.requireAuth;
      if (typeof context.requireAdmin !== "function") {
        context.requireAdmin = createRequireAdmin(context.requireAuth);
      }
      registered.push(exportName);
      continue;
    }

    if (exportName === "registerMysqlOrderCreateRoutes") {
      const result = register(app, context);
      if (!result || typeof result.createOrder !== "function") {
        throw new TypeError("MySQL order module did not provide its createOrder handler.");
      }
      context.createOrder = result.createOrder;
      registered.push(exportName);
      continue;
    }

    if (exportName === "registerMysqlOrderReadRoutes") {
      context.syncSmmCoderOrder = context.syncSmmCoderOrder ||
        ((orderId, userId) => orderSync.syncSmmCoderOrder(context.pool, orderId, userId, context.smmCoderRequest, context.logger));
      context.syncFFResellerOrder = context.syncFFResellerOrder ||
        ((orderId, userId) => orderSync.syncFFResellerOrder(context.pool, orderId, userId,
          context.ffResellerRequest, context.ffProviderStatus, context.logger));
    }

    if (exportName === "registerMysqlFFWebhookRoute" && typeof context.refundOrder !== "function") {
      context.refundOrder = orderSync.refundFFResellerOrder.bind(null, context.pool);
    }

    register(app, context);
    registered.push(exportName);
  }
  app.locals.mysqlRequireAuth = context.requireAuth;
  app.locals.mysqlRequireAdmin = context.requireAdmin;
  return registered;
}

module.exports = {
  registerMysqlRoutes,
  assertMysqlRouteDependencies,
  createMysqlRouteContext,
  MYSQL_ROUTE_MODULES: routeModules.map(([, name]) => name)
};
