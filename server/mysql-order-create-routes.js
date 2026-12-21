"use strict";

const { randomUUID } = require("node:crypto");
const { z } = require("zod");
const { bdtMinorToUsdMinor, usdMinorToBdtMinor } = require("./currency");
const { readCurrencyStateForUpdate, lockBalanceAccount, applyBalanceDelta, insertWalletLedgerEntry } = require("./mysql-wallet");
const { creditOrderRefund, refundFFResellerOrder } = require("./mysql-order-sync");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

async function inTransaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.begin();
    const result = await work(client);
    await client.commit();
    return result;
  } catch (error) {
    try { await client.rollback(); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

async function refundSmmCoderOrder(pool, orderId, userId, note) {
  return inTransaction(pool, async client => {
    const found = await client.query(
      "SELECT status,charge_minor,charge_usd_minor,usd_to_bdt_rate_applied FROM orders WHERE id=? AND user_id=? LIMIT 1 FOR UPDATE",
      [orderId, userId]
    );
    if (!found.rowCount || found.rows[0].status !== "processing") return false;
    const order = found.rows[0];
    const changed = await client.query(
      "UPDATE orders SET status='refunded',updated_at=CURRENT_TIMESTAMP(3) WHERE id=? AND user_id=? AND status='processing'",
      [orderId, userId]
    );
    if (changed.rowCount !== 1) return false;
    await creditOrderRefund(client, {
      userId,
      orderId,
      amountBdtMinor: order.charge_minor,
      amountUsdMinor: order.charge_usd_minor,
      rate: order.usd_to_bdt_rate_applied,
      note: note || "Automatic refund: SMMCoder rejected order"
    });
    return true;
  });
}

function ffWebhookToken(orderId, createToken) {
  if (typeof createToken !== "function") throw new TypeError("FF Reseller webhook token helper is required.");
  return createToken(orderId);
}

function registerMysqlOrderCreateRoutes(app, dependencies = {}) {
  const {
    pool, requireAuth, smmCoderRequest, ffResellerRequest, checkFFResellerUid,
    ffProviderStatus, createFFWebhookToken, logger = console
  } = dependencies;

  if (!app || !pool || typeof pool.query !== "function" || typeof requireAuth !== "function") {
    throw new TypeError("MySQL order creation requires app, pool and requireAuth.");
  }
  if (typeof smmCoderRequest !== "function" || typeof ffResellerRequest !== "function"
      || typeof checkFFResellerUid !== "function" || typeof ffProviderStatus !== "function"
      || typeof createFFWebhookToken !== "function") {
    throw new TypeError("MySQL order creation requires both supplier clients and FF webhook helpers.");
  }

  const createOrder = asyncRoute(async (req, res) => {
    const parsed = z.object({
      serviceId: z.string().uuid(),
      requestId: z.string().uuid().optional(),
      target: z.string().trim().max(500).optional().default(""),
      quantity: z.number().int().positive()
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid order details." });

    const preflight = await pool.query(
      "SELECT category,provider_service_id FROM services WHERE id=? AND enabled=TRUE",
      [parsed.data.serviceId]
    );
    const preflightProvider = String(preflight.rows[0]?.provider_service_id || "");
    if (preflight.rows[0]?.category === "free_fire" && preflightProvider.startsWith("ffreseller:")
        && !preflightProvider.startsWith("ffreseller:U")) {
      try {
        await checkFFResellerUid(parsed.data.target);
      } catch (error) {
        if (error.invalidUid) return res.status(400).json({ error: "Invalid Free Fire UID. Check the UID and try again." });
        return res.status(error.status === 503 ? 503 : 502).json({
          error: "Free Fire UID could not be verified. No balance was deducted. Please try again."
        });
      }
    }

    const orderId = parsed.data.requestId || randomUUID();
    let orderRow = null;
    let ffContext = null;
    let smmContext = null;

    try {
      const result = await inTransaction(pool, async client => {
        const prior = await client.query(
          "SELECT id,status,charge_minor,created_at FROM orders WHERE id=? AND user_id=? LIMIT 1",
          [orderId, req.user.id]
        );
        if (prior.rowCount) return { duplicate: true, order: prior.rows[0] };

        const serviceResult = await client.query(
          "SELECT * FROM services WHERE id=? AND enabled=TRUE LIMIT 1 FOR UPDATE",
          [parsed.data.serviceId]
        );
        if (!serviceResult.rowCount) return { response: [404, { error: "Service unavailable." }] };

        const service = serviceResult.rows[0];
        const quantity = parsed.data.quantity;
        const isFF = service.category === "free_fire";
        const providerId = String(service.provider_service_id || "");
        const isSmmCoder = !isFF && providerId.startsWith("smmcoder:");
        const isFFReseller = isFF && providerId.startsWith("ffreseller:");

        if (isFF && !isFFReseller) {
          return { response: [503, { error: "This Free Fire service has no verified FF Reseller supplier route. No balance was deducted." }] };
        }

        if (!isFF && parsed.data.target.trim().length < 2) return { response: [400, { error: "Enter a valid target for this service." }] };
        if (!isFF && !isSmmCoder) return { response: [503, { error: "This service has no verified supplier route. No balance was deducted." }] };
        if (isSmmCoder && !process.env.SMM_PROVIDER_API_KEY) return { response: [503, { error: "SMMCoder API key is not configured. No balance was deducted." }] };
        if (isFFReseller && process.env.FF_RESELLER_ORDERS_ENABLED !== "true") return { response: [503, { error: "FF Reseller orders are not enabled yet. No balance was deducted." }] };
        if (isFFReseller && !process.env.FF_RESELLER_API_KEY) return { response: [503, { error: "FF Reseller API key is not configured. No balance was deducted." }] };
        if (!isFFReseller && !isSmmCoder && process.env.ORDER_FULFILMENT_ENABLED !== "true") return { response: [503, { error: "Ordering is temporarily disabled until a verified supplier fulfilment workflow is configured. No balance was deducted." }] };

        const isVoucher = isFFReseller && providerId.startsWith("ffreseller:U");
        if (isFFReseller && BigInt(service.price_per_1000_minor) <= BigInt(service.cost_per_1000_minor || 0)) {
          return { response: [400, { error: "Admin must set a customer selling price above the supplier cost before this package can be ordered. No balance was deducted." }] };
        }
        if (isVoucher) return { response: [503, { error: "UniPin voucher ordering is temporarily unavailable until supplier order tracking and secure code delivery are verified. No balance was deducted." }] };
        if (isFFReseller && !/^[0-9]{6,12}$/.test(parsed.data.target)) return { response: [400, { error: "Enter a valid 6–12 digit Free Fire Player UID." }] };
        if (!isFFReseller && isFF && !/^[0-9]{5,12}$/.test(parsed.data.target)) return { response: [400, { error: "Enter a valid 5–12 digit Free Fire Player UID." }] };
        if (isFF
          ? (quantity < Number(service.min_quantity) || quantity % Number(service.min_quantity) !== 0 || quantity > Number(service.min_quantity) * 10)
          : (quantity < Number(service.min_quantity) || quantity > Number(service.max_quantity))) {
          return { response: [400, { error: "Quantity is outside the service limits." }] };
        }

        const packageCount = isFF ? Math.floor(quantity / Number(service.min_quantity)) : quantity;
        const currencyResult = await readCurrencyStateForUpdate(client);
        const dualWrite = currencyResult.migration_state === "dual_write";
        const appliedRate = dualWrite ? Number(currencyResult.usd_to_bdt_rate) : null;
        let charge;
        let chargeUsd = null;
        if (dualWrite && !isFF) {
          if (service.price_usd_minor == null || BigInt(service.price_usd_minor) <= 0n) {
            return { response: [409, { error: "This service has no valid USD selling price. No balance was deducted." }] };
          }
          chargeUsd = (BigInt(service.price_usd_minor) * BigInt(quantity) + 999n) / 1000n;
          charge = usdMinorToBdtMinor(chargeUsd, appliedRate);
        } else {
          charge = BigInt(service.price_per_1000_minor) * BigInt(quantity) / 1000n;
          if (isFF) charge = charge / 100n * 100n;
          chargeUsd = dualWrite ? bdtMinorToUsdMinor(charge, appliedRate) : null;
        }
        if (charge <= 0n) {
          return { response: [400, { error: "This service price is invalid. No balance was deducted." }] };
        }

        const wallet = await lockBalanceAccount(client, "wallet", req.user.id, dualWrite);
        if (!wallet || BigInt(wallet.balance_minor) < charge
            || (dualWrite && (wallet.balance_usd_minor == null || BigInt(wallet.balance_usd_minor) < chargeUsd))) {
          return { response: [400, { error: "Insufficient wallet balance." }] };
        }

        await client.query(
          "INSERT INTO orders(id,user_id,service_id,target,quantity,charge_minor,charge_usd_minor,charge_currency,usd_to_bdt_rate_applied,status,provider_order_id) VALUES(?,?,?,?,?,?,?,?,?,'processing',?)",
          [orderId, req.user.id, service.id, isVoucher ? "UNIPIN VOUCHER" : parsed.data.target,
            quantity, charge.toString(), chargeUsd == null ? null : chargeUsd.toString(),
            dualWrite ? "USD" : "BDT", appliedRate, isFFReseller ? orderId : null]
        );

        await applyBalanceDelta(client, {
          accountType: "wallet",
          userId: req.user.id,
          balanceDeltaMinor: (-charge).toString(),
          spentDeltaMinor: charge.toString(),
          usdBalanceDeltaMinor: dualWrite ? (-chargeUsd).toString() : null,
          usdSpentDeltaMinor: dualWrite ? chargeUsd.toString() : null
        });
        await insertWalletLedgerEntry(client, {
          userId: req.user.id,
          amountMinor: (-charge).toString(),
          entryType: "order_charge",
          referenceId: orderId,
          note: "Order charge",
          amountUsdMinor: dualWrite ? (-chargeUsd).toString() : null,
          currency: dualWrite ? "USD" : "BDT",
          usdToBdtRateApplied: appliedRate
        });
        await client.query(
          "INSERT INTO audit_logs(id,actor_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)",
          [randomUUID(), req.user.id, isFFReseller ? "ff_reseller_order_queued" : "order_submitted",
            "order", orderId, JSON.stringify({
              provider: isFFReseller ? "FF_RESELLER" : null,
              tag: isFFReseller ? providerId.slice("ffreseller:".length) : null,
              isVoucher, requestId: orderId
            })]
        );
        const inserted = await client.query(
          "SELECT id,status,charge_minor,created_at FROM orders WHERE id=?",
          [orderId]
        );
        return {
          order: inserted.rows[0],
          ffContext: isFFReseller ? { tag: providerId.slice("ffreseller:".length), isVoucher, packageCount, target: parsed.data.target } : null,
          smmContext: isSmmCoder ? { serviceId: providerId.slice("smmcoder:".length), target: parsed.data.target, quantity } : null
        };
      });
      if (result.response) return res.status(result.response[0]).json(result.response[1]);
      if (result.duplicate) return res.status(200).json({
        order: result.order,
        message: "This order request was already received. It will not be submitted again.",
        duplicate: true
      });
      orderRow = result.order;
      ffContext = result.ffContext;
      smmContext = result.smmContext;
    } catch (error) {
      if (error.code === "ER_DUP_ENTRY" || error.code === "23505") {
        const existing = await pool.query("SELECT id,status,charge_minor,created_at FROM orders WHERE id=? AND user_id=? LIMIT 1", [orderId, req.user.id]);
        if (existing.rowCount) return res.status(200).json({
          order: existing.rows[0],
          message: "This order request was already received. It will not be submitted again.",
          duplicate: true
        });
        return res.status(409).json({ error: "This order request ID is already in use." });
      }
      throw error;
    }

    if (smmContext) {
      try {
        const providerData = await smmCoderRequest("add", {
          service: smmContext.serviceId, link: smmContext.target, quantity: smmContext.quantity
        });
        const providerOrderId = String(providerData?.order ?? "").trim();
        if (!/^\d+$/.test(providerOrderId)) {
          throw Object.assign(new Error("SMMCoder did not return a valid order ID. Order is held for admin verification."), { uncertain: true });
        }
        await pool.query(
          "UPDATE orders SET provider_order_id=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=? AND user_id=?",
          [providerOrderId, orderId, req.user.id]
        );
        orderRow = (await pool.query("SELECT id,status,charge_minor,created_at FROM orders WHERE id=?", [orderId])).rows[0];
        return res.status(201).json({ order: orderRow, message: "Order accepted by SMMCoder and queued for delivery.", providerOrderId });
      } catch (error) {
        const providerError = String(error.message || "Unknown SMMCoder error").slice(0, 500);
        await pool.query("UPDATE orders SET provider_error=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=? AND user_id=?", [providerError, orderId, req.user.id]);
        if (error.providerRejected) {
          await refundSmmCoderOrder(pool, orderId, req.user.id, "Automatic refund: SMMCoder rejected order — " + providerError);
          const refunded = (await pool.query("SELECT id,status,charge_minor,created_at FROM orders WHERE id=?", [orderId])).rows[0];
          return res.status(502).json({ order: refunded, error: providerError, refunded: true });
        }
        const refreshed = (await pool.query("SELECT id,status,charge_minor,created_at FROM orders WHERE id=?", [orderId])).rows[0];
        return res.status(201).json({
          order: refreshed,
          message: "SMMCoder response was uncertain. Order is held for status checking; do not submit it again.",
          providerPending: true
        });
      }
    }

    if (ffContext) {
      try {
        const providerData = ffContext.isVoucher
          ? await ffResellerRequest("/api/resaleorder/bulk", { items: [{ tag_line: ffContext.tag, quantity: ffContext.packageCount }] })
          : await ffResellerRequest("/api/resaleorder", {
            account_info: { player_id: ffContext.target },
            selectedPackage: { id: 1, tag_line: ffContext.tag },
            quantity: ffContext.packageCount,
            order_id: orderId,
            url: (process.env.APP_ORIGIN || "https://nexora-smm.onrender.com").split(",")[0].replace(/\/+$/, "")
              + "/api/webhooks/ff-reseller?token=" + ffWebhookToken(orderId, createFFWebhookToken)
          });
        const state = ffProviderStatus(providerData);
        const message = String(typeof providerData === "string" ? providerData : (providerData?.message || providerData?.error || ""));
        if (providerData?.success === false || providerData?.data?.success === false || state === "failed"
            || /insufficient balance|stock is not available|package not found|unauthorized|validation error/i.test(message)) {
          await refundFFResellerOrder(pool, orderId, req.user.id, "Automatic refund: " + (message || "FF Reseller rejected order"));
          const refreshed = (await pool.query("SELECT id,status,charge_minor,created_at FROM orders WHERE id=?", [orderId])).rows[0];
          return res.status(502).json({ order: refreshed, error: message || "FF Reseller rejected this order. Your wallet was refunded.", refunded: true });
        }
        const voucherPayload = ffContext.isVoucher
          ? (Array.isArray(providerData?.codes) ? providerData.codes.join("\\n") : String(providerData?.content || ""))
          : "";
        const shouldComplete = (ffContext.isVoucher && Boolean(voucherPayload)) || state === "completed";
        if (shouldComplete) {
          await inTransaction(pool, async client => {
            await client.query(
              "UPDATE orders SET target=CASE WHEN ? IS NULL THEN target ELSE ? END,status='completed',updated_at=CURRENT_TIMESTAMP(3) WHERE id=? AND status='processing'",
              [voucherPayload || null, voucherPayload ? "UNIPIN CODE: " + voucherPayload : null, orderId]
            );
          });
        }
        orderRow = (await pool.query("SELECT id,status,charge_minor,created_at FROM orders WHERE id=?", [orderId])).rows[0];
        return res.status(201).json({
          order: orderRow,
          message: orderRow.status === "completed"
            ? "Order completed successfully."
            : "Order accepted for processing. If supplier confirmation is delayed, do not place it again.",
          providerStatus: orderRow.status,
          providerResult: providerData?.codes || providerData?.content || undefined
        });
      } catch (error) {
        if (error.providerRejected) {
          await refundFFResellerOrder(pool, orderId, req.user.id, "Automatic refund: " + error.message);
          const refunded = (await pool.query("SELECT id,status,charge_minor,created_at FROM orders WHERE id=?", [orderId])).rows[0];
          return res.status(502).json({ order: refunded, error: error.message, refunded: true });
        }
        const refreshed = (await pool.query("SELECT id,status,charge_minor,created_at FROM orders WHERE id=?", [orderId])).rows[0];
        return res.status(201).json({
          order: refreshed,
          message: error.uncertain
            ? "Supplier response timed out or was unavailable. Order is held for status checking; do not submit it again."
            : "Order is held for admin verification. Do not submit it again.",
          providerPending: true
        });
      }
    }

    return res.status(201).json({ order: orderRow, message: "Order submitted." });
  });

  app.post("/api/orders", requireAuth, createOrder);
  return { routesRegistered: true, createOrder };
}

module.exports = { registerMysqlOrderCreateRoutes, refundSmmCoderOrder };
