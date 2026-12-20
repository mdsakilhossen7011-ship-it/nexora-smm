"use strict";

const { randomUUID } = require("node:crypto");

async function insertMoneyRequest(client, {
  userId,
  requestType,
  method,
  amountMinor,
  trxId = null,
  accountNumber = null,
  cryptoAmount = null,
  conversionRate = null,
  amountCurrency = "BDT",
  creditedUsdMinor = null,
  debitedUsdMinor = null,
  usdToBdtRateApplied = null
}) {
  if (!["deposit", "withdrawal"].includes(requestType)) {
    throw new TypeError("Unsupported money request type.");
  }
  const id = randomUUID();
  try {
    await client.query(
      "INSERT INTO money_requests(id,user_id,request_type,method,amount_minor,trx_id,account_number,crypto_amount,conversion_rate,amount_currency,credited_usd_minor,debited_usd_minor,usd_to_bdt_rate_applied) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [id, userId, requestType, method, String(amountMinor), trxId, accountNumber,
        cryptoAmount, conversionRate, amountCurrency,
        creditedUsdMinor == null ? null : String(creditedUsdMinor),
        debitedUsdMinor == null ? null : String(debitedUsdMinor),
        usdToBdtRateApplied]
    );
  } catch (error) {
    if (error
        && (error.code === "ER_DUP_ENTRY" || error.pgCode === "ER_DUP_ENTRY")
        && String(error.message || "").includes("money_requests_deposit_trx_unique")) {
      const duplicate = new Error("This deposit transaction ID has already been submitted.");
      duplicate.code = "DUPLICATE_DEPOSIT_TRANSACTION";
      throw duplicate;
    }
    throw error;
  }
  const result = await client.query(
    "SELECT id,status,created_at,amount_minor,amount_currency,credited_usd_minor,debited_usd_minor,usd_to_bdt_rate_applied FROM money_requests WHERE id=? LIMIT 1",
    [id]
  );
  if (!result.rowCount) throw new Error("Inserted money request could not be read back.");
  return result.rows[0];
}

async function lockPendingMoneyRequest(client, requestId) {
  const result = await client.query(
    "SELECT * FROM money_requests WHERE id=? LIMIT 1 FOR UPDATE",
    [requestId]
  );
  const request = result.rows[0] || null;
  if (request && request.status !== "pending") {
    const error = new Error("This request has already been reviewed.");
    error.code = "MONEY_REQUEST_ALREADY_REVIEWED";
    throw error;
  }
  return request;
}

async function markMoneyRequestReviewed(client, {
  requestId,
  decision,
  reviewedBy,
  note = null
}) {
  if (!["approved", "rejected"].includes(decision)) {
    throw new TypeError("Unsupported money request decision.");
  }
  const result = await client.query(
    "UPDATE money_requests SET status=?,reviewed_by=?,review_note=?,reviewed_at=CURRENT_TIMESTAMP(3) WHERE id=? AND status='pending'",
    [decision, reviewedBy, note, requestId]
  );
  if (result.rowCount !== 1) {
    throw new Error("Money request review conflict; transaction must roll back.");
  }
  return result.rowCount;
}

module.exports = {
  insertMoneyRequest,
  lockPendingMoneyRequest,
  markMoneyRequestReviewed
};
