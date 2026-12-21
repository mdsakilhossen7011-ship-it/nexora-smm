# Jinix MySQL deployment runbook

This runbook is for the isolated MySQL runtime on the `mysql-migration` branch. It does not change the existing Render/Neon production runtime.

## Required environment

Set these in the Jinix Node.js project environment:

- `MYSQL_DATABASE_URL`: `mysql://USER:PASSWORD@127.0.0.1:3306/DATABASE` (URL-encode special characters in the password).
- `SESSION_SECRET`: a private random value of at least 32 characters.
- `APP_ORIGIN`: the exact public HTTPS origin for NEXORA.
- `GOOGLE_CLIENT_ID`: the existing Google OAuth web client ID.
- `SMM_PROVIDER_API_KEY`: the existing SMMCoder API key.
- `SMM_PROVIDER_BASE_URL`: optional; defaults to `https://smmcoder.com/api/v2`.
- `FF_RESELLER_API_KEY`: the existing FF Reseller secret used by the provider integration.
- `MYSQL_CONNECTION_LIMIT`: optional; defaults to `5`.
- `SESSION_COOKIE_SECURE`: optional; production cookies are secure automatically when `NODE_ENV=production`.
- `NODE_ENV=production`.
- `PORT`: use the port assigned by Jinix; do not hardcode a public port.

Do not put a MySQL URL in `DATABASE_URL`. That variable remains reserved for the untouched PostgreSQL runtime.

## First database setup

From the project directory, after the MySQL database and user exist:

```bash
npm ci
npm run db:mysql:migrate
```

The versioned migration runner creates the initial schema and applies the startup backfill. It records checksums in `schema_migrations`; rerunning an unchanged migration is a no-op, while an edited applied migration is rejected.

## Backup before import

Before using the importer, create and verify a separate PostgreSQL dump from the source. On Android Termux, first run `termux-setup-storage` once if Downloads storage is not linked, then:

```bash
read -r -s -p "Neon connection URL: " SOURCE_DATABASE_URL
printf '\n'
BACKUP="$HOME/storage/downloads/nexora-postgres-backup-$(date +%F).dump"
pg_dump --format=custom --no-owner --no-acl "$SOURCE_DATABASE_URL" -f "$BACKUP" || exit 1
pg_restore --list "$BACKUP" >/dev/null || exit 1
sha256sum "$BACKUP"
unset SOURCE_DATABASE_URL
```

Keep the dump and checksum somewhere outside the Jinix database, then upload the dump to the Jinix project before importing. Do not proceed if `pg_dump` fails or `pg_restore --list` cannot read the archive. The importer also refuses write mode unless `--source-backup-verified` is explicitly supplied after this check.

## PostgreSQL data import

For the data import only, set `SOURCE_DATABASE_URL` to the existing PostgreSQL/Neon connection string. Keep it private; do not commit it or place it in the MySQL runtime's `DATABASE_URL`.

First run a non-destructive preflight:

```bash
npm run db:mysql:import
```

The default is dry-run. It checks source/target table and column parity, known case-insensitive duplicate risks, bounded token-hash lengths, and reports source/target row counts.

Only after the source export is available and the target is a dedicated migration database, the destructive replacement command is:

```bash
npm run db:mysql:import -- --apply --replace-target --source-backup-verified --confirm-target=YOUR_DATABASE_NAME
```

This replaces PostgreSQL application-table contents in the named target database, preserves `schema_migrations` and MySQL-only operational tables, copies rows in batches, and rolls back on failure. It checks table/column parity, row counts, foreign keys, and critical totals for wallets, commissions, ledger, orders, money requests, service pricing, attachment bytes, and the USD/BDT rate. It also verifies imported-session login and UTC database time. The PostgreSQL 16 → MySQL 8.4 fixture covers all 25 source tables; 240 CI tests pass. This has **not** yet been run against the live Neon database or Jinix.

## Start command

Use this command in Jinix/PM2:

```bash
npm run start:mysql
```

The runtime refuses to start background jobs unless both the initial schema migration and startup backfill are recorded. It then starts the expired-support-message cleanup job.

Do not use `npm start` for the MySQL project: that remains the original PostgreSQL/Render entry point.

## Cutover safety

- Keep Render/Neon production running until a verified PostgreSQL export has been restored and all account, balance, order, deposit, withdrawal, support, admin, Google sign-in, and supplier checks pass.
- Before Google sign-in cutover, add the final Jinix HTTPS origin to the existing Google OAuth client's authorized JavaScript origins; keep the Render origin until the new origin is verified.
- Take and verify a source ZIP, environment/API configuration backup, and PostgreSQL dump before any cutover.
- Copy the current Render environment values for `SESSION_SECRET`, `GOOGLE_CLIENT_ID`, `SMM_PROVIDER_API_KEY`, `SMM_PROVIDER_BASE_URL` (if customized), and `FF_RESELLER_API_KEY` into Jinix's private environment settings. Keep secrets out of GitHub, `.env.example`, and ChatGPT messages; do not replace the PostgreSQL `DATABASE_URL` with the MySQL URL.
- Confirm the Jinix database server version. The current CI target is MySQL 8.4; do not assume MariaDB compatibility.
- Do not point this runtime at production data until the restore/preflight plan is approved.
