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
