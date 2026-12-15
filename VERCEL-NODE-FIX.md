# Release 1.3.3 — Vercel Node runtime build fix

- Pin Node.js to 22.x in `package.json`.
- Add `.nvmrc` with Node major version 22.
- Document the Vercel setting and clear-build-cache redeploy steps.
- Clarify that SQLite persistence must be migrated to managed PostgreSQL before
  production use on Vercel.

This release does not claim to complete the PostgreSQL migration.
