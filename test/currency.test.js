"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { bdtMinorToUsdMinor, usdMinorToBdtMinor, rateToScaled, referralCommissionMinor, proportionalRefundMinor } = require("../server/currency");
test("৳128.00 converts to exactly $1.00 at rate 128",()=>assert.equal(bdtMinorToUsdMinor(12800,128),100n));
test("৳1.00 converts to $0.01 at rate 128 with nearest-cent rounding",()=>assert.equal(bdtMinorToUsdMinor(100,128),1n));
test("$1.00 converts to ৳128.00 at rate 128",()=>assert.equal(usdMinorToBdtMinor(100,128),12800n));
test("fractional rates are captured to four decimal places",()=>assert.equal(rateToScaled(128.125),1281250n));
test("zero/negative amounts and invalid rates are rejected",()=>{assert.throws(()=>bdtMinorToUsdMinor(-1,128));assert.throws(()=>usdMinorToBdtMinor(-1,128));assert.throws(()=>bdtMinorToUsdMinor(100,0));});
test("large amounts use integer arithmetic without floating point balance math",()=>assert.equal(bdtMinorToUsdMinor("128000000000000",128),1000000000000n));
test("5 percent referral commission is calculated in exact minor units",()=>assert.equal(referralCommissionMinor(10001,5),500n));
test("referral commission rounds half up to the nearest minor unit",()=>assert.equal(referralCommissionMinor(1,50),1n));
test("referral commission rejects negative amounts and rates above 50 percent",()=>{assert.throws(()=>referralCommissionMinor(-1,5));assert.throws(()=>referralCommissionMinor(100,51));});

test("BDT to USD conversion rounds exact half-cent values upward",()=>{
  assert.equal(bdtMinorToUsdMinor(64,128),1n);
  assert.equal(bdtMinorToUsdMinor(63,128),0n);
});
test("USD to BDT conversion uses exact integer rate scaling",()=>{
  assert.equal(usdMinorToBdtMinor(1,3),3n);
  assert.equal(usdMinorToBdtMinor(100,128),12800n);
});
test("conversion preserves zero and never returns a negative amount",()=>{
  assert.equal(bdtMinorToUsdMinor(0,128),0n);
  assert.equal(usdMinorToBdtMinor(0,128),0n);
  for(let amount=1n;amount<=10000n;amount+=137n){
    assert.ok(bdtMinorToUsdMinor(amount,128)>=0n);
    assert.ok(usdMinorToBdtMinor(amount,128)>=0n);
  }
});
test("large USD amounts convert without Number precision loss",()=>{
  assert.equal(usdMinorToBdtMinor("100000000000000000",128),12800000000000000000n);
});

test("partial refunds use exact integer arithmetic for large order amounts",()=>{
  assert.equal(proportionalRefundMinor("9007199254740993",1,3),3002399751580331n);
  assert.equal(proportionalRefundMinor("10001",1,3),3333n);
  assert.equal(proportionalRefundMinor("10001",3,3),10001n);
});
test("partial refund rejects invalid quantities and negative amounts",()=>{
  assert.throws(()=>proportionalRefundMinor(-1,1,2));
  assert.throws(()=>proportionalRefundMinor(100,0,0));
  assert.throws(()=>proportionalRefundMinor(100,3,2));
});
