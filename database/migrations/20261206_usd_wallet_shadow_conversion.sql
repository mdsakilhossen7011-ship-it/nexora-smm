-- NEXORA USD one-time shadow conversion.
-- This file deliberately does NOT switch the live wallet currency.
-- Prerequisites: additive preparation migration is applied, a fresh DB backup exists,
-- and the app is still BDT-only in 'prepared' state. Backfill MUST precede dual-write.
-- Run preview first. The apply function is idempotent by conversion_key and
-- refuses unsettled orders/requests or unclassified supplier costs.

BEGIN;

-- Historical ledger entries can legitimately round below one USD cent.
-- Preserve the signed BDT source amount and allow a zero-cent USD shadow.
ALTER TABLE wallet_ledger
  DROP CONSTRAINT IF EXISTS wallet_ledger_amount_usd_minor_check;

CREATE OR REPLACE FUNCTION preview_usd_wallet_conversion()
RETURNS TABLE (
  migration_state TEXT,
  usd_to_bdt_rate NUMERIC(12,4),
  wallet_rows BIGINT,
  wallet_bdt_minor NUMERIC,
  commission_rows BIGINT,
  commission_bdt_minor NUMERIC,
  service_rows BIGINT,
  unclassified_service_rows BIGINT,
  missing_usd_supplier_rate_rows BIGINT,
  zero_usd_selling_price_rows BIGINT,
  unsettled_order_rows BIGINT,
  pending_money_request_rows BIGINT,
  already_converted_wallet_rows BIGINT,
  already_converted_commission_rows BIGINT
)
LANGUAGE sql
STABLE
AS $$
  SELECT
    s.migration_state::text,
    s.usd_to_bdt_rate,
    (SELECT count(*) FROM wallet_accounts),
    (SELECT COALESCE(sum(balance_minor::numeric),0) FROM wallet_accounts),
    (SELECT count(*) FROM commission_accounts),
    (SELECT COALESCE(sum(balance_minor::numeric),0) FROM commission_accounts),
    (SELECT count(*) FROM services),
    (SELECT count(*) FROM services WHERE enabled = TRUE AND supplier_cost_currency IS NULL),
    (SELECT count(*) FROM services WHERE enabled = TRUE AND supplier_cost_currency = 'USD' AND (supplier_rate_usd_per_1000 IS NULL OR supplier_rate_usd_per_1000 <= 0)),
    (SELECT count(*) FROM services WHERE enabled = TRUE AND category <> 'free_fire' AND supplier_cost_currency = 'BDT' AND round(price_per_1000_minor::numeric / s.usd_to_bdt_rate) <= 0),
    (SELECT count(*) FROM orders WHERE status NOT IN ('completed','canceled','refunded')),
    (SELECT count(*) FROM money_requests WHERE status = 'pending'),
    (SELECT count(*) FROM wallet_accounts WHERE balance_usd_minor IS NOT NULL OR usd_conversion_batch IS NOT NULL),
    (SELECT count(*) FROM commission_accounts WHERE balance_usd_minor IS NOT NULL OR usd_conversion_batch IS NOT NULL)
  FROM platform_currency_settings s
  WHERE s.id = TRUE;
$$;

CREATE OR REPLACE FUNCTION apply_usd_wallet_shadow_conversion(
  p_conversion_key VARCHAR(80),
  p_actor UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_settings platform_currency_settings%ROWTYPE;
  v_batch UUID;
  v_wallet_rows INTEGER;
  v_commission_rows INTEGER;
  v_service_rows INTEGER;
  v_order_rows INTEGER;
  v_ledger_rows INTEGER;
  v_money_request_rows INTEGER;
BEGIN
  IF p_conversion_key IS NULL OR length(trim(p_conversion_key)) < 8 THEN
    RAISE EXCEPTION 'A stable conversion key of at least 8 characters is required.';
  END IF;

  -- Serialize all attempts, including attempts using different keys.
  PERFORM pg_advisory_xact_lock(hashtext('nexora-usd-wallet-shadow-conversion'));

  SELECT * INTO v_settings
  FROM platform_currency_settings
  WHERE id = TRUE
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Platform currency settings are missing. Apply the preparation migration first.';
  END IF;
  IF v_settings.migration_state <> 'prepared' THEN
    RAISE EXCEPTION 'Conversion blocked: backfill must run once while application is BDT-only in prepared state; current state is %.', v_settings.migration_state;
  END IF;
  IF v_settings.wallet_currency <> 'BDT' THEN
    RAISE EXCEPTION 'Conversion blocked: source wallet currency is not BDT.';
  END IF;

  IF EXISTS (SELECT 1 FROM currency_conversion_batches WHERE conversion_key = p_conversion_key AND status = 'applied') THEN
    RETURN jsonb_build_object('status','already_applied','conversion_key',p_conversion_key);
  END IF;
  IF EXISTS (SELECT 1 FROM currency_conversion_batches WHERE status = 'applied') THEN
    RAISE EXCEPTION 'A successful currency conversion batch already exists. Refusing a second conversion.';
  END IF;

  -- Freeze writes to all affected financial tables for the duration of this
  -- transaction so no deposit/order/ledger entry can race the preflight.
  LOCK TABLE wallet_accounts, commission_accounts, services, orders, wallet_ledger, money_requests
    IN SHARE ROW EXCLUSIVE MODE;

  IF EXISTS (SELECT 1 FROM orders WHERE status NOT IN ('completed','canceled','refunded')) THEN
    RAISE EXCEPTION 'Conversion blocked: unsettled orders exist.';
  END IF;
  IF EXISTS (SELECT 1 FROM money_requests WHERE status = 'pending') THEN
    RAISE EXCEPTION 'Conversion blocked: pending deposits or withdrawals exist.';
  END IF;
  IF EXISTS (SELECT 1 FROM services WHERE enabled = TRUE AND supplier_cost_currency IS NULL) THEN
    RAISE EXCEPTION 'Conversion blocked: classify every enabled service supplier_cost_currency as BDT or USD first.';
  END IF;
  IF EXISTS (SELECT 1 FROM services WHERE enabled = TRUE AND supplier_cost_currency = 'USD' AND (supplier_rate_usd_per_1000 IS NULL OR supplier_rate_usd_per_1000 <= 0)) THEN
    RAISE EXCEPTION 'Conversion blocked: every enabled USD supplier service must have a positive supplier_rate_usd_per_1000.';
  END IF;
  IF EXISTS (SELECT 1 FROM services WHERE enabled = TRUE AND category <> 'free_fire' AND supplier_cost_currency = 'BDT' AND round(price_per_1000_minor::numeric / v_settings.usd_to_bdt_rate) <= 0) THEN
    RAISE EXCEPTION 'Conversion blocked: an enabled service selling price would round to zero USD cents per 1000 units.';
  END IF;
  IF EXISTS (SELECT 1 FROM wallet_accounts WHERE balance_usd_minor IS NOT NULL OR usd_conversion_batch IS NOT NULL)
     OR EXISTS (SELECT 1 FROM commission_accounts WHERE balance_usd_minor IS NOT NULL OR usd_conversion_batch IS NOT NULL) THEN
    RAISE EXCEPTION 'Conversion blocked: shadow balances are already populated; investigate before retrying.';
  END IF;

  INSERT INTO currency_conversion_batches
    (conversion_key, from_currency, to_currency, usd_to_bdt_rate, status, created_by)
  VALUES (p_conversion_key, 'BDT', 'USD', v_settings.usd_to_bdt_rate, 'prepared', p_actor)
  RETURNING id INTO v_batch;

  -- All calculations use PostgreSQL NUMERIC and round half away from zero.
  UPDATE wallet_accounts
  SET balance_usd_minor = round(balance_minor::numeric / v_settings.usd_to_bdt_rate)::bigint,
      total_spent_usd_minor = round(total_spent_minor::numeric / v_settings.usd_to_bdt_rate)::bigint,
      usd_conversion_batch = v_batch,
      updated_at = NOW();
  GET DIAGNOSTICS v_wallet_rows = ROW_COUNT;

  UPDATE commission_accounts
  SET balance_usd_minor = round(balance_minor::numeric / v_settings.usd_to_bdt_rate)::bigint,
      usd_conversion_batch = v_batch,
      updated_at = NOW();
  GET DIAGNOSTICS v_commission_rows = ROW_COUNT;

  UPDATE services
  SET price_usd_minor = CASE
        WHEN category = 'free_fire' THEN NULL
        -- USD suppliers: preserve the supplier's USD rate and the configured
        -- 7% markup. Do not derive USD from the legacy BDT display price,
        -- which was converted using the supplier-sync rate (৳135), not the
        -- platform wallet rate (default ৳128).
        WHEN supplier_cost_currency = 'USD'
          THEN CEIL(supplier_rate_usd_per_1000 * 100 * 1.07)::bigint
        ELSE round(price_per_1000_minor::numeric / v_settings.usd_to_bdt_rate)::bigint
      END,
      cost_usd_minor = CASE
        WHEN supplier_cost_currency = 'BDT'
          THEN round(cost_per_1000_minor::numeric / v_settings.usd_to_bdt_rate)::bigint
        WHEN supplier_cost_currency = 'USD'
          THEN CEIL(supplier_rate_usd_per_1000 * 100)::bigint
      END;
  GET DIAGNOSTICS v_service_rows = ROW_COUNT;

  UPDATE orders
  SET charge_usd_minor = round(charge_minor::numeric / v_settings.usd_to_bdt_rate)::bigint,
      charge_currency = 'BDT',
      usd_to_bdt_rate_applied = v_settings.usd_to_bdt_rate,
      usd_conversion_batch = v_batch;
  GET DIAGNOSTICS v_order_rows = ROW_COUNT;

  UPDATE wallet_ledger
  SET amount_usd_minor = round(amount_minor::numeric / v_settings.usd_to_bdt_rate)::bigint,
      currency = 'BDT',
      usd_to_bdt_rate_applied = v_settings.usd_to_bdt_rate,
      usd_conversion_batch = v_batch;
  GET DIAGNOSTICS v_ledger_rows = ROW_COUNT;

  UPDATE money_requests
  SET credited_usd_minor = CASE WHEN request_type = 'deposit'
        THEN round(amount_minor::numeric / v_settings.usd_to_bdt_rate)::bigint ELSE credited_usd_minor END,
      debited_usd_minor = CASE WHEN request_type = 'withdrawal'
        THEN round(amount_minor::numeric / v_settings.usd_to_bdt_rate)::bigint ELSE debited_usd_minor END,
      amount_currency = 'BDT',
      usd_to_bdt_rate_applied = v_settings.usd_to_bdt_rate;
  GET DIAGNOSTICS v_money_request_rows = ROW_COUNT;

  UPDATE currency_conversion_batches
  SET status = 'applied',
      wallet_rows = v_wallet_rows,
      commission_rows = v_commission_rows,
      service_rows = v_service_rows,
      order_rows = v_order_rows,
      ledger_rows = v_ledger_rows,
      money_request_rows = v_money_request_rows,
      applied_at = NOW()
  WHERE id = v_batch;

  INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
  VALUES (
    p_actor, 'usd_wallet_shadow_conversion', 'currency_conversion_batch', v_batch,
    jsonb_build_object(
      'conversion_key',p_conversion_key,
      'rate',v_settings.usd_to_bdt_rate,
      'wallet_rows',v_wallet_rows,
      'commission_rows',v_commission_rows,
      'service_rows',v_service_rows,
      'order_rows',v_order_rows,
      'ledger_rows',v_ledger_rows,
      'money_request_rows',v_money_request_rows,
      'live_wallet_currency_remains','BDT'
    )
  );

  RETURN jsonb_build_object(
    'status','applied',
    'batch_id',v_batch,
    'rate',v_settings.usd_to_bdt_rate,
    'wallet_rows',v_wallet_rows,
    'commission_rows',v_commission_rows,
    'service_rows',v_service_rows,
    'order_rows',v_order_rows,
    'ledger_rows',v_ledger_rows,
    'money_request_rows',v_money_request_rows,
    'live_wallet_currency','BDT'
  );
END;
$$;

COMMIT;
