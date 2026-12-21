"use strict";

// One place to mount the isolated MySQL route modules. The PostgreSQL
// server/index.js intentionally does not import this registry: the dedicated
// MySQL entry point must opt in explicitly after supplying its own pool and
// authentication/supplier helpers.
const { createRequireAdmin } = require("./mysql-auth");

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
  ["./mysql-smmcoder-admin-routes", "registerMysqlSmmCoderAdminRoutes"],
  ["./mysql-ff-catalogue-route", "registerMysqlFFCatalogueRoute"],
  ["./mysql-free-fire-uid-route", "registerMysqlFreeFireUidRoute"]
];

function registerMysqlRoutes(app, dependencies = {}) {
  if (!app || typeof app.get !== "function" || typeof app.post !== "function") {
    throw new TypeError("MySQL route registry requires an Express-compatible app.");
  }
  if (!dependencies.pool || typeof dependencies.pool.query !== "function") {
    throw new TypeError("MySQL route registry requires a MySQL adapter pool.");
  }
  const context = { ...dependencies };
  const registered = [];
  for (const [modulePath, exportName] of routeModules) {
    const register = require(modulePath)[exportName];
    if (typeof register !== "function") {
      throw new TypeError("Missing MySQL route registration export: " + modulePath + "." + exportName);
    }

    // Auth and order modules provide middleware/handlers consumed by later
    // route modules. Capture those explicit exports rather than silently
    // mounting downstream endpoints without their dependencies.
    if (exportName === "registerMysqlFFWebhookRoute" && typeof context.refundOrder !== "function") {
      context.refundOrder = require("./mysql-order-sync").refundFFResellerOrder.bind(null, context.pool);
    }
    const result = register(app, context);
    if (exportName === "registerMysqlAuthRoutes") {
      if (!result || typeof result.requireAuth !== "function") {
        throw new TypeError("MySQL auth route module did not provide requireAuth middleware.");
      }
      context.requireAuth = result.requireAuth;
      if (typeof context.requireAdmin !== "function") {
        context.requireAdmin = createRequireAdmin(context.requireAuth);
      }
    }
    if (exportName === "registerMysqlOrderCreateRoutes") {
      if (!result || typeof result.createOrder !== "function") {
        throw new TypeError("MySQL order module did not provide its createOrder handler.");
      }
      context.createOrder = result.createOrder;
    }
    registered.push(exportName);
  }
  return registered;
}

module.exports = { registerMysqlRoutes, MYSQL_ROUTE_MODULES: routeModules.map(([, name]) => name) };
