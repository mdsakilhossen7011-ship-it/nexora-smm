# NEXORA MySQL schema coverage — static comparison

Branch: `mysql-migration`

This is a static name-level comparison of `database/schema.sql`, `database/schema.mysql.draft.sql`, and literal CREATE/ALTER table names visible in `server/index.js`. It does not validate column compatibility, foreign keys, indexes, constraints, defaults, or dynamic SQL.

## Table names in PostgreSQL base schema

- `users`
- `sessions`
- `referral_settings`
- `wallet_accounts`
- `commission_accounts`
- `wallet_ledger`
- `services`
- `orders`
- `money_requests`
- `support_tickets`
- `ticket_messages`
- `support_attachments`
- `announcements`
- `audit_logs`
- `currency_settings`
- `crypto_payment_settings`
- `money_request_settings`
- `user_api_keys`

## Table names in MySQL draft

- `users`
- `sessions`
- `referral_settings`
- `wallet_accounts`
- `commission_accounts`
- `wallet_ledger`
- `services`
- `orders`
- `money_requests`
- `support_tickets`
- `ticket_messages`
- `support_attachments`
- `announcements`
- `audit_logs`
- `currency_settings`
- `crypto_payment_settings`
- `money_request_settings`
- `user_api_keys`
- `site_settings`
- `payment_settings`
- `notifications`
- `ff_reseller_webhook_events`
- `real_ads_orders`
- `platform_currency_settings`
- `currency_conversion_batches`

## PostgreSQL base-schema tables missing from MySQL draft

- None by name.

## Additional literal runtime CREATE/ALTER table names absent from MySQL draft

- None found by this limited scan.

## Caveats and next required checks

- The base PostgreSQL schema is known to be incomplete relative to runtime startup logic; this comparison does not prove full application coverage.
- Runtime table names may be dynamically constructed or present in multi-line SQL not captured by this line-level scan.
- Same table names do not imply matching columns or semantics.
- Before writing numbered migrations, inspect every runtime CREATE/ALTER statement and all SELECT/INSERT/UPDATE/DELETE usage, then compare every column, type, nullability, default, index, FK, and check constraint.
- Do not run the current draft against any database; it remains draft-only.


## Startup-chain parity follow-up — 2026-12-21

A direct review of the PostgreSQL startup chain in `server/index.js:1439-1496` found two omissions in the MySQL draft that were not visible in the base-schema name comparison:

- The startup chain creates `ticket_messages_created_at_idx`, used by the scheduled cleanup path. The MySQL draft now includes the equivalent index.
- The startup chain inserts singleton defaults into `referral_settings` and `currency_settings`. The MySQL draft now includes non-overwriting `INSERT IGNORE` seeds for both, matching the original default values.

The MySQL schema integration test now checks the cleanup index and verifies exactly one singleton row in referral, currency, money-request, crypto-payment, and platform-currency settings after applying the draft twice.

This is still only partial startup parity. The following application startup data operations are intentionally not folded into generic schema DDL yet and need explicit, separately reviewed migration steps:
- Referral-code backfill and case-insensitive uniqueness validation against existing user data.
- Legacy SMMEXO service archival update.
- Free Fire package seed set and duplicate-name behavior.
- Partial unique index behavior for deposit transaction IDs (represented with a generated key and unique index in the MySQL draft; must be checked against real production values/collation).
- Every remaining runtime column/index/constraint comparison and all route-level query conversions.

No production database was touched. The schema remains draft-only until full MySQL integration, export/import, and data parity checks pass.
