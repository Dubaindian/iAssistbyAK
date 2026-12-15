# Vercel deployment — Turso-backed runtime

The app uses Turso/libSQL for account data and server-side sessions so Vercel
Functions do not depend on a writable local database file or in-memory sessions.

Required Vercel environment variables:
- `TURSO_DATABASE_URL`
- `TURSO_AUTH_TOKEN`
- `SESSION_SECRET` (32+ characters)
- `OWNER_PASSWORD` (12+ characters; only used when creating the owner in an empty database)

The first request creates missing tables with `CREATE TABLE IF NOT EXISTS` and
creates the reserved owner account only if it does not already exist. Existing
Turso rows are not dropped or overwritten by schema setup. Keep the project on
Node.js 22.x (also declared in `.nvmrc` and `package.json`) for a consistent
runtime.

The previous Vercel deployment could not open its bundled SQLite file, and no
legacy `data.sqlite` file is present in this checkout. Consequently, this change
cannot import data from an unavailable local SQLite database. If that database
contains records not already in Turso, export it from its original host and import
those records separately before relying on them.

After deploying, verify `/api/health`, owner login, session persistence across
separate requests, and the owner approval/code-management routes. Meeting history
remains browser-local as described in the README.
