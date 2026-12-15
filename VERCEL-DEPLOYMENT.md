# Vercel deployment — Node runtime and database requirements

## Fix for `better-sqlite3` / Node 26 build failure

The previous package allowed any Node version `>=20`. Vercel therefore selected Node
26.15.0. The installed `better-sqlite3` version may not have a prebuilt binary for
that runtime, which triggers a native `node-gyp` compilation and fails in the build.

This release pins the project to **Node.js 22.x**, a supported LTS runtime with
better availability of compatible `better-sqlite3` prebuilt binaries.

Before redeploying:
1. In Vercel, open **Project → Settings → General → Node.js Version** and select
   **22.x** (if the setting is available).
2. Redeploy with **Clear Build Cache** enabled.
3. Confirm the build log reports Node 22.x, not Node 26.x.

The repository also includes `.nvmrc` set to `22` and `package.json` now declares
`"engines": { "node": "22.x" }`.

## Important: database persistence is a separate production blocker

This app currently uses `better-sqlite3` and writes its database to a local file.
Vercel Functions have an ephemeral/read-only deployment filesystem for application
data; a SQLite file inside the deployment is not a durable shared database.
Pinning Node 22 addresses the native-module build issue only. It does **not** make
SQLite safe for a live multi-user Vercel deployment.

Before public production use:
1. Provision managed PostgreSQL (for example, Neon or Supabase).
2. Migrate `users`, `approval_tokens`, `quick_portal_access`, and
   `temporary_access_codes` to PostgreSQL.
3. Replace `better-sqlite3` operations with a PostgreSQL client and parameterized SQL.
4. Configure a durable PostgreSQL-backed session store.
5. Add `DATABASE_URL`, `SESSION_SECRET`, `OWNER_PASSWORD`, `OPENAI_API_KEY`, and
   SMTP settings as Vercel environment variables.
6. Test owner bootstrap, registration approvals, code redemption, expiry,
   revocation, rate limits, and cross-instance sessions before public launch.

Do not treat a successful build as proof that authentication and stored data will
persist correctly in production.
