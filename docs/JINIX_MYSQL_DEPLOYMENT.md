# Jinix MySQL deployment runbook

This runbook is for the isolated MySQL runtime on the `mysql-migration` branch. It does not change the existing Render/Neon production runtime.

## Required environment

Set these in the Jinix Node.js project environment:

- `MYSQL_DATABASE_URL`: `mysql://USER:PASSWORD@127.0.0.1:3306/DATABASE` (URL-encode special characters in the password).
- `SESSION_SECRET`: a private random value of at least 32 characters.
- `APP_ORIGIN`: the exact public HTTPS origin for NEXORA.
- `GOOGLE_CLIENT_ID`: the existing Google OAuth web client ID.
- `SMM_PROVIDER_API_KEY`: the existing SMMCoder API key.
- `FF_RESELLER_API_KEY`: the existing FF Reseller secret used by the provider integration.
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

## Start command

Use this command in Jinix/PM2:

```bash
npm run start:mysql
```

The runtime refuses to listen unless the startup backfill migration is recorded. It then starts the expired-support-message cleanup job.

Do not use `npm start` for the MySQL project: that remains the original PostgreSQL/Render entry point.

## Cutover safety

- Keep Render/Neon production running until a verified PostgreSQL export has been restored and all account, balance, order, deposit, withdrawal, support, admin, Google sign-in, and supplier checks pass.
- Take and verify a source ZIP, environment/API configuration backup, and PostgreSQL dump before any cutover.
- Confirm the Jinix database server version. The current CI target is MySQL 8.4; do not assume MariaDB compatibility.
- Do not point this runtime at production data until the restore/preflight plan is approved.
