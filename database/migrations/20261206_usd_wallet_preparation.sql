-- NEXORA USD wallet conversion — preparation only.
-- Safe/additive: this migration DOES NOT convert balances, change live prices,
-- change API response currencies, or alter existing BDT ledger/order records.
-- Run only after a fresh Neon backup and a reviewed application cutover plan.

BEGIN;

CREATE TABLE IF NOT EXISTS platform_currency_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id = TRUE),
  wallet_currency CHAR(3) NOT NULL DEFAULT 'BDT' CHECK (wallet_currency IN ('BDT','USD')),
  target_currency CHAR(3) NOT NULL DEFAULT 'USD' CHECK (target_currency = 'USD'),
  usd_to_bdt_rate NUMERIC(12,4) NOT NULL DEFAULT 128.0000 CHECK (usd_to_bdt_rate BETWEEN 1 AND 10000),
  migration_state VARCHAR(16) NOT NULL DEFAULT 'prepared'
    CHECK (migration_state IN ('prepared','dual_write','usd_live','rolled_back')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL
);

INSERT INTO platform_currency_settings
  (id, wallet_currency, target_currency, usd_to_bdt_rate, migration_state)
SELECT TRUE, 'BDT', 'USD', usd_to_bdt_rate, 'prepared'
FROM currency_settings WHERE id = TRUE
ON CONFLICT (id) DO NOTHING;

-- USD shadow balances. Existing BDT values remain untouched until an explicit,
-- separately reviewed one-time conversion transaction.
ALTER TABLE wallet_accounts
  ADD COLUMN IF NOT EXISTS balance_usd_minor BIGINT
    CHECK (balance_usd_minor IS NULL OR balance_usd_minor >= 0),
  ADD COLUMN IF NOT EXISTS total_spent_usd_minor BIGINT
    CHECK (total_spent_usd_minor IS NULL OR total_spent_usd_minor >= 0),
  ADD COLUMN IF NOT EXISTS usd_conversion_batch UUID;

ALTER TABLE commission_accounts
  ADD COLUMN IF NOT EXISTS balance_usd_minor BIGINT
    CHECK (balance_usd_minor IS NULL OR balance_usd_minor >= 0),
  ADD COLUMN IF NOT EXISTS usd_conversion_batch UUID;

-- Preserve historical BDT ledger amounts and add an independent USD amount.
ALTER TABLE wallet_ledger
  ADD COLUMN IF NOT EXISTS amount_usd_minor BIGINT,
  ADD COLUMN IF NOT EXISTS currency CHAR(3) NOT NULL DEFAULT 'BDT'
    CHECK (currency IN ('BDT','USD')),
  ADD COLUMN IF NOT EXISTS usd_to_bdt_rate_applied NUMERIC(12,4),
  ADD COLUMN IF NOT EXISTS usd_conversion_batch UUID;

-- Service catalogue prices/costs gain explicit USD shadows. Existing supplier
-- currencies must be classified before any automatic price conversion.
ALTER TABLE services
  ADD COLUMN IF NOT EXISTS price_usd_minor BIGINT
    CHECK (price_usd_minor IS NULL OR price_usd_minor >= 0),
  ADD COLUMN IF NOT EXISTS cost_usd_minor BIGINT
    CHECK (cost_usd_minor IS NULL OR cost_usd_minor >= 0),
  ADD COLUMN IF NOT EXISTS selling_currency CHAR(3) NOT NULL DEFAULT 'BDT'
    CHECK (selling_currency IN ('BDT','USD')),
  ADD COLUMN IF NOT EXISTS supplier_cost_currency CHAR(3)
    CHECK (supplier_cost_currency IS NULL OR supplier_cost_currency IN ('BDT','USD'));

-- Classify known supplier currencies from their existing provider identifiers.
-- FF Reseller catalogue costs are stored in BDT; SMMCoder supplier rates are USD.
-- Unknown providers deliberately remain NULL and block conversion until reviewed.
UPDATE services
SET supplier_cost_currency = CASE
  WHEN provider_service_id LIKE 'ffreseller:%' OR category = 'free_fire' THEN 'BDT'
  WHEN provider_service_id LIKE 'smmcoder:%' THEN 'USD'
  ELSE supplier_cost_currency
END
WHERE supplier_cost_currency IS NULL
  AND (provider_service_id LIKE 'ffreseller:%' OR provider_service_id LIKE 'smmcoder:%' OR category = 'free_fire');

-- Historical orders keep charge_minor as the original BDT amount.
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS charge_usd_minor BIGINT
    CHECK (charge_usd_minor IS NULL OR charge_usd_minor >= 0),
  ADD COLUMN IF NOT EXISTS charge_currency CHAR(3) NOT NULL DEFAULT 'BDT'
    CHECK (charge_currency IN ('BDT','USD')),
  ADD COLUMN IF NOT EXISTS usd_to_bdt_rate_applied NUMERIC(12,4),
  ADD COLUMN IF NOT EXISTS usd_conversion_batch UUID;

-- Deposit/withdrawal requests retain their original amount_minor. New fields
-- distinguish the BDT amount received/paid from the USD wallet credit/debit.
ALTER TABLE money_requests
  ADD COLUMN IF NOT EXISTS amount_currency CHAR(3) NOT NULL DEFAULT 'BDT'
    CHECK (amount_currency IN ('BDT','USD')),
  ADD COLUMN IF NOT EXISTS credited_usd_minor BIGINT
    CHECK (credited_usd_minor IS NULL OR credited_usd_minor >= 0),
  ADD COLUMN IF NOT EXISTS debited_usd_minor BIGINT
    CHECK (debited_usd_minor IS NULL OR debited_usd_minor >= 0),
  ADD COLUMN IF NOT EXISTS usd_to_bdt_rate_applied NUMERIC(12,4);

CREATE TABLE IF NOT EXISTS currency_conversion_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversion_key VARCHAR(80) NOT NULL UNIQUE,
  from_currency CHAR(3) NOT NULL CHECK (from_currency = 'BDT'),
  to_currency CHAR(3) NOT NULL CHECK (to_currency = 'USD'),
  usd_to_bdt_rate NUMERIC(12,4) NOT NULL CHECK (usd_to_bdt_rate BETWEEN 1 AND 10000),
  status VARCHAR(16) NOT NULL DEFAULT 'prepared'
    CHECK (status IN ('prepared','applied','rolled_back')),
  wallet_rows INTEGER NOT NULL DEFAULT 0,
  commission_rows INTEGER NOT NULL DEFAULT 0,
  service_rows INTEGER NOT NULL DEFAULT 0,
  order_rows INTEGER NOT NULL DEFAULT 0,
  ledger_rows INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL
);

COMMIT;

-- Track historical deposit/withdrawal request snapshots converted by the one-time batch.
ALTER TABLE currency_conversion_batches
  ADD COLUMN IF NOT EXISTS money_request_rows INTEGER NOT NULL DEFAULT 0;
