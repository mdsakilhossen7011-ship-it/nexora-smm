"use strict";
const RATE_SCALE = 10000;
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
module.exports = { bdtMinorToUsdMinor, usdMinorToBdtMinor, rateToScaled };
