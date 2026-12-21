# MySQL migration audit — NEXORA SMM

Branch: `mysql-migration`

This is a preparation branch only. Production `main` and the Render service remain unchanged.

## Runtime status

- `server/index.js` still creates a PostgreSQL `pg.Pool` from `DATABASE_URL`.
- The MySQL adapter and auth, wallet, and money-request helpers are isolated and are not wired into the app.
- Do not set a MySQL production connection string or deploy this branch yet.
- MySQL schema and helper integration tests use disposable MySQL 8 databases in CI.

## PostgreSQL conversion inventory (server/index.js)

The current source contains approximately:

| PostgreSQL-specific construct | Occurrences |
| --- | ---: |
| Positional `$1`-style parameters | 491 |
| `RETURNING` | 37 |
| `ON CONFLICT` | 13 |
| PostgreSQL casts (`::jsonb`, `::text`, etc.) | 101 |
| `ILIKE` | 25 |
| Aggregate `FILTER (...)` | 16 |
| PostgreSQL interval literals | 6 |
| `BYTEA` / `JSONB` references | 38 |
| `FOR UPDATE` / `FOR SHARE` | 24 |

These counts are an inventory, not a conversion-completion measure.

## Required conversion order

1. Shared database lifecycle and transaction interface, including pool shutdown and error normalization.
2. Auth/session routes and maintenance middleware; verify cookie/session expiry and Google sign-in.
3. Money routes: deposit uniqueness, withdrawal reservation, admin approve/reject, wallet ledger and audit records.
4. Order creation, provider callbacks, refill/cancel, refunds, and admin reconciliation. These require strict atomic balance/order updates.
5. Admin user/service/referral/settings/announcement/notification routes.
6. Support tickets, messages and attachment storage; PostgreSQL BYTEA must become a verified MySQL binary representation.
7. Background cleanup and health checks.
8. Full schema parity, idempotent migrations, seed data, and data migration rehearsal.

## Important schema/data checks still required

- Existing-user referral-code backfill and referral indexes.
- Ticket message and other missing indexes.
- Singleton settings rows and safe idempotent seed data.
- MySQL replacement for PostgreSQL partial unique indexes; deposit transaction uniqueness is drafted with a generated key and integration-tested.
- Review all PostgreSQL-only DDL and USD shadow-balance migration logic.
- Confirm all foreign keys, unique constraints, collations, numeric precision, JSON and binary columns.
- Export and reconcile all production rows only after Neon access is restored and a MySQL target is ready.

## Verification gate before cutover

- All unit and MySQL 8 integration tests pass.
- No PostgreSQL-only SQL remains in active application routes.
- Auth, wallet, money, order, supplier, support, admin and public API smoke tests pass against MySQL.
- Row counts and financial totals reconcile between source and target.
- A restorable pre-cutover backup is verified.
- Explicit owner approval is received before production environment changes or deployment.
