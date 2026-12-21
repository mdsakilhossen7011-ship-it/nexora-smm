"use strict";

const { bdtMinorToUsdMinor } = require("./currency");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlAdminCurrencyPreviewRoute(app, { pool, requireAuth, requireAdmin }) {
  if (!app || !pool || typeof requireAuth !== "function" || typeof requireAdmin !== "function") {
    throw new TypeError("MySQL currency preview route requires app, pool and admin middleware.");
  }

  app.get("/api/admin/platform-currency/preview", requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    const settings = await pool.query(
      "SELECT usd_to_bdt_rate,wallet_currency,target_currency,migration_state FROM platform_currency_settings WHERE id=TRUE LIMIT 1"
    );
    if (!settings.rowCount) return res.status(503).json({ error: "USD currency preparation migration has not been applied yet." });

    const rate = Number(settings.rows[0].usd_to_bdt_rate);
    if (!Number.isFinite(rate) || rate < 1 || rate > 10000) {
      return res.status(503).json({ error: "The configured USD exchange rate is invalid." });
    }

    const [wallets, commissions, services, orders, deposits, withdrawals] = await Promise.all([
      pool.query("SELECT COUNT(*) AS accounts,COALESCE(SUM(balance_minor),0) AS balance_bdt_minor,COALESCE(SUM(total_spent_minor),0) AS spent_bdt_minor FROM wallet_accounts"),
      pool.query("SELECT COUNT(*) AS accounts,COALESCE(SUM(balance_minor),0) AS balance_bdt_minor FROM commission_accounts"),
      pool.query("SELECT COUNT(*) AS total,SUM(CASE WHEN enabled=1 THEN 1 ELSE 0 END) AS enabled,SUM(CASE WHEN enabled=1 AND supplier_cost_currency IS NULL THEN 1 ELSE 0 END) AS unclassified_supplier_costs,SUM(CASE WHEN enabled=1 AND category<>'free_fire' AND price_usd_minor IS NULL THEN 1 ELSE 0 END) AS missing_usd_prices,SUM(CASE WHEN enabled=1 AND supplier_cost_currency='BDT' THEN 1 ELSE 0 END) AS bdt_supplier_costs,SUM(CASE WHEN enabled=1 AND supplier_cost_currency='USD' THEN 1 ELSE 0 END) AS usd_supplier_costs FROM services"),
      pool.query("SELECT COUNT(*) AS total,SUM(CASE WHEN status NOT IN ('completed','canceled','refunded') THEN 1 ELSE 0 END) AS unsettled,SUM(CASE WHEN status='processing' THEN 1 ELSE 0 END) AS processing,SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending,SUM(CASE WHEN status NOT IN ('completed','canceled','refunded') AND status NOT IN ('pending','processing') THEN 1 ELSE 0 END) AS other_unsettled,SUM(CASE WHEN charge_currency='BDT' THEN 1 ELSE 0 END) AS historical_bdt_orders FROM orders"),
      pool.query("SELECT COUNT(*) AS pending_deposits FROM money_requests WHERE status='pending' AND request_type='deposit'"),
      pool.query("SELECT COUNT(*) AS pending_withdrawals FROM money_requests WHERE status='pending' AND request_type='withdrawal'")
    ]);

    const w = wallets.rows[0] || {}, c = commissions.rows[0] || {}, o = orders.rows[0] || {};
    const d = deposits.rows[0] || {}, wd = withdrawals.rows[0] || {}, service = services.rows[0] || {};
    const blockers = {
      atomic_dual_write_implemented: false,
      unclassified_enabled_supplier_costs: Number(service.unclassified_supplier_costs || 0),
      enabled_services_missing_usd_price: Number(service.missing_usd_prices || 0),
      unsettled_orders: Number(o.unsettled || 0),
      pending_deposits: Number(d.pending_deposits || 0),
      pending_withdrawals: Number(wd.pending_withdrawals || 0)
    };
    const cutoverReady = Object.values(blockers).every(value => value === 0);
    const balance = String(w.balance_bdt_minor || 0);
    const spent = String(w.spent_bdt_minor || 0);
    const commissionBalance = String(c.balance_bdt_minor || 0);

    res.set("Cache-Control", "no-store").json({
      rate, wallet_currency: settings.rows[0].wallet_currency,
      target_currency: settings.rows[0].target_currency,
      migration_state: settings.rows[0].migration_state,
      wallets: {
        accounts: Number(w.accounts || 0), balance_bdt_minor: balance,
        balance_usd_minor_estimate: bdtMinorToUsdMinor(balance, rate).toString(),
        total_spent_bdt_minor: spent,
        total_spent_usd_minor_estimate: bdtMinorToUsdMinor(spent, rate).toString()
      },
      commissions: {
        accounts: Number(c.accounts || 0), balance_bdt_minor: commissionBalance,
        balance_usd_minor_estimate: bdtMinorToUsdMinor(commissionBalance, rate).toString()
      },
      services: Object.fromEntries(Object.entries(service).map(([key, value]) => [key, value == null ? 0 : Number(value)])),
      orders: Object.fromEntries(Object.entries(o).map(([key, value]) => [key, value == null ? 0 : Number(value)])),
      pending_money_requests: { deposits: Number(d.pending_deposits || 0), withdrawals: Number(wd.pending_withdrawals || 0) },
      blockers, cutover_ready: cutoverReady
    });
  }));
}

module.exports = { registerMysqlAdminCurrencyPreviewRoute };
