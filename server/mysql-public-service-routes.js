"use strict";

function mysqlBoolean(value) { return value === true || value === 1 || value === "1"; }

function registerMysqlPublicServiceRoutes(app, { pool, asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next) } = {}) {
  if (!app || !pool || typeof pool.query !== "function") {
    throw new TypeError("MySQL public service routes require an Express app and MySQL pool.");
  }

  app.get("/api/services", asyncRoute(async (_req, res) => {
    const currency = await pool.query(
      "SELECT migration_state FROM platform_currency_settings WHERE id=TRUE LIMIT 1"
    );
    const usdMode = currency.rows[0]?.migration_state === "dual_write";
    const result = await pool.query(
      "SELECT id,category,name,description,price_per_1000_minor,price_usd_minor,min_quantity,max_quantity,provider_service_id,provider_type,provider_refill,provider_cancel,provider_delivery_time FROM services WHERE enabled=TRUE ORDER BY category,name"
    );
    const services = result.rows.map(service => {
      const useUsd = usdMode && service.category !== "free_fire";
      return {
        ...service,
        price_per_1000_minor: useUsd ? service.price_usd_minor : service.price_per_1000_minor,
        price_currency: useUsd ? "USD" : "BDT",
        provider_refill: service.provider_refill == null ? null : mysqlBoolean(service.provider_refill),
        provider_cancel: service.provider_cancel == null ? null : mysqlBoolean(service.provider_cancel)
      };
    });
    res.set("Cache-Control", "no-store");
    return res.json({ services });
  }));

  app.get("/api/public/recent-orders", asyncRoute(async (_req, res) => {
    const result = await pool.query(
      "SELECT s.name AS service_name,o.created_at FROM orders o JOIN services s ON s.id=o.service_id WHERE s.category='free_fire' AND o.status='completed' AND o.created_at>CURRENT_TIMESTAMP(3)-INTERVAL 24 HOUR ORDER BY o.created_at DESC LIMIT 8"
    );
    res.set("Cache-Control", "public, max-age=30");
    const orders = result.rows.map(row => ({
      service_name: row.service_name,
      time_label: Math.max(1, Math.floor((Date.now() - new Date(row.created_at).getTime()) / 60000)) + " min ago"
    }));
    return res.json({ orders });
  }));

  return { routesRegistered: true };
}

module.exports = { registerMysqlPublicServiceRoutes };
