# NEXORA PostgreSQL → MySQL migration audit

**Checked:** 2026-12-21  
**Working branch:** `mysql-migration`  
**Production:** Render + Neon PostgreSQL remains unchanged.

## Implemented on the migration branch

- Dedicated MySQL runtime: `server/mysql-runtime.js`, started with `npm run start:mysql`. The existing PostgreSQL `server/index.js` remains intact as the production/rollback runtime; the MySQL runtime uses the parallel MySQL route modules instead of loading that PostgreSQL implementation.
- Central MySQL route registry with 25 route modules. Automated route-coverage tests check that every literal PostgreSQL `/api/` route has a MySQL counterpart. MySQL-specific source is scanned for PostgreSQL-only SQL syntax.
- MySQL schema draft and versioned migration files. CI checks the PostgreSQL baseline, migration and startup declarations against MySQL table/column/type/nullability/foreign-key parity. The migration runner is repeatable and records checksums in `schema_migrations`.
- Guarded data importer: `scripts/mysql-import-postgres.js`. Dry-run is the default. It checks source/target table and column parity, known uniqueness and length risks, copies in batches, preserves the migration ledger and intentional MySQL-only target tables, verifies row counts and foreign keys, and rolls back failed target imports. Support attachments are imported one row at a time to reduce packet-size risk.
- MySQL runtime connections initialize their session time zone to UTC. This keeps expiry and timestamp comparisons consistent with PostgreSQL data imported as UTC `DATETIME` values.

## Automated verification

<badge color="success">238 tests passed · 0 failed · 0 skipped</badge>

GitHub Actions run [50741825997](https://github.com/mdsakilhossen7011-ship-it/nexora-smm/actions/runs/50741825997), commit `f6cd03a32cfa9cfb9742f329f8f7cccf071791a3`, completed successfully against disposable PostgreSQL 16 and MySQL 8.4 services.

The data-import integration fixture:
- Builds the PostgreSQL base schema, applies both PostgreSQL migrations and replays the runtime startup DDL/seeds.
- Checks the full PostgreSQL source table and column set against MySQL.
- Imports user/password/referral data and proves an imported, unexpired session can still authenticate through the MySQL runtime.
- Verifies wallet BDT/USD balances and spending, commission balances, wallet-ledger amounts, order charges, money-request totals, service pricing/costs, support attachment byte totals, JSONB audit data, foreign keys, row counts and the USD/BDT platform rate.
- Confirms target-only MySQL operational tables and the migration ledger are preserved.

These are disposable fixture tests. They do not prove the actual Neon production dataset has been exported or restored.

## Live blockers — not yet completed

1. **Neon source access:** the NEXORA production branch currently returns HTTP 402 (quota exceeded) when its database structure is requested. Neon reports the quota reset date as **2027-01-01**. No fresh production dump or live row export has been obtained.
2. **Jinix target:** a dedicated NEXORA Jinix MySQL database and connection have not yet been provisioned or verified.
3. **Live integrations:** Google OAuth and external SMMCoder/FF supplier network checks still need to be performed against the restored target.
4. **Production data verification:** no real users, sessions, balances, deposits, withdrawals, orders or support history have been copied. Critical financial totals have only been compared in the disposable fixture, not against production.
5. **Cutover:** no production environment variable, Render service, DNS, or live deployment has been changed.

## Safe next sequence

1. Restore Neon source access or obtain a fresh, verified PostgreSQL dump. The backup commands are in `docs/JINIX_MYSQL_DEPLOYMENT.md`.
2. Create a dedicated Jinix MySQL database/user and set `MYSQL_DATABASE_URL` privately. Keep the PostgreSQL source URL separate as `SOURCE_DATABASE_URL`.
3. Run `npm run db:mysql:migrate` only on the dedicated empty migration target.
4. Run `npm run db:mysql:import` first (dry-run). Review all table/column checks and row counts.
5. Only after the backup and dry-run are verified, use the explicit `--apply --replace-target --confirm-target=DATABASE_NAME` command on that dedicated target.
6. Run the full route, OAuth, supplier, session and financial regression against the restored data.
7. Keep Render/Neon live until the owner explicitly approves a cutover.

**Important:** the PostgreSQL `server/index.js` is intentionally not rewritten or replaced. It remains the untouched production fallback. The separate `start:mysql` runtime is the migration target. No production data import or cutover has happened yet.
