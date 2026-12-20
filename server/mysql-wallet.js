"use strict";

const { randomUUID } = require("node:crypto");

// Transaction-scoped MySQL balance primitives. Call only inside an existing
// InnoDB transaction; callers remain responsible for BEGIN/COMMIT/ROLLBACK.
const ACCOUNT_TABLES = Object.freeze({
  wallet: "wallet_accounts",
  commission: "commission_accounts"
});

async function lockBalanceAccount(client, accountType, userId, includeUsd = false) {
  const table = ACCOUNT_TABLES[accountType];
  if (!table) throw new TypeError("Unsupported balance account type.");
  const columns = accountType === "commission"
    ? (includeUsd ? "balance_minor,balance_usd_minor" : "balance_minor")
    : (includeUsd
      ? "balance_minor,balance_usd_minor,total_spent_minor,total_spent_usd_minor"
      : "balance_minor,total_spent_minor");
  const result = await client.query(
    `SELECT ${columns} FROM ${table} WHERE user_id=? LIMIT 1 FOR UPDATE`,
    [userId]
  );
  return result.rows[0] || null;
}

async function readCurrencyStateForUpdate(client) {
  const result = await client.query(
    "SELECT migration_state,usd_to_bdt_rate FROM platform_currency_settings WHERE id=TRUE LIMIT 1 FOR SHARE"
  );
  if (!result.rowCount) throw new Error("Platform currency settings are missing.");
  return result.rows[0];
}

async function applyBalanceDelta(client, {
  accountType,
  userId,
  balanceDeltaMinor,
  spentDeltaMinor = "0",
  usdBalanceDeltaMinor = null,
  usdSpentDeltaMinor = null
}) {
  const table = ACCOUNT_TABLES[accountType];
  if (!table) throw new TypeError("Unsupported balance account type.");
  const hasUsd = usdBalanceDeltaMinor !== null || usdSpentDeltaMinor !== null;
  if (hasUsd && usdBalanceDeltaMinor === null) {
    throw new TypeError("USD balance delta is required.");
  }
  if (accountType === "commission" && (String(spentDeltaMinor) !== "0" || usdSpentDeltaMinor !== null)) {
    throw new TypeError("Commission accounts do not track spent totals.");
  }
  if (accountType === "wallet" && hasUsd && usdSpentDeltaMinor === null) {
    throw new TypeError("USD spent delta is required for wallet updates.");
  }
  let sql;
  let params;
  if (accountType === "commission") {
    sql = hasUsd
      ? `UPDATE ${table} SET balance_minor=balance_minor+?,balance_usd_minor=balance_usd_minor+?,updated_at=CURRENT_TIMESTAMP(3) WHERE user_id=? AND balance_usd_minor IS NOT NULL`
      : `UPDATE ${table} SET balance_minor=balance_minor+?,updated_at=CURRENT_TIMESTAMP(3) WHERE user_id=?`;
    params = hasUsd
      ? [String(balanceDeltaMinor), String(usdBalanceDeltaMinor), userId]
      : [String(balanceDeltaMinor), userId];
  } else {
    sql = hasUsd
      ? `UPDATE ${table} SET balance_minor=balance_minor+?,total_spent_minor=total_spent_minor+?,balance_usd_minor=balance_usd_minor+?,total_spent_usd_minor=total_spent_usd_minor+?,updated_at=CURRENT_TIMESTAMP(3) WHERE user_id=? AND balance_usd_minor IS NOT NULL`
      : `UPDATE ${table} SET balance_minor=balance_minor+?,total_spent_minor=total_spent_minor+?,updated_at=CURRENT_TIMESTAMP(3) WHERE user_id=?`;
    params = hasUsd
      ? [String(balanceDeltaMinor), String(spentDeltaMinor), String(usdBalanceDeltaMinor), String(usdSpentDeltaMinor), userId]
      : [String(balanceDeltaMinor), String(spentDeltaMinor), userId];
  }
  const result = await client.query(sql, params);
  if (result.rowCount !== 1) {
    throw new Error(hasUsd
      ? "Balance account or USD shadow balance missing; transaction must roll back."
      : "Balance account missing; transaction must roll back.");
  }
  return result.rowCount;
}

async function insertWalletLedgerEntry(client, {
  userId,
  amountMinor,
  entryType,
  referenceId = null,
  note = null,
  createdBy = null,
  amountUsdMinor = null,
  currency = "BDT",
  usdToBdtRateApplied = null
}) {
  const id = randomUUID();
  await client.query(
    "INSERT INTO wallet_ledger(id,user_id,amount_minor,entry_type,reference_id,note,created_by,amount_usd_minor,currency,usd_to_bdt_rate_applied) VALUES(?,?,?,?,?,?,?,?,?,?)",
    [id, userId, String(amountMinor), entryType, referenceId, note, createdBy,
      amountUsdMinor == null ? null : String(amountUsdMinor), currency, usdToBdtRateApplied]
  );
  return id;
}

module.exports = {
  lockBalanceAccount,
  readCurrencyStateForUpdate,
  applyBalanceDelta,
  insertWalletLedgerEntry
};
