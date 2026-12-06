-- Idempotent referral commission ledger for USD dual-write rollout.
BEGIN;
CREATE TABLE IF NOT EXISTS referral_commission_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL UNIQUE REFERENCES orders(id) ON DELETE RESTRICT,
  referrer_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  referred_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount_bdt_minor BIGINT NOT NULL CHECK (amount_bdt_minor >= 0),
  amount_usd_minor BIGINT CHECK (amount_usd_minor IS NULL OR amount_usd_minor >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'BDT' CHECK (currency IN ('BDT','USD')),
  usd_to_bdt_rate_applied NUMERIC(12,4),
  commission_percent NUMERIC(5,2) NOT NULL CHECK (commission_percent BETWEEN 0 AND 50),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS referral_commission_referrer_date_idx
  ON referral_commission_ledger(referrer_user_id,created_at DESC);
COMMIT;
