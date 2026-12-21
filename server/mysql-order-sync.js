"use strict";

const { randomUUID } = require("node:crypto");

const { proportionalRefundMinor } = require("./currency");
const { readCurrencyStateForUpdate, insertWalletLedgerEntry } = require("./mysql-wallet");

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

async function creditOrderRefund(client, {
  userId, orderId, amountBdtMinor, amountUsdMinor = null,
  rate = null, note, actorId = null
}) {
  const amount = BigInt(amountBdtMinor);
  if (amount <= 0n) return false;
  const currency = await readCurrencyStateForUpdate(client);
  const dualWrite = currency.migration_state === "dual_write";
  const usd = amountUsdMinor == null ? null : BigInt(amountUsdMinor);
  if (dualWrite && (usd == null || rate == null || Number(rate) <= 0)) {
    throw new Error("Original order USD amount/rate missing; refund rolled back.");
  }

  const updated = dualWrite
    ? await client.query(
      "UPDATE wallet_accounts SET balance_minor=balance_minor+?,total_spent_minor=GREATEST(0,total_spent_minor-?),balance_usd_minor=balance_usd_minor+?,total_spent_usd_minor=GREATEST(0,total_spent_usd_minor-?),updated_at=CURRENT_TIMESTAMP(3) WHERE user_id=? AND balance_usd_minor IS NOT NULL",
      [amount.toString(), amount.toString(), usd.toString(), usd.toString(), userId]
    )
    : await client.query(
      "UPDATE wallet_accounts SET balance_minor=balance_minor+?,total_spent_minor=GREATEST(0,total_spent_minor-?),updated_at=CURRENT_TIMESTAMP(3) WHERE user_id=?",
      [amount.toString(), amount.toString(), userId]
    );
  if (updated.rowCount !== 1) {
    throw new Error("Wallet account or USD shadow balance missing; refund rolled back.");
  }

  await insertWalletLedgerEntry(client, {
    userId,
    amountMinor: amount.toString(),
    entryType: "refund",
    referenceId: orderId,
    note,
    createdBy: actorId,
    amountUsdMinor: dualWrite ? usd.toString() : null,
    currency: dualWrite ? "USD" : "BDT",
    usdToBdtRateApplied: dualWrite ? Number(rate) : null
  });
  return true;
}

async function refundFFResellerOrder(pool, orderId, userId, note) {
  return inTransaction(pool, async client => {
    const found = await client.query(
      "SELECT status,charge_minor,charge_usd_minor,usd_to_bdt_rate_applied FROM orders WHERE id=? AND user_id=? LIMIT 1 FOR UPDATE",
      [orderId, userId]
    );
    if (!found.rowCount || found.rows[0].status !== "processing") return false;
    const order = found.rows[0];
    const updated = await client.query(
      "UPDATE orders SET status='refunded',updated_at=CURRENT_TIMESTAMP(3) WHERE id=? AND user_id=? AND status='processing'",
      [orderId, userId]
    );
    if (updated.rowCount !== 1) return false;
    await creditOrderRefund(client, {
      userId,
      orderId,
      amountBdtMinor: order.charge_minor,
      amountUsdMinor: order.charge_usd_minor,
      rate: order.usd_to_bdt_rate_applied,
      note: note || "Automatic refund: FF Reseller order rejected"
    });
    return true;
  });
}

async function syncSmmCoderOrder(pool, orderId, userId, smmCoderRequest, logger = console) {
  const found = await pool.query(
    "SELECT o.provider_order_id,o.status,s.provider_service_id FROM orders o JOIN services s ON s.id=o.service_id WHERE o.id=? AND o.user_id=?",
    [orderId, userId]
  );
  if (!found.rowCount || found.rows[0].status !== "processing"
      || !String(found.rows[0].provider_service_id || "").startsWith("smmcoder:")
      || !found.rows[0].provider_order_id) return;

  try {
    const data = await smmCoderRequest("status", { order: found.rows[0].provider_order_id });
    const status = String(data?.status || "").toLowerCase();
    const rawRemains = Number(data?.remains);

    if (status === "completed") {
      await pool.query(
        "UPDATE orders SET status='completed',provider_remains=0,updated_at=CURRENT_TIMESTAMP(3) WHERE id=? AND user_id=? AND status='processing'",
        [orderId, userId]
      );
      return;
    }

    if (status === "canceled" || status === "cancelled" || status === "partial") {
      await inTransaction(pool, async client => {
        const orderResult = await client.query(
          "SELECT charge_minor,charge_usd_minor,usd_to_bdt_rate_applied,quantity FROM orders WHERE id=? AND user_id=? AND status='processing' LIMIT 1 FOR UPDATE",
          [orderId, userId]
        );
        if (!orderResult.rowCount) return;
        const order = orderResult.rows[0];
        const remains = Number.isSafeInteger(rawRemains) && rawRemains >= 0
          ? Math.min(rawRemains, Number(order.quantity))
          : 0;
        const refund = proportionalRefundMinor(order.charge_minor, remains, order.quantity);
        const refundUsd = order.charge_usd_minor == null
          ? null
          : proportionalRefundMinor(order.charge_usd_minor, remains, order.quantity);
        await client.query(
          "UPDATE orders SET status='canceled',provider_remains=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=? AND status='processing'",
          [remains, orderId]
        );
        if (refund > 0n) {
          await creditOrderRefund(client, {
            userId,
            orderId,
            amountBdtMinor: refund.toString(),
            amountUsdMinor: refundUsd == null ? null : refundUsd.toString(),
            rate: order.usd_to_bdt_rate_applied,
            note: "SMMCoder cancellation/partial-delivery refund"
          });
        }
      });
      return;
    }

    if (Number.isSafeInteger(rawRemains) && rawRemains >= 0) {
      await pool.query(
        "UPDATE orders SET provider_remains=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=? AND user_id=? AND status='processing'",
        [rawRemains, orderId, userId]
      );
    }
  } catch (error) {
    logger.warn("SMMCoder order status check failed:", { orderId, message: error.message });
  }
}

async function syncFFResellerOrder(pool, orderId, userId, ffResellerRequest, ffProviderStatus, logger = console) {
  const found = await pool.query(
    "SELECT o.provider_order_id,o.status,s.provider_service_id FROM orders o JOIN services s ON s.id=o.service_id WHERE o.id=? AND o.user_id=?",
    [orderId, userId]
  );
  if (!found.rowCount || found.rows[0].status !== "processing"
      || !String(found.rows[0].provider_service_id || "").startsWith("ffreseller:")
      || String(found.rows[0].provider_service_id || "").startsWith("ffreseller:U")
      || !found.rows[0].provider_order_id) return;

  let data;
  try {
    data = await ffResellerRequest("/api/resaleorder/status?order_id=" + encodeURIComponent(found.rows[0].provider_order_id));
  } catch (error) {
    logger.error("FF Reseller status lookup failed:", {
      orderId, message: error.message, status: error.status || null
    });
    return;
  }

  const state = ffProviderStatus(data);
  if (state === "failed") {
    await refundFFResellerOrder(pool, orderId, userId, "Automatic refund: FF Reseller order failed");
    return;
  }
  if (state === "completed") {
    await inTransaction(pool, async client => {
      const locked = await client.query(
        "SELECT id FROM orders WHERE id=? AND user_id=? LIMIT 1 FOR UPDATE",
        [orderId, userId]
      );
      if (!locked.rowCount) return;
      const recent = await client.query(
        "SELECT id FROM ff_reseller_webhook_events WHERE order_id=? AND status='completed' AND created_at>CURRENT_TIMESTAMP(3)-INTERVAL 1 DAY LIMIT 1",
        [orderId]
      );
      if (!recent.rowCount) {
        await client.query(
          "INSERT INTO ff_reseller_webhook_events(id,order_id,provider_order_id,status,payload) VALUES(?,?,?,'completed',?)",
          [randomUUID(), orderId, found.rows[0].provider_order_id, JSON.stringify({ source: "supplier_status_api" })]
        );
      }
    });
    logger.info("FF Reseller supplier reports completed; awaiting customer confirmation:", { orderId });
    return;
  }

  const statusKeys = [];
  const scan = [data];
  const seen = new Set();
  while (scan.length && seen.size < 100) {
    const value = scan.shift();
    if (!value || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) {
      scan.push(...value);
      continue;
    }
    for (const [key, child] of Object.entries(value)) {
      if (/status/i.test(key) && typeof child !== "object") statusKeys.push([key, String(child).slice(0, 80)]);
      else if (child && typeof child === "object") scan.push(child);
    }
  }
  logger.warn("FF Reseller status remains processing:", { orderId, responseStatusFields: statusKeys });
}

module.exports = {
  creditOrderRefund,
  refundFFResellerOrder,
  syncSmmCoderOrder,
  syncFFResellerOrder
};
