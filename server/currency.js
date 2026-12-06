"use strict";
const RATE_SCALE = 10000;
const PERCENT_SCALE = 10000;
function rateToScaled(rate) {
  if (!Number.isFinite(Number(rate)) || Number(rate) < 1 || Number(rate) > 10000) throw new RangeError("USD/BDT rate must be between 1 and 10,000.");
  return BigInt(Math.round(Number(rate) * RATE_SCALE));
}
function bdtMinorToUsdMinor(bdtMinor, rate) {
  const amount = BigInt(bdtMinor);
  if (amount < 0n) throw new RangeError("Amount cannot be negative.");
  const scaledRate = rateToScaled(rate);
  return ((amount * BigInt(RATE_SCALE) * 2n) + scaledRate) / (2n * scaledRate);
}
function usdMinorToBdtMinor(usdMinor, rate) {
  const amount = BigInt(usdMinor);
  if (amount < 0n) throw new RangeError("Amount cannot be negative.");
  const scaledRate = rateToScaled(rate);
  return ((amount * scaledRate * 2n) + BigInt(RATE_SCALE)) / (2n * BigInt(RATE_SCALE));
}
// Calculates a referral commission in the same minor-unit currency as the order.
// Percent is supplied as a decimal percentage (for example, 5 means 5%).
function referralCommissionMinor(orderAmountMinor, commissionPercent) {
  const amount = BigInt(orderAmountMinor);
  const percent = Number(commissionPercent);
  if (amount < 0n) throw new RangeError("Order amount cannot be negative.");
  if (!Number.isFinite(percent) || percent < 0 || percent > 50) throw new RangeError("Referral commission must be between 0 and 50 percent.");
  const scaledPercent = BigInt(Math.round(percent * 100));
  return (amount * scaledPercent * 2n + BigInt(PERCENT_SCALE)) / (2n * BigInt(PERCENT_SCALE));
}

// Computes a proportional refund using integer arithmetic only.
function proportionalRefundMinor(totalMinor, remainingQuantity, totalQuantity) {
  const total = BigInt(totalMinor);
  const remaining = BigInt(remainingQuantity);
  const quantity = BigInt(totalQuantity);
  if (total < 0n || remaining < 0n || quantity <= 0n || remaining > quantity) {
    throw new RangeError("Invalid proportional refund inputs.");
  }
  return (total * remaining) / quantity;
}
module.exports = { proportionalRefundMinor, bdtMinorToUsdMinor, usdMinorToBdtMinor, rateToScaled, referralCommissionMinor };
