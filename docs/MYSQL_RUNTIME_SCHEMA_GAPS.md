# NEXORA MySQL runtime schema gaps — static audit

Branch: `mysql-migration`

This is a static comparison of the PostgreSQL startup DDL in `server/index.js` with the draft MySQL schema and data migration. It is not a live Jinix test and does not certify production readiness.

## Verified in disposable MySQL 8 CI

- `database/schema.mysql.draft.sql` creates the draft schema on a fresh MySQL 8.4 database.
- `database/migrations/mysql/20261221_startup_data_backfill.sql` is applied twice by the integration test.
- The test verifies NULL-only referral-code backfill, preservation of an existing referral code, all six Free Fire seed rows exactly once, expected indexes, and singleton settings rows.
- The latest recorded CI run for the current branch head passed these tests.

## Remaining schema/data risks

| Area | Current state | Required before import |
|---|---|---|
| Schema upgrade tracking | Versioned migration runner and `schema_migrations` checksum ledger exist and are tested twice on disposable MySQL 8.4 | Convert the full reviewed schema into ordered upgrade-safe migrations before using an existing Jinix database |
| Referral uniqueness | PostgreSQL uses a unique index on `upper(referral_code)`; MySQL draft relies on case-insensitive collation | Confirm Jinix collation and preflight case-insensitive duplicates |
| Deposit transaction uniqueness | PostgreSQL partial unique index is modeled with a stored generated key | Check existing duplicate deposit transaction IDs on the export before import |
| Support attachments | `LONGBLOB` byte-for-byte round-trip verified on disposable MySQL 8.4 | Still verify complete real-data export/import and attachment counts/hashes |
| Legacy SMMEXO cleanup | Intentionally not included | Review service/order references before deciding whether historical rows should be changed |
| Full runtime parity | Not complete | Compare every runtime table, column, index, constraint, default, and seed against the complete PostgreSQL startup chain |

## Versioned migration runner added

- Added `scripts/mysql-migrate.js` and `npm run db:mysql:migrate`.
- The runner creates a `schema_migrations` ledger, applies only date-prefixed SQL files in `database/migrations/mysql`, records SHA-256 checksums, skips unchanged applied files, and refuses edited historical migrations.
- MySQL DDL may auto-commit, so each SQL migration must be independently retry-safe. The runner is not a substitute for reviewing the target database or taking a backup.
- The versioned runner now applies `20261221_initial_schema.sql` followed by the startup backfill. The initial schema migration is kept byte-for-byte aligned with the reviewed draft and bootstraps a genuinely empty disposable MySQL 8.4 database in CI. Do not point it at an existing database, Jinix, or production until the schema is reviewed against a verified data export and an explicit migration plan exists.

## Application conversion status

- `server/index.js` still imports `Pool` from `pg` and runs PostgreSQL SQL.
- `server/mysql-adapter.js` is isolated and tested; it is not wired into the live application.
- The converted MySQL route modules are isolated modules; route-by-route integration and full end-to-end coverage remain outstanding.
- No Jinix MySQL database has been created or tested for NEXORA. The existing Jinix PostgreSQL database belongs to Amanzo and must not be reused.
- No verified Neon export is available yet; the earlier Neon export attempt was blocked by quota.

## Safe order of work

1. Finish a versioned MySQL schema migration mechanism and complete schema parity audit.
2. Convert and wire the remaining PostgreSQL API queries/routes, preserving transaction locks, idempotency, balances, refunds, sessions, and supplier behavior.
3. Obtain and verify a fresh PostgreSQL export; inspect duplicate/constraint risks before importing.
4. Create a separate NEXORA Jinix MySQL database and restore only into that isolated database.
5. Run auth, wallet, order, deposit/withdrawal, support, admin, supplier, webhook, and attachment regression tests against the restored copy.
6. Only after all checks pass, request explicit approval for production cutover.

## Safety boundary

Do not apply the draft schema or data migration to Jinix or production. Do not change Render, Neon, the main branch, production environment variables, DNS, or live data during this migration work. Keep the current PostgreSQL production app untouched until backup, restore, parity, and regression checks are complete.
## Updated verification — 2026-12-21

The following items above are now verified in disposable MySQL 8.4 CI and should no longer be described as pending:

- The opt-in `server/mysql-runtime.js` mounts the isolated MySQL route registry and passes HTTP security tests for admin/support pages and source-file exposure.
- The versioned migration runner now bootstraps a genuinely empty disposable MySQL database by applying the initial schema migration and then the startup backfill; repeat execution is verified as a no-op.
- The route coverage test confirms every literal PostgreSQL `/api/` route in `server/index.js` has a matching registered MySQL route (plus generated announcement/notification routes).
- A real-MySQL integration test now exercises health/public reads, registration, login, session persistence/logout, wallet row locking and ledger writes, deposit approval/duplicate protection, withdrawal reserve/rejection refund, SMMCoder order acceptance/idempotent replay/rejection refund, FF Reseller webhook HMAC/refund/replay protection, selected admin reads and settings writes, protected admin pages, and support attachment `LONGBLOB` byte-for-byte round-trip.
- The real-MySQL CI run for commit `41cb0eb` completed successfully with 217 tests passed, zero failed, zero skipped. Earlier real-MySQL admin-read and wallet integration runs also passed.

Still not verified: all mutating financial/admin routes, order lifecycle and supplier network behavior, Google OAuth, developer API end-to-end, referral payouts, webhook replay/refunds, full column-level parity, and restore from a real Neon export.
## Expanded MySQL integration coverage — 2026-12-21

GitHub Actions run `50736920377` completed successfully: 220 tests passed, 0 failed, 0 skipped. Its disposable MySQL 8.4 integration scenario now exercises:

- Deposit submission does not credit the wallet until approval; duplicate transaction IDs are rejected; approval credits exactly once.
- Withdrawal submission reserves commission balance; rejection restores it; duplicate review is blocked.
- Social order charge and wallet ledger entry are committed together; replaying the same request ID does not call the supplier twice; supplier rejection changes the order to refunded and restores the balance.
- Admin read APIs, money-limit updates, bKash/Nagad settings updates, crypto payment settings updates, and protected admin/support pages.
- Support attachment binary bytes round-trip through `LONGBLOB` unchanged.
- PostgreSQL-to-MySQL table/column coverage, type-family and nullability parity, and required defaults are checked in CI.

Remaining gaps are concurrent multi-request stress tests on a restored real dataset, FF Reseller success/completion and admin reconciliation edge cases, Google OAuth, supplier sync edge cases, and every remaining mutating admin endpoint.