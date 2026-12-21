# NEXORA SMM — MySQL migration audit

Status: INCOMPLETE / NOT FOR PRODUCTION.

Target branch: `mysql-migration`
Production branch and Render service were not changed.

## Confirmed application/database dependencies

A static scan of `server/index.js` found approximately:
- 491 PostgreSQL positional parameter references (`$1`, `$2`, etc.).
- 37 `RETURNING` clauses.
- 101 PostgreSQL casts (including JSONB and text casts).
- 16 `FOR UPDATE` clauses.
- 13 `ON CONFLICT` clauses.
- 25 pooled-client acquisition sites.
- 63 `rowCount` checks and 209 `.rows` result accesses.

These need deliberate conversion to MySQL2 semantics. A blind placeholder replacement is unsafe because some SQL strings contain casts, JSON operators, conditional expressions, transaction locks, and statements whose returned row shapes are relied on by the application.

## Schema parity findings

The original `database/schema.sql` does not describe the complete runtime schema. The server's startup initialization and the USD wallet migrations also create/alter:
- `site_settings`
- `payment_settings`
- `notifications`
- `ff_reseller_webhook_events`
- `real_ads_orders`
- `platform_currency_settings`
- `currency_conversion_batches`
- additional USD shadow columns on wallets, commissions, ledger, services, orders, and money requests.

A MySQL draft schema was expanded to include these objects and its USD/provider columns are now defined inline. CI applies the schema twice to an empty disposable MySQL 8.4 database successfully. It remains a draft because it has not been checked against every runtime query/column or a representative copy of production data.

## Required work before a safe release

1. Introduce a database adapter using `mysql2/promise` with pool and transaction APIs compatible with the app's existing call sites.
2. Convert all PostgreSQL SQL deliberately: placeholders, casts, JSON, case-insensitive search, UUID generation, conflict handling, `RETURNING`, interval expressions, partial indexes, and row-lock syntax.
3. Preserve the exact row/affected-row contract expected by every route; add explicit tests for inserts, updates, duplicate errors, and transaction rollback.
4. Finish column/index/constraint parity checks for the MySQL 8 schema, including versioned upgrades for existing databases.
5. Run automated tests and endpoint smoke tests against a real MySQL 8 instance.
6. Export the current PostgreSQL data, transform UUID/JSON/BYTEA/timestamps safely, import into MySQL, and verify row counts and financial totals.
7. Keep Render/PostgreSQL live until login, balances, deposits, withdrawals, orders, supplier callbacks, admin, and support are verified on the new host.

## Safety

Do not point production traffic at this draft. Do not delete or disable the current PostgreSQL database. A schema file alone does not migrate existing accounts or balances.
