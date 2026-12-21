# NEXORA MySQL conversion — verified blockers

Status: research only. No runtime code, production branch, Render service, or live database was changed.

## Additional runtime initialization findings

The application performs schema changes during startup in `server/index.js` (the startup chain near the end of the file). A MySQL release must replace this PostgreSQL-specific startup chain with versioned, ordered MySQL migrations before the app can start safely.

The startup chain includes, among other things:
- PostgreSQL `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, `DROP CONSTRAINT IF EXISTS`, and `ALTER COLUMN ... TYPE` syntax.
- `ON CONFLICT ... DO NOTHING` seed operations.
- UUID defaults using `gen_random_uuid()`.
- JSONB columns/defaults and `BYTEA` attachment data.
- PostgreSQL regular-expression operator `~` and partial indexes with `WHERE`.
- `VALUES` table expressions used to seed Free Fire packages.

These are not safely portable by changing only parameter placeholders.

## USD shadow conversion is a separate PostgreSQL-only migration

The files `database/migrations/20261206_usd_wallet_preparation.sql` and `database/migrations/20261206_usd_wallet_shadow_conversion.sql` are PostgreSQL scripts. The second file creates PL/pgSQL functions, uses `pg_advisory_xact_lock`, `LOCK TABLE`, `GET DIAGNOSTICS ... ROW_COUNT`, `JSONB`, `RETURNING`, and PostgreSQL-specific casts and exception handling.

Do not execute either file on MySQL. The shadow-conversion procedure must be separately designed and tested for MySQL transactions and locking. This work must not change the live BDT wallet, exchange rate, historical ledger, supplier pricing, or existing order amounts as a side effect.

## Application result-contract requirements

The current app expects the `pg` result contract:
- SELECT results in `result.rows`.
- row counts in `result.rowCount`.
- insert/update values returned by SQL `RETURNING`.
- pooled clients with `connect()`, transaction statements, and `release()`.

A `mysql2/promise` adapter must explicitly preserve or deliberately replace each of these contracts. MySQL insert IDs, affected-row counts, duplicate-key errors, and SELECT result arrays differ. Every route using transactions or `RETURNING` needs coverage.

## Minimum verification gate before any production cutover

1. Complete a table/column inventory from every startup migration and every SQL statement.
2. Implement the MySQL pool/transaction adapter and convert SQL in small reviewed groups.
3. Add automated tests for SELECT shape, insert IDs, update counts, duplicate errors, rollback, and concurrent wallet/order operations.
4. Run the complete application test suite and all syntax checks.
5. Test against an actual MySQL 8 server, not only mocked queries.
6. Obtain a fresh, readable PostgreSQL export. The previous Neon access attempt returned quota-exceeded/HTTP 402, so no NEXORA data export has been verified.
7. Import into MySQL and compare per-table row counts, user IDs, wallet totals, commission totals, pending requests, order statuses, and support attachment byte lengths.
8. Smoke-test registration, login/session persistence, Google OAuth callback, deposits, withdrawals, orders, supplier API calls/callbacks, admin pages, referrals, and support attachments.
9. Only after all checks pass, schedule a cutover while keeping the existing Render/PostgreSQL system available for rollback.

## Current state

- The `mysql-migration` branch is isolated from `main`.
- `database/schema.mysql.draft.sql` is a draft, not a verified migration.
- An isolated MySQL adapter exists at `server/mysql-adapter.js`, but it is not wired into the application and no application query has been converted.
- No MySQL database has been provisioned or tested from this workflow.
- No PostgreSQL data has been exported or imported.
- Do not deploy this branch or point users to it yet.


## Test coverage and draft-schema caveats

The branch currently has two test files: `test/currency.test.js` for integer currency arithmetic and `test/mysql-adapter.test.js` for isolated adapter behavior. The GitHub Actions run for commit `03c77d0d19c501cc463e36aa08c96030d5409fd1` completed successfully, including `npm test` and backend/admin syntax checks. These tests do not exercise converted application SQL, user registration, wallet concurrency, supplier callbacks, or an actual MySQL server.

The MySQL schema draft also contains standalone `ALTER TABLE ... ADD COLUMN` statements without idempotent guards. It is intended for a clean draft database only and must not be rerun blindly. Before release, convert it into ordered versioned migrations with a schema-version table and validate a second run as a no-op.

The startup chain's legacy-service archival update and Free Fire seed statements are application behavior, not merely schema setup. Their effects must be preserved intentionally during conversion; they must not be accidentally executed against production data as part of a test.


## Isolated adapter groundwork (not active in the app)

An isolated `server/mysql-adapter.js` module and `test/mysql-adapter.test.js` were added on this branch, and `mysql2` was added as a dependency. The adapter normalizes basic mysql2 SELECT/write results and exposes connection transaction primitives. It is not imported by `server/index.js`; the live application therefore continues to use `pg` and PostgreSQL.

Important unresolved compatibility work:
- PostgreSQL `RETURNING` must be rewritten route-by-route; the adapter does not emulate it.
- SQL placeholders, JSONB operators/casts, ILIKE, interval syntax, upserts, UUID defaults, and PostgreSQL DDL remain unconverted.
- Error-code mapping and exact transaction behavior still need route-level tests.
- The adapter tests passed in the GitHub Actions run for commit `03c77d0d19c501cc463e36aa08c96030d5409fd1`. No real-MySQL integration run has been performed. Mock tests alone cannot prove MySQL compatibility.


## Latest static SQL inventory (migration branch)

A source scan of `server/index.js` found approximately 407 literal `pool.query` / `client.query` call sites. The scan identified:
- 36 SQL strings containing `RETURNING`.
- 14 strings containing `FOR UPDATE`.
- 13 strings containing `ON CONFLICT`.
- 63 strings containing PostgreSQL-style casts.
- 5 strings containing `ILIKE`.
- 6 strings containing PostgreSQL interval syntax.

These are static source-scan counts, not a complete SQL parser or proof that each call site is unique at runtime. They show why a global placeholder replacement is unsafe. Conversion must preserve row-locking, transaction boundaries, returned row values, and duplicate handling route by route.

## Adapter follow-up

The adapter now validates the MySQL URL and uses the text protocol for parameter-free statements such as transaction commands and DDL, while using prepared execution when parameters are supplied. Eight focused adapter tests are present. GitHub Actions is configured to run `npm test` on pushes to `mysql-migration`; the run for commit `03c77d0d19c501cc463e36aa08c96030d5409fd1` passed. A later documentation-only commit is still running.


## Latest schema and query inventory documents

- `docs/MYSQL_SQL_INVENTORY.md` lists query-call lines flagged by a static scan for PostgreSQL-specific SQL patterns. It is a triage aid only; it is not a full SQL parser and does not mark any route as converted.
- `docs/MYSQL_SCHEMA_COVERAGE.md` compares table names in the PostgreSQL base schema, MySQL draft, and literal runtime CREATE/ALTER statements. The draft includes the base-schema table names and the runtime table names found by this limited scan, but this is not proof of column-level or behavioral completeness.
- The current MySQL draft must remain draft-only. Numbered migrations should not be generated until every runtime column, index, constraint, default, seed action, and query dependency has been checked.


## CI verification — 2026-12-20

The GitHub Actions workflow `Validate NEXORA code` completed successfully for the latest documentation commit `f448c2ecc6636ee339620241912b1930fc7d1da6` (run [50655395207](https://github.com/mdsakilhossen7011-ship-it/nexora-smm/actions/runs/50655395207)). This confirms the repository's configured syntax checks and Node test suite passed on that commit. It does **not** confirm MySQL server compatibility, full route behavior, or data migration correctness.

## First low-risk route reviewed

`GET /api/health` currently executes PostgreSQL-compatible `SELECT 1` and returns a connected status. This route is a candidate for an isolated MySQL smoke test after a real MySQL endpoint is available. It has not been switched to MySQL, because the production application pool remains PostgreSQL and no verified target MySQL connection is available.


## Runtime schema gap audit

A focused review of the startup DDL chain is documented in [MYSQL_RUNTIME_SCHEMA_GAPS.md](MYSQL_RUNTIME_SCHEMA_GAPS.md). It identifies missing runtime indexes, a partial unique deposit constraint that needs a MySQL-specific design, omitted referral-code backfill and seed/cleanup behavior, and non-rerunnable ALTER statements in the draft. These must be resolved before any schema is applied.
## Status correction — 2026-12-21

This document's earlier statements that the MySQL route modules are not mounted and that only adapter tests exist are historical findings and have been superseded by the current branch:

- An isolated opt-in MySQL runtime now mounts the MySQL route registry; it does not replace the PostgreSQL production entry point.
- The runtime restores maintenance mode, Free Fire artwork proxying, Android app script headers, and authentication guards for administrator/support pages. Public static serving is allowlisted so repository files are not exposed.
- A fake-pool runtime smoke test and HTTP security tests pass in GitHub Actions. The latest confirmed security run completed 216 tests with no failures.
- This still is not a production-ready migration: the MySQL route smoke test does not execute every endpoint against populated tables, schema column parity is incomplete, the Neon production branch returns HTTP 402 due to quota, and no NEXORA Jinix MySQL database or verified data export/import exists.

Use the newer docs/MYSQL_CONVERSION_AUDIT.md and docs/MYSQL_RUNTIME_SCHEMA_GAPS.md for the current release gates.