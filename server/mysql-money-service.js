"use strict";

const { randomUUID } = require("node:crypto");
const { initializeUserFinancialAccounts } = require("./mysql-auth");
const { bdtMinorToUsdMinor } = require("./currency");
const {
  lockBalanceAccount,
  readCurrencyStateForUpdate,
  applyBalanceDelta,
  insertWalletLedgerEntry
} = require("./mysql-wallet");
const {
  insertMoneyRequest,
  lockPendingMoneyRequest,
  markMoneyRequestReviewed
} = require("./mysql-money-requests");

function toBigInt(value, label) {
  try { return BigInt(value); }
  catch { throw new Error("Invalid " + label + " minor-unit amount."); }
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

// Store a validated deposit request without crediting the wallet. The wallet is
// credited only by an approved admin review.
async function submitDeposit(pool, {
  userId, method, amountMinor, trxId, accountNumber,
  cryptoAmount = null, conversionRate = null,
  minimumDepositMinor, maximumDepositMinor = "5000000"
}) {
  const amount = toBigInt(amountMinor, "deposit");
  if (amount <= 0n
      || amount < toBigInt(minimumDepositMinor, "minimum deposit")
      || amount > toBigInt(maximumDepositMinor, "maximum deposit")) {
    const error = new Error("Deposit amount is outside the configured limits.");
    error.code = "DEPOSIT_OUTSIDE_LIMITS";
    throw error;
  }
  return inTransaction(pool, async client => {
    const currency = await readCurrencyStateForUpdate(client);
    const dualWrite = currency.migration_state === "dual_write";
    const rate = dualWrite ? Number(currency.usd_to_bdt_rate) : null;
    if (dualWrite && (!Number.isFinite(rate) || rate <= 0)) {
      throw new Error("Invalid platform USD conversion rate; deposit blocked.");
    }
    const usdAmount = dualWrite ? bdtMinorToUsdMinor(amount, rate) : null;
    return insertMoneyRequest(client, {
      userId, requestType: "deposit", method, amountMinor: amount.toString(),
      trxId, accountNumber, cryptoAmount, conversionRate,
      amountCurrency: "BDT", creditedUsdMinor: usdAmount?.toString() ?? null,
      usdToBdtRateApplied: rate
    });
  });
}

// Match the existing PostgreSQL behavior: commission balances are reserved only
// in dual-write USD mode. In legacy BDT mode the request is recorded without a debit.
async function submitWithdrawal(pool, {
  userId, method, amountMinor, accountNumber, minimumWithdrawalMinor
}) {
  const amount = toBigInt(amountMinor, "withdrawal");
  if (amount <= 0n || amount < toBigInt(minimumWithdrawalMinor, "minimum withdrawal")) {
    const error = new Error("Withdrawal amount is below the configured minimum.");
    error.code = "WITHDRAWAL_BELOW_MINIMUM";
    throw error;
  }
  return inTransaction(pool, async client => {
    await initializeUserFinancialAccounts(client, userId);
    const currency = await readCurrencyStateForUpdate(client);
    const dualWrite = currency.migration_state === "dual_write";
    const rate = dualWrite ? Number(currency.usd_to_bdt_rate) : null;
    if (dualWrite && (!Number.isFinite(rate) || rate <= 0)) {
      throw new Error("Invalid platform USD conversion rate; withdrawal blocked.");
    }
    const wallet = await lockBalanceAccount(client, "commission", userId, dualWrite);
    if (!wallet) throw new Error("Commission account is missing.");
    if (toBigInt(wallet.balance_minor, "commission balance") < amount) {
      const error = new Error("Insufficient available commission balance. Wallet deposit balance cannot be withdrawn.");
      error.code = "INSUFFICIENT_COMMISSION_BALANCE";
      throw error;
    }
    const usdAmount = dualWrite ? bdtMinorToUsdMinor(amount, rate) : null;
    if (dualWrite && (wallet.balance_usd_minor == null || toBigInt(wallet.balance_usd_minor, "USD commission balance") < usdAmount)) {
      const error = new Error("USD commission balance is not initialized or is insufficient; withdrawal blocked.");
      error.code = "USD_COMMISSION_BALANCE_UNAVAILABLE";
      throw error;
    }
    const request = await insertMoneyRequest(client, {
      userId, requestType: "withdrawal", method, amountMinor: amount.toString(),
      accountNumber, amountCurrency: "BDT", debitedUsdMinor: usdAmount?.toString() ?? null,
      usdToBdtRateApplied: rate
    });
    if (dualWrite) {
      await applyBalanceDelta(client, {
        accountType: "commission", userId, balanceDeltaMinor: (-amount).toString(),
        usdBalanceDeltaMinor: (-usdAmount).toString()
      });
    }
    return request;
  });
}

// Review and financial effects share one InnoDB transaction. A duplicate or
// concurrent review cannot apply a second credit/refund.
async function reviewMoneyRequest(pool, {
  requestId, decision, reviewedBy, note = null
}) {
  if (!["approved", "rejected"].includes(decision)) throw new TypeError("Unsupported review decision.");
  return inTransaction(pool, async client => {
    const request = await lockPendingMoneyRequest(client, requestId);
    if (!request) {
      const error = new Error("Money request not found.");
      error.code = "MONEY_REQUEST_NOT_FOUND";
      throw error;
    }
    const amount = toBigInt(request.amount_minor, "request");
    const currency = await readCurrencyStateForUpdate(client);
    const dualWrite = currency.migration_state === "dual_write";

    if (decision === "approved" && request.request_type === "deposit") {
      const usd = request.credited_usd_minor == null ? null : toBigInt(request.credited_usd_minor, "credited USD");
      if (dualWrite && (usd == null || request.usd_to_bdt_rate_applied == null)) {
        throw new Error("Missing captured USD amount/rate; deposit approval blocked.");
      }
      const account = await lockBalanceAccount(client, "wallet", request.user_id, dualWrite);
      if (!account || (dualWrite && account.balance_usd_minor == null)) {
        throw new Error("Wallet USD balance is not initialized; deposit approval blocked.");
      }
      await applyBalanceDelta(client, {
        accountType: "wallet", userId: request.user_id,
        balanceDeltaMinor: amount.toString(), spentDeltaMinor: "0",
        usdBalanceDeltaMinor: dualWrite ? usd.toString() : null,
        usdSpentDeltaMinor: dualWrite ? "0" : null
      });
      await insertWalletLedgerEntry(client, {
        userId: request.user_id, amountMinor: amount.toString(),
        entryType: "deposit", referenceId: request.id,
        note: "Verified manual deposit", createdBy: reviewedBy,
        amountUsdMinor: dualWrite ? usd.toString() : null,
        currency: dualWrite ? "USD" : "BDT",
        usdToBdtRateApplied: dualWrite ? request.usd_to_bdt_rate_applied : null
      });
    }

    if (decision === "rejected" && request.request_type === "withdrawal" && dualWrite) {
      await initializeUserFinancialAccounts(client, request.user_id);
      const usd = request.debited_usd_minor == null ? null : toBigInt(request.debited_usd_minor, "debited USD");
      if (dualWrite && (usd == null || request.usd_to_bdt_rate_applied == null)) {
        throw new Error("Missing captured withdrawal USD amount/rate; rejection refund blocked.");
      }
      const account = await lockBalanceAccount(client, "commission", request.user_id, dualWrite);
      if (!account || (dualWrite && account.balance_usd_minor == null)) {
        throw new Error("USD commission balance is not initialized; rejection refund blocked.");
      }
      await applyBalanceDelta(client, {
        accountType: "commission", userId: request.user_id,
        balanceDeltaMinor: amount.toString(),
        usdBalanceDeltaMinor: dualWrite ? usd.toString() : null
      });
    }

    await markMoneyRequestReviewed(client, { requestId, decision, reviewedBy, note });
    await client.query(
      "INSERT INTO audit_logs(id,actor_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)",
      [randomUUID(), reviewedBy, "money_request_" + decision, "money_request", request.id,
        JSON.stringify({ request_type: request.request_type, amount_minor: String(request.amount_minor) })]
    );
    return { id: request.id, status: decision };
  });
}

module.exports = { submitDeposit, submitWithdrawal, reviewMoneyRequest };
