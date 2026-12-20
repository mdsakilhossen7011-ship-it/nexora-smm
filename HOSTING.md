# Deploy NEXORA SMM on a Node.js host

This project is not tied to Jinix, Render, or any one hosting dashboard. Use a host that supports Node.js 20+ and PostgreSQL.

## Standard Node.js deployment

1. Import this repository or upload its ZIP.
2. Build/install command: `npm install`
3. Start command: `npm start`
4. Set the environment variables listed below in the hosting dashboard.
5. Add a PostgreSQL database, then set its connection string as `DATABASE_URL`.
6. Apply `database/schema.sql` to the new database before starting the app.
7. Set the public website origin in `APP_ORIGIN`, then deploy.
8. Check `https://YOUR-HOST/api/health`. It must return status `ok` and database `connected`.

The app listens on the hosting provider's `PORT` automatically (default 4000).

## Required environment variables

- `NODE_ENV=production`
- `PORT` (usually supplied automatically by the host)
- `DATABASE_URL` (PostgreSQL connection string)
- `SESSION_SECRET` (a private random value at least 32 characters long)
- `APP_ORIGIN` (the exact public HTTPS origin, e.g. `https://your-app.example`)
- `GOOGLE_CLIENT_ID` (if Google sign-in is enabled)

Copy the remaining supplier/payment configuration from the existing production environment. Do not commit secrets or paste them into public files. Update Google OAuth's authorized origin/redirect settings if the public hostname changes.

## Database and account safety

A new empty PostgreSQL database does not contain existing users, balances, orders, support tickets, settings, or supplier records. Before switching traffic, restore a verified SQL backup into the new database and check the data. Do not point the live app at an empty database.

Keep the old hosting and old database active until the new deployment passes login, registration, balance, order, deposit/withdrawal, admin, support, supplier, and Google sign-in checks. Do not run two live app copies that both process supplier orders against the same database unless duplicate processing has been ruled out.

## Docker-capable hosting

This repository includes a Dockerfile. Select Docker deployment and use the repository root as the build context. Supply the same environment variables and external PostgreSQL connection string. Persistent data belongs in PostgreSQL, not inside the container filesystem.
