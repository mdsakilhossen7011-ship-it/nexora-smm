# NEXORA MySQL runtime schema gaps — static audit

Branch: mysql-migration

This audit compares the startup DDL chain in server/index.js (around lines 1440–1500) with database/schema.mysql.draft.sql. It is a manual/static review, not a live MySQL validation.

## Confirmed startup objects that need explicit MySQL migration handling

| PostgreSQL startup behavior | MySQL draft status | Required treatment |
|---|---|---|
| users.referral_code backfill from UUID for existing users | Separate idempotent MySQL data migration added | Integration test verifies NULL-only backfill and preservation of existing codes |
| Unique index on upper(referral_code) | Draft has a UNIQUE column under case-insensitive collation | Verify actual Jinix collation and duplicate data first; do not assume exact parity |
| users_referred_by_idx | Added inline to the MySQL draft users table | Verified by the MySQL 8 schema integration test |
| ticket_messages_created_at_idx | Added inline to the MySQL draft ticket_messages table | Verified by the MySQL 8 schema integration test |
| Partial unique index on money_requests(method, lower(trx_id)) for deposits with non-null trx_id | Represented by a stored generated `deposit_trx_key` column plus a unique index | Check existing duplicate deposit transactions before importing; the generated-column strategy is covered by the disposable MySQL 8 schema test |
| Legacy SMMEXO/provider-service cleanup UPDATE | Not represented | Decide whether this historical data cleanup is still required; do not silently run it during import |
| Free Fire package seed inserts | Separate idempotent MySQL data migration added for all six packages | Integration test runs migration twice and verifies exactly six expected packages |
| Default singleton rows for crypto payment, money request, referral and currency settings | Idempotent INSERT IGNORE seeds included | Verified by the MySQL 8 schema integration test; existing values are preserved |

## Important schema parity observations

- MySQL draft support_attachments.data uses LONGBLOB, suitable for binary attachment payloads, but byte-for-byte round-trip testing is still required.
- Runtime startup expands payment_settings.account_number to 120 characters. The draft already uses 120.
- Runtime permits money-request methods bkash, nagad, rocket, upay, usdt_bep20, and binance_pay; the draft includes these values.
- Runtime startup adds provider metadata columns to services and provider_remains / provider_error to orders; the draft includes them.
- The draft contains standalone ALTER TABLE ... ADD COLUMN statements. They are not idempotent and will fail if run twice. Convert them into versioned migrations with schema-version tracking before any execution.
- The MySQL draft has been executed twice consecutively against a disposable MySQL 8.4 database in CI. This validates fresh-database creation and reapplication only; no live Jinix database or imported production data has been tested.

## Safe next steps

1. Add versioned upgrade migrations for existing MySQL databases; the fresh-install schema itself is now rerunnable.
2. Add missing indexes and carefully model the partial unique deposit constraint.
3. Move all backfills and seed operations into separate reviewed migrations.
4. Test migration twice on an empty disposable MySQL 8 database and once on a representative copy.
5. Only then test app queries and import a verified Neon export.

Safety: Do not apply this draft to the live Jinix database. Do not change Render, Neon, production data, or the main branch as part of this audit.


## Follow-up applied — 2026-12-21

- Added `users_referred_by_idx` as an inline index in the MySQL users table. It is intentionally inline because MySQL 8 does not support PostgreSQL-style `CREATE INDEX IF NOT EXISTS`.
- Added an integration assertion for that index.
- Added the `ticket_messages_created_at_idx` assertion and checks for exactly one row in the five singleton settings tables.
- The schema integration test applies the complete draft twice against a disposable MySQL 8 database. Latest CI status must be checked on the current branch head; older failed runs for the removed duplicate compatibility test are historical and not current-head failures.

Still outstanding: referral-code backfill, Free Fire seed parity, legacy provider-service archival decision, and a full runtime schema/data comparison. Do not execute the draft on Jinix or production.


## Startup data migration added — 2026-12-21

Added `database/migrations/mysql/20261221_startup_data_backfill.sql`:
- Backfills only NULL referral codes using the same UUID-derived `NX` code shape as PostgreSQL; existing referral codes are never overwritten.
- Adds the six Free Fire package rows only when the same category/name does not already exist.
- Does not touch balances, orders, sessions, supplier configuration, or legacy SMMEXO services.

The MySQL schema integration test now runs this data migration twice against the disposable database, verifies the expected generated referral code, verifies a pre-existing code remains unchanged, and confirms all six package rows exist exactly once.

Legacy SMMEXO archival remains intentionally excluded pending explicit review of current service/order references. The migration files remain draft-only and have not been applied to Jinix or production.
