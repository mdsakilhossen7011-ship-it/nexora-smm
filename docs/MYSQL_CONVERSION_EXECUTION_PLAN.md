# MySQL conversion execution plan (static review)

Branch: `mysql-migration`  
Source reviewed: `server/index.js` (1,505 lines; 158,011 characters at review time).  
Status: planning document only. No application SQL has been rewritten and no MySQL server has been exercised.

## Conversion order

Do not switch the application to MySQL in one global replacement. Convert and test in this order:

1. **Connection and query contract** — isolate the database interface, preserve SELECT rows and write metadata, normalize duplicate-key errors, and make transaction lifecycle explicit. The current adapter is not imported by `server/index.js` and does not implement PostgreSQL `RETURNING`.
2. **Read-only/simple routes** — health checks, public catalogue reads, profile reads, list/search filters. Convert casts, ILIKE, array parameters, JSON extraction, and aggregate casts explicitly.
3. **Identity and sessions** — signup, Google signup/login, password login, profile update, token/session expiry. Preserve UUID values and the exact session cookie/token hash behavior.
4. **Wallet and money requests** — convert every transaction with row locks and conditional updates. Prove no double-spend, duplicate deposit, or double-withdrawal is possible under concurrent requests.
5. **Order placement/refund/provider callbacks** — preserve idempotency, provider state transitions, refunds, provider error/remains fields, and transaction boundaries.
6. **Admin, referrals, support, attachments, ads, notifications** — preserve all role checks, audit trails, binary attachment bytes, and existing settings.
7. **Startup schema and seeds** — replace chained PostgreSQL DDL with ordered, versioned, repeat-safe MySQL migrations. Never replay legacy cleanup or seed actions without checking live data.

## High-risk SQL locations found in the current source

| Source line | PostgreSQL feature | Required MySQL treatment |
|---:|---|---|
| 199, 268, 308, 368, 408, 486, 564, 582, 655 | `RETURNING` | Separate write from follow-up SELECT or use insertId only where semantics are identical; handle concurrency carefully. |
| 248, 589, 620, 651–652, 812, 830, 838, 1128 | `FOR UPDATE` | Keep inside InnoDB transactions; verify indexes and lock scope. |
| 389–390, 655, 1201, 1330 | `ON CONFLICT` | Use correct `ON DUPLICATE KEY` / insert-ignore semantics; preserve conflict target and update behavior. |
| 202, 430, 467, 665, 859, 1277 | JSONB casts / JSON data | Store valid JSON and bind strings/objects consistently; remove PG casts. |
| 936, 1277, 1394 | `::text`, `ILIKE`, aggregate casts | Use explicit nullable predicates, case-insensitive collation or LOWER/LIKE, and numeric casts where needed. |
| 1111, 1128, 1132 | `ANY(...::uuid[])` | Use a validated dynamic placeholder list or a temporary table; do not interpolate user values. |
| 167, 276, 313, 331, 382, 430 | PostgreSQL interval syntax | Use MySQL `INTERVAL n UNIT` syntax with fixed units or bound numeric values. |
| 1458–1474 | `gen_random_uuid()`, UUID, JSONB, BYTEA, TIMESTAMPTZ | Replace DDL with MySQL 8 types/defaults and application-generated UUIDs where needed. |
| 1475 | `BYTEA` and `ADD COLUMN IF NOT EXISTS` | Use LONGBLOB and a migration-version check; avoid assuming all MySQL versions support identical DDL. |
| 1486 | PostgreSQL legacy SMMEXO cleanup | Decide explicitly whether to preserve historical rows and disable only the intended legacy records. |

## Concrete correctness traps

- `UPDATE ... RETURNING` currently supplies values used in refund and order response logic. A MySQL write header alone is not an equivalent result.
- `ON CONFLICT(id) DO NOTHING RETURNING ...` at the order placement path is an idempotency boundary. Replacing it with a generic upsert can accidentally overwrite an existing order or duplicate a provider submission.
- `ANY($1::uuid[])` appears in bulk service update paths. The replacement must validate array size and use bound parameters.
- `ILIKE` behavior depends on MySQL collation. Do not silently change case/accent matching.
- `FOR UPDATE` is safe only when the full read/check/write sequence stays on the same connection and transaction.
- JSON payloads, support attachment BLOBs, money values, timestamps, and UUIDs need round-trip tests.
- The startup chain at lines 1458 onward performs schema creation, alterations, seeds, and legacy cleanup. It must not run as an uncontrolled sequence during each app start after conversion.

## Minimum acceptance tests before any cutover

1. MySQL 8 integration tests against an empty database and a second run against the already-migrated database.
2. Signup/login/Google login and persistent sessions.
3. Concurrent wallet debits, concurrent duplicate deposit submissions, and concurrent withdrawal review.
4. Order submission retry and duplicate provider callback; prove one supplier order and one wallet debit.
5. Refund and cancellation preserve original BDT/USD amounts and ledger history exactly.
6. Admin role checks, referral commission, support ticket history and attachment byte-for-byte round trip.
7. Compare PostgreSQL export to MySQL import: row counts per table, primary IDs, wallet/commission balances, ledger sums, pending money requests, order statuses, and attachment lengths.
8. Smoke test both suppliers without placing paid customer orders; use controlled test fixtures or supplier sandbox if available.

## Safety boundary

The production Render app, Neon database, and default branch must remain unchanged until all acceptance tests pass and the user explicitly approves a cutover. This plan does not authorize deployment, data deletion, live schema changes, or a merge.


## Progress update — 2026-12-21

The original status paragraph above is historical and must not be read as the current branch status. Since that review, the `mysql-migration` branch has gained isolated, MySQL-specific route modules and focused tests for authentication/session handling, order placement and synchronization, wallet/money requests, public services, customer/admin orders, admin users/services/settings, referrals, support, content, developer activity, real-ads, FF reconciliation, admin money-request reads, and currency preview.

Recent GitHub Actions runs for the following changes completed successfully:
- `79aa9d64` — admin money-request list query fix.
- `6b7ccd47` — public platform-currency endpoint tests.
- `584368c8` — public platform-currency endpoint.
- `622516ab` — admin platform-currency preview route.
- `8923ae42` — currency preview route tests.

These modules remain isolated: they are not registered in the production PostgreSQL app, and passing mocked/unit tests is not proof of real MySQL server compatibility. The app entry point still imports `pg` and uses PostgreSQL. No NEXORA Jinix MySQL database has been created or connected, and no verified Neon export is available.

### Updated immediate gates

1. Continue converting and testing the remaining PostgreSQL-only endpoints (including provider/admin utilities and Free Fire UID/catalogue flows) as isolated MySQL modules.
2. Finish a route-registration plan and replace the PostgreSQL startup DDL/seed chain with versioned, repeat-safe MySQL migrations.
3. Verify every schema column, index, constraint, seed, and backfill against the actual PostgreSQL runtime behavior.
4. Obtain and verify a fresh NEXORA PostgreSQL dump; the previous Neon API attempt returned HTTP 402/quota exceeded.
5. Provision a separate Jinix MySQL database for NEXORA and run schema + full integration tests there. Do not use Amanzo's PostgreSQL database.
6. Compare imported data and run complete account, wallet, order, provider, admin, support, and attachment smoke tests before requesting cutover approval.

The original safety boundary remains unchanged: do not merge, deploy, change Render environment variables, modify live databases, or switch users until all gates pass and the user explicitly approves.

## Progress update — 2026-12-21 (continued)

Additional isolated MySQL conversion work:
- `server/mysql-free-fire-uid-route.js` and `test/mysql-free-fire-uid-route.test.js`: Free Fire UID verification using the configured FF Reseller client, input validation, safe supplier error handling, and rate limiting. Both related CI runs completed successfully.
- `server/mysql-ff-catalogue-route.js` and `test/mysql-ff-catalogue-route.test.js`: admin-only import of the 32 configured Free Fire Reseller catalogue packages. Existing supplier tags are skipped, imports are transactional and audited, and every new package is disabled until an admin sets a customer selling price and enables it. Both related CI runs completed successfully.
- `server/mysql-developer-api-route.js` and `test/mysql-developer-api-route.test.js`: MySQL port of the public `POST /api/v2` developer API actions (`services`, `balance`, `status`, `add`), API-key validation and last-used tracking, owner-scoped order lookup, USD/BDT display behavior, and delegation of order creation to the shared MySQL order handler.
- `registerMysqlOrderCreateRoutes` now returns its reusable `createOrder` handler as well as registering `POST /api/orders`, so the developer API can share the same transactional order/supplier/refund logic instead of duplicating it.

The developer API and reusable order-handler tests are committed on `mysql-migration`; their latest GitHub Actions checks were still running at the time of this update. These endpoints remain isolated and are not wired into the app entry point. No MySQL production cutover has occurred.


## Progress update — 2026-12-21 (provider callbacks and sync)

- The developer API (`/api/v2`) and shared MySQL order handler checks subsequently completed successfully.
- Added `server/mysql-ff-webhook-route.js` and focused tests. The isolated callback route validates the HMAC token with a timing-safe comparison, checks the order belongs to a supported FF Reseller UID package, records bounded callback payloads, waits for customer confirmation on successful delivery, and delegates failed-order refunds to the shared transactional/idempotent refund handler.
- Added `server/mysql-smmcoder-admin-routes.js` and focused tests for the admin supplier status and catalogue sync endpoints. New services remain disabled; existing services retain their enabled status and customer-specific fields while supplier price fields refresh; missing supplier services are not disabled or deleted.
- CI checks for the FF webhook route, SMMCoder admin routes, and their tests were queued/running at the time of this note. Do not mark them complete until GitHub Actions reports success.

These are isolated modules only. They are not wired into `server/index.js`; the live application and production database remain PostgreSQL.
