# NEXORA PostgreSQL to MySQL conversion audit

Branch: `mysql-migration`

## Current status — 2026-12-21

- The isolated MySQL runtime and 25 route modules are implemented on this branch. Route-coverage tests verify every literal PostgreSQL `/api/` route has a MySQL counterpart; MySQL-specific modules are scanned for PostgreSQL-only SQL constructs. The original PostgreSQL `server/index.js` remains intact as the production runtime.
- Disposable MySQL 8.4 CI has passed 238 tests, including real database auth/session, imported-session authentication through the MySQL runtime, UTC session handling, wallet, deposits/withdrawals, order charge/idempotency/refund, FF webhook replay/refund, admin settings/actions, developer API, support attachment bytes, referral and maintenance-gate scenarios.
- The MySQL draft and applied initial migration are checked against PostgreSQL baseline/startup/migration declarations for table, column, type, nullability and foreign-key parity. The initial migration and draft are byte-for-byte aligned after whitespace/comment normalization.
- A guarded PostgreSQL-to-MySQL importer now defaults to dry-run. PostgreSQL 16 → MySQL 8.4 fixture import passed across all 25 PostgreSQL source tables after replaying the full startup DDL and migrations. It verifies credentials/referral values, JSONB audit data, support attachment bytes, foreign keys, row counts, and preservation of the migration ledger. Post-import aggregate checks also compare wallet BDT/USD balances and spending, commission balances, ledger amounts, order charges, money-request totals, service pricing/costs, and attachment byte totals.
- **Not complete:** the latest production Neon database could not be inspected because Neon returned HTTP 402 (quota exceeded). No fresh production dump is verified, no production rows have been imported, and no NEXORA Jinix MySQL database has been provisioned/tested. Live Google OAuth and supplier network checks, exhaustive write-route coverage, and financial-total comparison against the actual restored production dataset remain outstanding.
- No Render/Neon production configuration, DNS, or live service has been changed. Do not cut over until a verified dump, Jinix restore, full regression and explicit owner approval are complete.


This is a source-level inventory, not a claim that runtime migration is complete. It is kept separate from production and must be refreshed as conversion work lands.

## Current verified baseline

- GitHub Actions run `50731194875` for commit `86d34897cdb0477a59a6da18b30810a994283da3` completed successfully on 2026-12-21. It includes the MySQL 8.4 CI service, syntax checks, and automated tests (196 tests; 195 passed, one optional disposable-MySQL schema integration test skipped when no external test URL is configured; all executed tests passed).
- `test/mysql-schema.test.js` asserts the 25 tables in the current MySQL draft. `test/mysql-schema-parity.test.js` additionally checks that every table declared in the PostgreSQL baseline is represented in the MySQL draft.
- `server/index.js` is still the PostgreSQL runtime entry point and imports `pg`. It has no imports of the isolated MySQL route modules.
- The entry point contains 1,505 lines and 158 KB of source. A route inventory shows the PostgreSQL implementation still owns authentication, developer API keys, services, orders, money requests, wallet, admin settings/actions, referrals, announcements/notifications, support, and supplier/webhook endpoints.
- Isolated MySQL route modules currently exist for auth, profile/real ads, public services, orders, developer API, money requests/settings, admin users/services/settings/orders, support, referrals/growth, announcements/notifications, SMMCoder admin, Free Fire UID/catalogue, and FF webhook. `server/mysql-route-registry.js` now centralizes their registration, captures the `requireAuth` middleware and `createOrder` handler returned by the auth/order modules, and supplies the existing MySQL FF refund helper to the webhook route when no override is provided. `server/mysql-auth.js` now also exports a role-checking `createRequireAdmin` middleware. These pieces are mounted by the opt-in server/mysql-runtime.js entry point through server/mysql-route-registry.js. They are not mounted by the PostgreSQL server/index.js; route registration and selected real-MySQL endpoint tests now pass, but full populated-database behavior remains unverified.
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
- The MySQL migration runner applies date-prefixed files in `database/migrations/mysql`, including `20261221_initial_schema.sql` (kept byte-for-byte aligned with the draft schema) and `20261221_startup_data_backfill.sql`. It bootstraps an empty disposable MySQL database in CI; do not run it against an existing Jinix or production database without a reviewed data/upgrade plan.
- No Jinix database import, production environment change, DNS change, or production deployment is authorized by this audit.
## Latest branch verification (2026-12-21)

- Commit `a5a965a2512ec880f663ca8a5b85f85405b50076` completed GitHub Actions run `50731691711` with conclusion `success`. This verifies the current syntax-check/test workflow, including the session-derived MySQL admin middleware registry test; it does not certify a complete MySQL runtime or production readiness.
- The route registry now composes default auth/session dependencies, SMMCoder and FF Reseller provider helpers, order synchronization handlers, refund handling, FF reconciliation token generation, supplier admin helpers, and route-specific rate limiters. The newest composition test run for commit `cedd6e6` completed successfully. An opt-in MySQL runtime and fake-pool route-registration/security tests now exist. Real-MySQL health, public-read routes, registration/login/session, and support-attachment tests have also been added; do not infer production readiness until all financial, supplier, admin, and restored-data tests pass.
- The MySQL order-read and order-create modules explicitly reject startup when those supplier helpers are absent. Do not add a MySQL entry point that starts with no-op supplier stubs or bypasses those checks.

- New FF Reseller provider module: `server/ff-reseller-provider.js`, with tests for bearer-authenticated requests, supplier rejection handling, UID validation, nested status parsing, and order-bound webhook tokens.
- The registry now builds a resolved dependency context and has tests for default helpers and binding UID checks to an injected supplier client. Latest dependency-wiring commits are `ea766db`, `55082b9`, `78ef1fd`, `6eb5131`, `3f55071`, and `cedd6e6`; check their GitHub Actions runs before treating the newest changes as verified.
## Latest verified branch work — 2026-12-21

- Added the opt-in server/mysql-runtime.js entry point and npm run start:mysql; the existing server/index.js and npm start remain PostgreSQL-backed and unchanged.
- The MySQL runtime registers 25 isolated MySQL route modules, including the admin currency preview endpoint. A runtime smoke test constructs the full Express app with a fake pool and verifies route registration.
- Restored the original Free Fire artwork proxy endpoints, Android WebView script headers, maintenance-mode gate, and protected administrator/support pages.
- Replaced unrestricted root-directory static serving with an explicit public asset allowlist. Automated HTTP tests verify /admin.html redirects signed-out visitors, /support-admin.html returns 401, and server source files and package.json are not served.
- GitHub Actions run https://github.com/mdsakilhossen7011-ship-it/nexora-smm/actions/runs/50738265216 completed successfully: 238 tests passed, 0 failed, 0 skipped. Disposable MySQL 8.4 now exercises the runtime, deposits/withdrawals, SMMCoder order lifecycle, FF Reseller webhook refund/replay, selected admin writes, schema bootstrap and attachment bytes; full restored-production-data regression remains outstanding.
- A read-only attempt to inspect the NEXORA Neon production branch again returned HTTP 402 (quota exceeded). No data export or import has been verified. No Jinix MySQL database is provisioned for NEXORA.

## Remaining release blockers

1. Convert and verify the remaining PostgreSQL runtime behavior and SQL. The PostgreSQL entry point is still the production path; the new MySQL runtime is opt-in only.
2. Complete column-level schema parity and upgrade-safe versioned migrations; the draft schema is not approved for production.
3. Obtain a readable Neon export without incurring unapproved cost, then restore into a separate Jinix MySQL database and compare users, wallet/commission totals, orders, money requests, sessions, and support attachment bytes.
4. Run populated-database end-to-end tests for registration/login/Google OAuth, wallet and concurrent orders, deposits/withdrawals/refunds, admin actions, developer API, supplier sync/webhooks, and support attachments.
5. Keep Render/Neon production unchanged until all checks pass and the owner explicitly approves cutover.
## Updated integration verification — 2026-12-21

- Latest CI run `50740735332` for commit `6686f65` passed: 238 tests, 0 failures, 0 skipped. It runs against disposable MySQL 8.4.
- Real-MySQL coverage now includes empty-database schema bootstrap + repeatable startup migration + versioned migration runner idempotency; public endpoints; user registration/login/session/logout; wallet row lock, balance update and ledger insertion; deposit approval/duplicate protection; withdrawal reserve/rejection refund; SMMCoder order acceptance/idempotent replay/rejection refund; FF Reseller webhook HMAC/refund/replay protection; support attachment byte round-trip; admin read endpoints, money/payment/crypto settings writes, pending-order cancellation/refund idempotency, developer API key create/use/revoke, mocked Google sign-in identity/session, referral profile and growth-settings writes, maintenance blocking/admin bypass, and protected admin pages.
- `test/mysql-route-coverage.test.js` checks all literal PostgreSQL `/api/` route declarations against the MySQL route modules and runtime, including generated announcement/notification paths.
- This is still partial endpoint coverage. It does not certify every write path, live Google token verification/credential configuration, referral commission payout behavior, live supplier API connectivity, or the restored production dataset.
## Latest end-to-end MySQL 8.4 verification — 2026-12-21

- Previous CI run `50737865931` completed successfully with 227 tests passed, 0 failed, and 0 skipped.
- In addition to earlier route/security/auth checks, the disposable MySQL integration now covers deposit duplicate protection and approval credit, commission withdrawal reservation/rejection restoration, SMMCoder order acceptance/idempotent replay/provider rejection refund, admin payment/money-limit settings writes, and attachment byte preservation.
- Schema checks now include PostgreSQL table and column coverage, type-family/nullability parity, selected column defaults, generated unique deposit keys, indexes, singleton seeds, the initial-schema/startup migration runner's idempotency, InnoDB table engines, required indexes, foreign keys/check constraints, referral-code uniqueness, and original static-asset allowlist parity.
- The production PostgreSQL `server/index.js` and Render/Neon deployment remain untouched. These tests do not yet replace a full restore-and-regression run against a verified production export.
## Additional MySQL runtime and schema safety verification — 2026-12-21

- Run `50737122194` passed 220 tests; run `50737238092` passed 221 tests (0 failed, 0 skipped) on disposable MySQL 8.4.
- The MySQL runtime now has a startup guard that refuses PostgreSQL-only SQL syntax in its isolated MySQL modules; the corresponding test suite passed.
- Schema integration now explicitly checks that every draft table uses InnoDB and that foreign-key and CHECK constraints are present and enforced by MySQL 8.4.
- Runtime startup is gated on the versioned startup backfill migration being recorded; recurring support-message cleanup does not start before that migration gate passes.
- Deterministic pool injection, runtime migration-readiness gating, support cleanup scheduling, Google identity/session handling (tokeninfo stubbed), and referral-code signup/referrer statistics are included in the latest passing run.
- The PostgreSQL `server/index.js` remains unchanged by design; the isolated MySQL runtime mounts the parallel MySQL route modules instead. A guarded PostgreSQL-to-MySQL importer now defaults to dry-run, checks table/column parity, duplicate and length risks, imports in batches inside a target transaction, preserves the migration ledger, and validates row counts/foreign keys. Its CI fixture builds the PostgreSQL base schema, applies both PostgreSQL migrations and the runtime startup DDL/seeds, then checks the full PostgreSQL source table/column set against MySQL; it also verifies users/password hashes, support attachments (BYTEA to LONGBLOB), JSONB, and foreign-key relationships. It has not yet been run against a verified Neon export or Jinix.
## PostgreSQL → MySQL data-import verification — 2026-12-21

- The guarded importer in `scripts/mysql-import-postgres.js` defaults to dry-run, requires explicit `--apply --replace-target --confirm-target=...` for writes, preserves `schema_migrations`, uses a read-only repeatable-read PostgreSQL snapshot, copies in batches, and checks source/target table+column parity, duplicate risks, bounded token-hash lengths, row counts and foreign-key relationships.
- PostgreSQL 16 → MySQL 8.4 CI integration passed for commit `83caad3`: 238 tests passed, 0 failed. The integration created a disposable PostgreSQL schema and a disposable MySQL database, exercised dry-run and apply, then verified user credentials/referral code, support attachment bytes, JSONB audit details, foreign keys and preservation of the migration ledger.
- This proves the import path on fixtures only. It is not a live Neon export/import, not a Jinix-hosted database test, and not proof that every real production row has been restored.
## Live migration blockers (checked 2026-12-21)

- The Neon `nexora-smm` production branch is present, but read-only catalog access currently returns HTTP 402: account/project quota exceeded. Neon reports the next quota reset as 2027-01-01. No live source dump or live row export has been obtained.
- No NEXORA Jinix MySQL database/connection has been created or verified yet. The importer has only been exercised against disposable PostgreSQL 16 and MySQL 8.4 CI databases.
- Therefore no real user data has been copied and no production cutover has been attempted. Render/Neon production remains untouched.
## Full-schema import and financial-total verification — 2026-12-21

- Latest PostgreSQL 16 → MySQL 8.4 fixture run `50741825997` passed: 238 tests, 0 failures, 0 skipped.
- The importer fixture now replays the PostgreSQL baseline schema, both PostgreSQL migrations, and the exact startup DDL/seed statements extracted from `server/index.js`; it checks all 25 PostgreSQL source tables and their columns against the MySQL target while retaining MySQL-only operational tables.
- After copying, the importer compares critical aggregate totals between source and target for wallet BDT/USD balances and spending, commission balances, wallet-ledger amounts, order charges, deposit/withdrawal amounts, service price/cost totals, support attachment byte totals, and the USD/BDT platform conversion rate, imported-session authentication through the actual MySQL runtime, and UTC MySQL session time-zone initialization. The fixture verifies those checks with non-zero sample financial rows and a binary attachment.
- The fixture also verifies user/password/referral fields, a previously issued session authenticates after import, JSONB audit details, foreign-key integrity, row counts, the USD/BDT platform rate, retention of MySQL-only operational tables, and that the MySQL `schema_migrations` ledger remains intact.
- Production Neon remains blocked by HTTP 402 quota exceeded; no production export or Jinix import has been performed.