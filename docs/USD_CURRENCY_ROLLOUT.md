# USD conversion rollout plan

## Current safety state
- The production wallet remains BDT. The feature branch does not alter the live database or deploy to Render.
- Existing BDT columns and historical source values are preserved.
- The legacy `currency_settings.usd_to_bdt_rate` remains untouched because supplier pricing already uses it.
- The one-time shadow conversion runs while the application is still BDT-only in `prepared` state; it must finish before `dual_write` is enabled.

## Target behavior
- Customer wallet, commission wallet, service selling prices, new orders, profit, and referral credit use USD minor units (100 cents = $1).
- **Free Fire diamond/top-up prices are displayed and priced in BDT, but charged against the customer's USD wallet:** show the package as ৳20, capture the current USD/BDT rate when the order is placed, convert the BDT total to USD cents using the shared BigInt-safe rounding helper, and debit that USD amount atomically. For example, at ৳128 per USD, ৳20 converts to $0.16 (16 cents). Save the original BDT charge, exact USD debit, and captured rate on the order so refunds return the exact USD debit. Never show the diamond package price as USD; `price_usd_minor` may remain NULL for `free_fire` because the USD debit is calculated from the BDT price at order time.
- Admin-configured USD/BDT rate starts at 128.0000.
- bKash/Nagad/Rocket/upay deposits remain received in BDT; approval credits USD using the rate captured on that request.
- Crypto flows retain their own quote/rate and are not conflated with BDT mobile-wallet deposits.
- Each new order and withdrawal captures its exchange rate. Later rate edits never rewrite existing balances, orders, requests, or ledger entries.
- Old BDT balances require a single conversion batch with a unique conversion key and audit record.
- Supplier costs are classified by supplier: FF Reseller costs are BDT; SMMCoder supplier rates are USD. No blanket conversion is permitted.

## Migration sequence
1. Take a fresh Neon backup and verify it can be restored.
2. Apply `20261206_usd_wallet_preparation.sql` and `20261207_referral_commission_ledger.sql`; verify that all original BDT values remain unchanged and the referral ledger table exists.
3. Classify every service's `supplier_cost_currency` as BDT or USD and review resulting margins.
4. Resolve all unsettled orders and pending money requests. Re-run preflight until service classification is complete and no financial blockers remain.
5. Run the read-only preflight:
   ```sql
   SELECT * FROM preview_usd_wallet_conversion();
   ```
6. Take another verified backup, keep the application BDT-only, and apply the conversion exactly once in `prepared` state using a stable unique key:
   ```sql
   SELECT apply_usd_wallet_shadow_conversion('nexora-usd-wallet-2026-12-06', NULL);
   ```
   The procedure uses a transaction-scoped advisory lock, locks affected financial tables, refuses a second successful batch, stores the rate used, preserves all BDT source values, and writes an audit record. It leaves the live wallet currency as BDT.
7. Reconcile converted wallet/commission totals and per-row counts against the batch record.
8. Keep maintenance mode enabled so no financial writes occur between conversion and application rollout. Deploy the tested dual-write code, explicitly enable `dual_write`, verify new-account and referral flows, then restore traffic.
9. Observe and reconcile dual-write transactions, then perform a rollback rehearsal before any separate customer-facing `usd_live` cutover.

## Implemented in the feature branch
- Admin-only platform exchange-rate API and System Settings editor, separate from supplier pricing.
- Read-only readiness preview for wallet/commission totals, service currency classification, unsettled orders, and pending deposits/withdrawals.
- Conversion preflight also blocks enabled services whose USD selling price would round to zero cents per 1,000 units, preventing accidental free orders after cutover.
- BigInt-safe currency and referral commission helpers with automated tests.
- Additive schema preparation and referral commission ledger migrations.
- Guarded one-time shadow-conversion SQL procedure with a read-only preflight, idempotency key, advisory lock, financial-table write locks, batch audit, and no live currency switch.
- GitHub Actions workflow runs `npm test` and `npm run check`.

## Not yet safe to execute
- Core financial mutation paths, referral award hooks, and new-account USD shadow initialization have been added to the feature branch; customer/admin UI and public API still require complete end-to-end verification, and PostgreSQL integration/concurrency tests are outstanding.
- Supplier currency classification and margin review have not been completed against production data.
- No production database migration, conversion, merge to main, or Render deployment has occurred.
- Do not run the conversion function until the prerequisites above are met.
