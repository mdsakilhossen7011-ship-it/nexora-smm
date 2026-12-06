# USD conversion rollout plan

## Current safety state
- This is an additive preparation migration only.
- The production wallet remains BDT until a separate, reviewed cutover.
- The original BDT columns and historical records are not overwritten.
- The existing `currency_settings.usd_to_bdt_rate` is intentionally untouched; it is currently used by supplier-rate pricing and must not be silently repurposed.

## Target behavior
- Customer wallet, commission wallet, service selling prices, new orders, profit, and referral credit use USD minor units (100 cents = $1).
- Admin-configured USD/BDT rate starts at 128.0000.
- bKash/Nagad/Rocket/upay deposits are entered and received in BDT; approval credits USD using the rate captured on that request.
- Crypto flows must record their own quote/rate and must not be conflated with BDT mobile-wallet deposits.
- Each new order and withdrawal captures its exchange rate. Later rate edits never rewrite existing balances, orders, requests, or ledger entries.
- Old BDT balances require a single conversion batch with a unique conversion key and audit record. No automatic conversion is permitted during deployment.
- Supplier costs are classified by supplier: FF Reseller costs are BDT; SMMCoder supplier rates are USD. Never apply one blanket conversion to all service costs.

## Required implementation phases
1. Apply the additive migration on a verified database backup; confirm row counts and that all old BDT amounts are unchanged.
2. Add dual-write APIs and tests. Do not change customer-facing currency yet.
3. Classify all service supplier currencies and create USD selling prices; admin must review rounding and profit margins.
4. Add an idempotent, transaction-locked one-time wallet/commission conversion batch. Preview totals first; require an explicit admin action to apply.
5. Switch wallet, order, refund, partial-refund, referral, API, admin-adjustment, deposit, withdrawal, and UI formatting to USD.
6. Verify with test accounts and a rollback rehearsal before changing production state to `usd_live`.


## Implemented in the feature branch
- Admin-only platform exchange-rate API backed by a separate `platform_currency_settings` table.
- Admin System Settings panel for the dedicated USD wallet rate, defaulting to ৳128 per USD after migration.
- Read-only conversion-readiness preview for wallet/commission totals, service supplier-currency classification, and processing orders.
- Integer/BigInt conversion helpers and automated unit tests.
- GitHub Actions workflow runs `npm test` and `npm run check`.

The rate editor and preview require the additive SQL migration to be applied first. The preview is informational only and does not move money.

## Not yet implemented
No live database migration, balance conversion, API currency cutover, frontend currency switch, or deployment is performed by this preparation commit.
