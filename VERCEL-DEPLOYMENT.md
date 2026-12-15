# Vercel deployment — Turso-backed Express runtime

This project uses Vercel's native Express detection for the root `server.js` entry point, which exports the Express app. Vercel serves files under `public/` from its CDN; the Express app handles API routes.

## Required Vercel settings

- Root Directory: repository root.
- Framework Preset: Other.
- Node.js version: 22.x (also declared in `.nvmrc` and `package.json`).
- Build command: leave empty unless Vercel requires a command.
- Output Directory: leave empty.
- Install command: `npm install` (or `npm ci` when the committed lockfile is present).
- Vercel detects the root `server.js` Express app; do not add a catch-all rewrite to an extra API wrapper.

## Required Production environment variables

Set these in Vercel → Project → Settings → Environment Variables, selecting **Production** (and Preview/Development if desired):

- `TURSO_DATABASE_URL`: the libSQL database URL, for example `libsql://your-db-name.turso.io`.
- `TURSO_AUTH_TOKEN`: the database authentication token.
- `SESSION_SECRET`: a unique random string with at least 32 characters.
- `OWNER_PASSWORD`: a unique initial owner password with at least 12 characters. It is used only if the owner account does not already exist in the database.
- `OPENAI_API_KEY`: server-side API key for AI features. Never add it to frontend code or commit it to GitHub.

Optional:
- `OWNER_EMAIL`, `OWNER_NAME`
- `OPENAI_ANALYSIS_MODEL`, `OPENAI_QUICK_MODEL` (defaults to `gpt-6.3-astra`)
- SMTP settings: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`
- `APP_BASE_URL` (set to the public HTTPS app URL)

After adding or changing variables, trigger a new Production deployment. Existing owner passwords are not overwritten when the owner already exists in Turso.

## Verify after deployment

1. Open `https://YOUR-DOMAIN/api/health`. It should return JSON with `server: "online"` and `database: "connected"`. `aiConfigured` reports whether the API key is present; it does not prove the key has credits or that the provider will accept a request.
2. Sign in with the existing owner account.
3. Test session persistence by refreshing and opening a second page.
4. Test one short transcription and one Quick Answer request.
5. Check Vercel → Deployments → latest deployment → Functions/Runtime Logs if any route fails.

## Important notes

- The health endpoint reports the web server separately from database and AI configuration. A missing key or exhausted provider quota must not be presented as the web server being offline.
- The app stores account records and sessions in Turso. Meeting history remains in browser local storage and does not automatically sync across devices.
- The current meeting capture sends six-second audio segments to the transcription endpoint. It is incremental chunk transcription, not a continuous Realtime/WebSocket session. Network/provider failures are retried up to three times per segment.
- Browser speech recognition in AK Quick Answer varies by browser, operating system, microphone and network. It can automatically submit clearly detected questions; it cannot guarantee recognition of whispers or distant speech. Keep the page visible and obtain participant consent.
- Browser speech synthesis uses the browser/operating system's selected audio output. The web app cannot reliably force all browsers to a specific headset without device support.
- API usage, including transcription, model inference and web search, is billed separately by the AI provider. A code change cannot replenish exhausted credits.
- The previous SQLite database cannot be imported unless its original file is recovered and exported separately.
