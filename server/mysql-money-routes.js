"use strict";

const { z } = require("zod");
const {
  submitDeposit,
  submitWithdrawal,
  reviewMoneyRequest
} = require("./mysql-money-service");

const DEPOSIT_METHODS = ["bkash", "nagad", "usdt_bep20", "binance_pay"];
const WITHDRAWAL_METHODS = ["bkash", "nagad", "rocket", "upay"];
const MOBILE_NUMBER = /^(?:\+?88)?01[3-9]\d{8}$/;

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function sendMoneyError(error, res) {
  const statusByCode = {
    DEPOSIT_OUTSIDE_LIMITS: 400,
    WITHDRAWAL_BELOW_MINIMUM: 400,
    INSUFFICIENT_COMMISSION_BALANCE: 400,
    USD_COMMISSION_BALANCE_UNAVAILABLE: 409,
    DUPLICATE_DEPOSIT_TRANSACTION: 409,
    MONEY_REQUEST_NOT_FOUND: 404,
    MONEY_REQUEST_ALREADY_REVIEWED: 409
  };
  const status = statusByCode[error.code];
  if (!status) throw error;
  return res.status(status).json({ error: error.message });
}

// Register only after the host application has selected the MySQL adapter.
// Existing PostgreSQL routes remain untouched until the complete migration gate.
function registerMysqlMoneyRoutes(app, { pool, requireAuth, requireAdmin }) {
  if (!app || !pool || typeof requireAuth !== "function" || typeof requireAdmin !== "function") {
    throw new TypeError("MySQL money routes require app, pool, requireAuth and requireAdmin.");
  }

  app.get("/api/admin/money-limits", requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    const result = await pool.query("SELECT minimum_deposit_bdt,minimum_withdrawal_bdt FROM money_request_settings WHERE id=TRUE LIMIT 1");
    const row = result.rows[0] || { minimum_deposit_bdt: 100, minimum_withdrawal_bdt: 100 };
    return res.set("Cache-Control", "no-store").json({
      minimum_deposit: Number(row.minimum_deposit_bdt),
      minimum_withdrawal: Number(row.minimum_withdrawal_bdt)
    });
  }));

  app.put("/api/admin/money-limits", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const parsed = z.object({
      minimumDeposit: z.number().int().min(1).max(50000),
      minimumWithdrawal: z.number().int().min(1).max(50000)
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Minimum amounts must be whole BDT values between ৳1 and ৳50,000." });
    const v = parsed.data;
    const client = await pool.connect();
    try {
      await client.begin();
      await client.query(
        "INSERT INTO money_request_settings(id,minimum_deposit_bdt,minimum_withdrawal_bdt,updated_at,updated_by) VALUES(TRUE,?,?,CURRENT_TIMESTAMP(3),?) ON DUPLICATE KEY UPDATE minimum_deposit_bdt=VALUES(minimum_deposit_bdt),minimum_withdrawal_bdt=VALUES(minimum_withdrawal_bdt),updated_at=CURRENT_TIMESTAMP(3),updated_by=VALUES(updated_by)",
        [v.minimumDeposit, v.minimumWithdrawal, req.user.id]
      );
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,entity_type,details) VALUES(?,?,'money_request_limits_updated','money_request_settings',?)",
        [require("node:crypto").randomUUID(), req.user.id, JSON.stringify({ minimum_deposit_bdt: v.minimumDeposit, minimum_withdrawal_bdt: v.minimumWithdrawal })]
      );
      await client.commit();
      return res.json({ ok: true, minimum_deposit: v.minimumDeposit, minimum_withdrawal: v.minimumWithdrawal });
    } catch (error) {
      try { await client.rollback(); } catch {}
      throw error;
    } finally { client.release(); }
  }));

  app.get("/api/admin/payment-settings", requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    const result = await pool.query("SELECT method,account_number,account_type FROM payment_settings");
    const settings = {};
    for (const row of result.rows) settings[row.method] = { number: row.account_number, type: row.account_type };
    return res.set("Cache-Control", "no-store").json({ settings });
  }));

  app.put("/api/admin/payment-settings", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const item = z.object({ number: z.string().trim().max(20).default(""), type: z.enum(["personal", "merchant"]).default("personal") });
    const parsed = z.object({ settings: z.object({ bkash: item, nagad: item }) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter valid payment numbers and account types." });
    const client = await pool.connect();
    try {
      await client.begin();
      for (const [method, value] of Object.entries(parsed.data.settings)) {
        if (value.number && !MOBILE_NUMBER.test(value.number)) {
          await client.rollback();
          return res.status(400).json({ error: "Enter a valid Bangladesh mobile number for " + method + "." });
        }
        await client.query(
          "INSERT INTO payment_settings(method,account_number,account_type,active,updated_at,updated_by) VALUES(?,?,?,?,CURRENT_TIMESTAMP(3),?) ON DUPLICATE KEY UPDATE account_number=VALUES(account_number),account_type=VALUES(account_type),active=VALUES(active),updated_at=CURRENT_TIMESTAMP(3),updated_by=VALUES(updated_by)",
          [method, value.number, value.type, Boolean(value.number), req.user.id]
        );
      }
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,entity_type,details) VALUES(?,?,'payment_numbers_updated','payment_settings',?)",
        [require("node:crypto").randomUUID(), req.user.id, JSON.stringify({ configured: Object.entries(parsed.data.settings).filter(([, value]) => value.number).map(([key]) => key) })]
      );
      await client.commit();
      return res.json({ ok: true });
    } catch (error) {
      try { await client.rollback(); } catch {}
      throw error;
    } finally { client.release(); }
  }));

  app.get("/api/admin/crypto-payment-settings", requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    const result = await pool.query("SELECT bep20_address,binance_pay_id,usdt_bdt_rate FROM crypto_payment_settings WHERE id=TRUE LIMIT 1");
    return res.json(result.rows[0] || { bep20_address: "", binance_pay_id: "", usdt_bdt_rate: 0 });
  }));

  app.put("/api/admin/crypto-payment-settings", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const parsed = z.object({
      bep20_address: z.string().trim().max(120).default(""),
      binance_pay_id: z.string().trim().max(80).default(""),
      usdt_bdt_rate: z.number().positive().max(10000)
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter a valid USDT rate and receiving details." });
    const v = parsed.data;
    const client = await pool.connect();
    try {
      await client.begin();
      await client.query(
        "INSERT INTO crypto_payment_settings(id,bep20_address,binance_pay_id,usdt_bdt_rate,updated_at,updated_by) VALUES(TRUE,?,?,?,CURRENT_TIMESTAMP(3),?) ON DUPLICATE KEY UPDATE bep20_address=VALUES(bep20_address),binance_pay_id=VALUES(binance_pay_id),usdt_bdt_rate=VALUES(usdt_bdt_rate),updated_at=CURRENT_TIMESTAMP(3),updated_by=VALUES(updated_by)",
        [v.bep20_address, v.binance_pay_id, v.usdt_bdt_rate, req.user.id]
      );
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,entity_type,details) VALUES(UUID(),?,'crypto_payment_settings_updated','crypto_payment_settings',?)",
        [req.user.id, JSON.stringify({
          bep20_configured: Boolean(v.bep20_address),
          binance_pay_configured: Boolean(v.binance_pay_id),
          usdt_bdt_rate: v.usdt_bdt_rate
        })]
      );
      await client.commit();
      return res.json({ ok: true });
    } catch (error) {
      try { await client.rollback(); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }));

  app.get("/api/public/money-limits", asyncRoute(async (_req, res) => {
    const result = await pool.query(
      "SELECT minimum_deposit_bdt,minimum_withdrawal_bdt FROM money_request_settings WHERE id=TRUE LIMIT 1"
    );
    const row = result.rows[0] || { minimum_deposit_bdt: 100, minimum_withdrawal_bdt: 100 };
    res.set("Cache-Control", "no-store").json({
      minimum_deposit: Number(row.minimum_deposit_bdt),
      minimum_withdrawal: Number(row.minimum_withdrawal_bdt)
    });
  }));

  app.get("/api/public/payment-settings", asyncRoute(async (_req, res) => {
    const [methods, crypto] = await Promise.all([
      pool.query("SELECT method,account_number,account_type FROM payment_settings WHERE active=TRUE AND method IN ('bkash','nagad')"),
      pool.query("SELECT bep20_address,binance_pay_id,usdt_bdt_rate FROM crypto_payment_settings WHERE id=TRUE LIMIT 1")
    ]);
    const settings = {};
    for (const row of methods.rows) settings[row.method] = { number: row.account_number, type: row.account_type };
    const row = crypto.rows[0] || {};
    if (Number(row.usdt_bdt_rate) > 0 && row.bep20_address) settings.usdt_bep20 = { number: row.bep20_address };
    if (Number(row.usdt_bdt_rate) > 0 && row.binance_pay_id) settings.binance_pay = { number: row.binance_pay_id };
    res.set("Cache-Control", "no-store").json({ settings, usdt_bdt_rate: Number(row.usdt_bdt_rate || 0) });
  }));

  app.get("/api/money-requests", requireAuth, asyncRoute(async (req, res) => {
    const [requests, commission, currency] = await Promise.all([
      pool.query("SELECT id,request_type,method,amount_minor,amount_currency,credited_usd_minor,debited_usd_minor,usd_to_bdt_rate_applied,trx_id,account_number,crypto_amount,conversion_rate,status,review_note,created_at,reviewed_at FROM money_requests WHERE user_id=? ORDER BY created_at DESC LIMIT 100", [req.user.id]),
      pool.query("SELECT balance_minor,balance_usd_minor FROM commission_accounts WHERE user_id=? LIMIT 1", [req.user.id]),
      pool.query("SELECT wallet_currency,target_currency,usd_to_bdt_rate,migration_state FROM platform_currency_settings WHERE id=TRUE LIMIT 1")
    ]);
    const account = commission.rows[0];
    return res.json({
      requests: requests.rows,
      commission_balance_minor: account?.balance_minor ?? "0",
      commission_balance_usd_minor: account?.balance_usd_minor ?? null,
      currency: currency.rows[0] || null
    });
  }));

  app.get("/api/wallet/ledger", requireAuth, asyncRoute(async (req, res) => {
    const result = await pool.query(
      "SELECT id,amount_minor,amount_usd_minor,currency,usd_to_bdt_rate_applied,entry_type,reference_id,note,created_at FROM wallet_ledger WHERE user_id=? ORDER BY created_at DESC LIMIT 100",
      [req.user.id]
    );
    return res.json({ entries: result.rows });
  }));

  app.post("/api/money-requests/deposit", requireAuth, asyncRoute(async (req, res) => {
    const parsed = z.object({
      method: z.enum(DEPOSIT_METHODS),
      amount: z.number().positive().max(50000),
      trxId: z.string().trim().min(6).max(120),
      accountNumber: z.string().trim().min(3).max(120)
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter valid deposit details." });

    const d = parsed.data;
    let bdt = d.amount;
    let cryptoAmount = null;
    let conversionRate = null;
    if ((d.method === "bkash" || d.method === "nagad") && !Number.isInteger(d.amount)) {
      return res.status(400).json({ error: "Mobile wallet deposits must be whole BDT amounts." });
    }
    if (d.method === "usdt_bep20" || d.method === "binance_pay") {
      const cfgResult = await pool.query(
        "SELECT bep20_address,binance_pay_id,usdt_bdt_rate FROM crypto_payment_settings WHERE id=TRUE LIMIT 1"
      );
      const cfg = cfgResult.rows[0];
      if (!cfg || !Number(cfg.usdt_bdt_rate)
          || !(d.method === "usdt_bep20" ? cfg.bep20_address : cfg.binance_pay_id)) {
        return res.status(400).json({ error: "This crypto deposit method is not configured yet." });
      }
      if (!/^\d+(?:\.\d{1,6})?$/.test(String(d.amount))) {
        return res.status(400).json({ error: "Enter USDT up to 6 decimal places." });
      }
      cryptoAmount = d.amount;
      conversionRate = Number(cfg.usdt_bdt_rate);
      bdt = Math.round(cryptoAmount * conversionRate * 100) / 100;
    }

    if ((d.method === "bkash" || d.method === "nagad") && !MOBILE_NUMBER.test(d.accountNumber)) {
      return res.status(400).json({ error: "Enter a valid sender mobile number." });
    }

    const limits = await pool.query(
      "SELECT minimum_deposit_bdt FROM money_request_settings WHERE id=TRUE LIMIT 1"
    );
    const minimum = Number(limits.rows[0]?.minimum_deposit_bdt || 100);
    if (!Number.isFinite(bdt) || bdt < minimum || bdt > 50000) {
      return res.status(400).json({ error: "Converted deposit must be between ৳" + minimum + " and ৳50,000." });
    }

    try {
      const request = await submitDeposit(pool, {
        userId: req.user.id,
        method: d.method,
        amountMinor: String(Math.round(bdt * 100)),
        trxId: d.trxId,
        accountNumber: d.accountNumber,
        cryptoAmount,
        conversionRate,
        minimumDepositMinor: String(Math.round(minimum * 100)),
        maximumDepositMinor: "5000000"
      });
      return res.status(201).json({
        request,
        message: "Deposit request submitted. Balance will be added only after admin verifies the payment."
      });
    } catch (error) {
      return sendMoneyError(error, res);
    }
  }));

  app.post("/api/money-requests/withdraw", requireAuth, asyncRoute(async (req, res) => {
    const parsed = z.object({
      method: z.enum(WITHDRAWAL_METHODS),
      amount: z.number().int().positive().max(50000),
      accountNumber: z.string().trim().regex(MOBILE_NUMBER)
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter a valid withdrawal amount and payout number." });
    const limits = await pool.query(
      "SELECT minimum_withdrawal_bdt FROM money_request_settings WHERE id=TRUE LIMIT 1"
    );
    const minimum = Number(limits.rows[0]?.minimum_withdrawal_bdt || 100);
    if (parsed.data.amount < minimum) {
      return res.status(400).json({ error: "Minimum withdrawal is ৳" + minimum + "." });
    }
    try {
      const request = await submitWithdrawal(pool, {
        userId: req.user.id,
        method: parsed.data.method,
        amountMinor: String(parsed.data.amount * 100),
        accountNumber: parsed.data.accountNumber,
        minimumWithdrawalMinor: String(minimum * 100)
      });
      return res.status(201).json({ request, message: "Withdrawal request submitted for admin review." });
    } catch (error) {
      return sendMoneyError(error, res);
    }
  }));

  app.post("/api/admin/money-requests/:id/review", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const parsed = z.object({
      decision: z.enum(["approved", "rejected"]),
      note: z.string().trim().max(500).optional()
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Choose approve or reject." });
    try {
      const result = await reviewMoneyRequest(pool, {
        requestId: req.params.id,
        decision: parsed.data.decision,
        reviewedBy: req.user.id,
        note: parsed.data.note || null
      });
      return res.json({ ok: true, status: result.status });
    } catch (error) {
      return sendMoneyError(error, res);
    }
  }));
}

module.exports = { registerMysqlMoneyRoutes, asyncRoute, sendMoneyError };
