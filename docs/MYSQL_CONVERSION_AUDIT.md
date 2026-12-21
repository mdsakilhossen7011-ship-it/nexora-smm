# NEXORA PostgreSQL to MySQL conversion audit

Branch: `mysql-migration`

This is a source-level inventory, not a claim that runtime migration is complete. It is kept separate from production and must be refreshed as conversion work lands.

## Current verified baseline

- GitHub Actions run `50731194875` for commit `86d34897cdb0477a59a6da18b30810a994283da3` completed successfully on 2026-12-21. It includes the MySQL 8.4 CI service, syntax checks, and automated tests (196 tests; 195 passed, one optional disposable-MySQL schema integration test skipped when no external test URL is configured; all executed tests passed).
- `test/mysql-schema.test.js` asserts the 25 tables in the current MySQL draft. `test/mysql-schema-parity.test.js` additionally checks that every table declared in the PostgreSQL baseline is represented in the MySQL draft.
- `server/index.js` is still the PostgreSQL runtime entry point and imports `pg`. It has no imports of the isolated MySQL route modules.
- The entry point contains 1,505 lines and 158 KB of source. A route inventory shows the PostgreSQL implementation still owns authentication, developer API keys, services, orders, money requests, wallet, admin settings/actions, referrals, announcements/notifications, support, and supplier/webhook endpoints.
- Isolated MySQL route modules currently exist for auth, profile/real ads, public services, orders, developer API, money requests/settings, admin users/services/settings/orders, support, referrals/growth, announcements/notifications, SMMCoder admin, Free Fire UID/catalogue, and FF webhook. `server/mysql-route-registry.js` now centralizes their registration, captures the `requireAuth` middleware and `createOrder` handler returned by the auth/order modules, and supplies the existing MySQL FF refund helper to the webhook route when no override is provided. `server/mysql-auth.js` now also exports a role-checking `createRequireAdmin` middleware. These pieces are still not called by a dedicated production MySQL entry point; their existence and unit tests do not mean the routes are live.
- Static scan of `server/index.js` found:
  - 491 numbered PostgreSQL placeholders (`$1`, `$2`, ...).
  - 37 `RETURNING` clauses.
  - 13 `ON CONFLICT` clauses.
  - 101 PostgreSQL casts.
  - 25 `ILIKE` clauses.
  - 16 aggregate `FILTER` clauses.
  - 6 PostgreSQL interval expressions.
  - 24 `FOR UPDATE` / `FOR SHARE` clauses.
- A comparison of the 18 tables in `database/schema.sql` plus the 16 distinct explicit startup `CREATE TABLE` statements in `server/index.js` against the draft found all 23 distinct PostgreSQL source table names represented in the MySQL draft. The draft also includes two migration-specific tables (`platform_currency_settings`, `currency_conversion_batches`). This is table-name coverage only; it does not prove full column, index, constraint, or runtime-query parity.
- Fourteen startup `ALTER TABLE ADD COLUMN` operations were identified for parity review:
  - `money_requests.conversion_rate`
  - `money_requests.crypto_amount`
  - `orders.provider_error`
  - `orders.provider_remains`
  - `services.cost_per_1000_minor`
  - `services.provider_cancel`
  - `services.provider_delivery_time`
  - `services.provider_refill`
  - `services.provider_type`
  - `services.supplier_rate_usd_per_1000`
  - `support_attachments.data`
  - `support_attachments.mime_type`
  - `users.referral_code`
  - `users.referred_by`

## Required completion gates

1. Convert every remaining PostgreSQL query in `server/index.js` and supporting modules, preserving parameter binding and result shapes.
2. Integrate the isolated MySQL route modules into a dedicated MySQL runtime entry point; do not mount duplicate routes alongside the PostgreSQL implementation.
3. Verify transaction boundaries, row locks, wallet ledger idempotency, order refunds, deposit transaction uniqueness, and webhook replay handling.
4. Verify complete schema parity: columns, types, nullability, defaults, indexes, unique constraints, foreign keys, and seed data.
5. Add disposable-MySQL integration coverage for auth, user sessions, wallet/deposit/withdrawal, order create/refund/sync, admin actions, support attachments, referrals, developer API, and both suppliers.
6. Obtain and verify a fresh Neon export; restore only into a separate Jinix MySQL database; compare row counts and critical financial totals before any cutover.
7. Keep Render/Neon production unchanged until all gates pass and the owner explicitly approves the cutover.

## Safety notes

- Do not execute `database/schema.mysql.draft.sql` or the MySQL migration runner against production.
- The current MySQL draft has 25 `CREATE TABLE IF NOT EXISTS` definitions, but it is not yet an approved complete production schema.
- The MySQL migration runner applies only date-prefixed files in `database/migrations/mysql`; the draft schema is deliberately excluded.
- No Jinix database import, production environment change, DNS change, or production deployment is authorized by this audit.
## Latest branch verification (2026-12-21)

- Commit `a5a965a2512ec880f663ca8a5b85f85405b50076` completed GitHub Actions run `50731691711` with conclusion `success`. This verifies the current syntax-check/test workflow, including the session-derived MySQL admin middleware registry test; it does not certify a complete MySQL runtime or production readiness.
- The route registry still needs a deliberate runtime dependency composition step. Confirmed required inputs include: auth (`z`, `bcrypt`, token/hash helpers, cookie options); order creation (both supplier clients, Free Fire UID/provider/webhook helpers); order reads (supplier status request and both order sync handlers); developer API (hash helper, create-order handler, rate limiter); and the shared MySQL pool/auth/admin middleware. The current registry derives auth/admin and captures createOrder, but it does not yet build all supplier and synchronization dependencies.
- The MySQL order-read and order-create modules explicitly reject startup when those supplier helpers are absent. Do not add a MySQL entry point that starts with no-op supplier stubs or bypasses those checks.

- New FF Reseller provider module: `server/ff-reseller-provider.js`, with tests for bearer-authenticated requests, supplier rejection handling, UID validation, nested status parsing, and order-bound webhook tokens.
- The registry now builds a resolved dependency context and has tests for default helpers and binding UID checks to an injected supplier client. Latest dependency-wiring commits are `ea766db`, `55082b9`, `78ef1fd`, `6eb5131`, `3f55071`, and `cedd6e6`; check their GitHub Actions runs before treating the newest changes as verified.
