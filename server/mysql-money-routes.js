"use strict";

const { z } = require("zod");
const {
  submitDeposit,
  submitWithdrawal,
  reviewMoneyRequest
} = require("./mysql-money-service");

const DEPOSIT_METHODS = ["bkash", "nagad", "usdt_bep20", "binance_pay"];
const WITHDRAWAL_METHODS = ["bkash", "nagad", "rocket", "upay"];
const MOBILE_NUMBER = /^(?:\\+?88)?01[3-9]\\d{8}$/;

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
      if (!/^\\d+(?:\\.\\d{1,6})?$/.test(String(d.amount))) {
        return res.status(400).json({ error: "Enter USDT up to 6 decimal places." });
      }
      cryptoAmount = d.amount;
      conversionRate = Number(cfg.usdt_bdt_rate);
      bdt = Math.round(cryptoAmount * conversionRate * 100) / 100;
    }

    const limits = await pool.query(
      "SELECT minimum_deposit_bdt FROM money_request_settings WHERE id=TRUE LIMIT 1"
    );
    const minimum = Number(limits.rows[0]?.minimum_deposit_bdt || 100);
    if (!Number.isFinite(bdt) || bdt < minimum || bdt > 50000) {
      return res.status(400).json({ error: "Converted deposit must be between ৳" + minimum + " and ৳50,000." });
    }
    if ((d.method === "bkash" || d.method === "nagad") && !MOBILE_NUMBER.test(d.accountNumber)) {
      return res.status(400).json({ error: "Enter a valid sender mobile number." });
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
