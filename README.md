# iAssist by AK

**Owner:** Ashish Kochhar (`ashishkochhar@hotmail.com`)  
**Rights notice:** © 2026 Ashish Kochhar. All rights reserved. This repository is supplied as a proprietary project. Review third-party dependency licences before redistribution.

A responsive, installable web app / PWA starter for meeting capture, audio transcription, AI meeting analysis, action tracking, and professional MoM / draft MOA generation. The owner account is provisioned from deployment secrets; no owner password is stored in this repository.


## Branding update (v1.3.2)

- The incorrect orbit inscription has been removed from the app logo.
- The exact wording **“Kochhar’s”** now appears subtly along the gold orbital arc in the SVG brand mark.
- A generated Dubai skyline login backdrop is included at `public/iassist-login-hero.png` and used behind the authentication panel. The original referenced skyline artwork was not present in the supplied files.
- The actual HTML login and signup forms remain functional controls; the artwork is decorative and does not replace authentication.

## What is included

- Responsive web workspace for desktop and mobile browsers; PWA install manifest.
- Email/password sign-in and registration requests.
- Owner-only approval dashboard; owner can approve/deny signups and assign Viewer, Editor, Enhanced Editor, or Full Access.
- **AK Quick Answer** private portal: browser speech recognition, concise researched answers using Responses API web search, source links and spoken read-back. Owner-only by default; the owner can explicitly grant/revoke this separate permission for approved users.
- Owner account reserved for `ashishkochhar@hotmail.com`; ordinary users cannot grant themselves owner status or change owner governance.
- Live microphone capture using six-second audio segments with automatic retries, plus uploaded audio transcription (25 MB maximum per upload).
- Language hints for multilingual/code-switched meetings.
- AI analysis for summary, topics, decisions, action items, milestones, risks, open questions, and suggested questions.
- Editable action register, MoM / draft MOA generation, print-to-PDF, and Word-compatible export.
- Meeting history is currently stored in the browser's local storage, not a shared team database.

## Quick start on your computer

Requirements: Node.js 20+ and npm.

1. Download or clone this repository.
2. Copy `.env.example` to `.env`.
3. Generate a random session secret (at least 32 characters) and set a unique owner password (at least 12 characters).
4. Add your OpenAI API key to `OPENAI_API_KEY`.
5. Optional: configure SMTP variables to enable email notifications and user registration.
6. Run `npm install`, then `npm start`.
7. Open `http://localhost:3000`. Sign in with `OWNER_EMAIL` and the `OWNER_PASSWORD` you configured.

Example session-secret command (macOS/Linux): `openssl rand -hex 32`. On Windows PowerShell, use `[guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')`.

## Deploy to Vercel

See [VERCEL-DEPLOYMENT.md](VERCEL-DEPLOYMENT.md) for the serverless Express entry point, rewrite configuration, required Turso/OpenAI environment variables, and post-deploy verification.

## Publish from GitHub using Render

This repository includes `render.yaml` for a Render Blueprint deployment. A persistent disk is configured for SQLite data; choose a paid Render instance that supports persistent disks. Do not use an ephemeral free instance for real accounts because its local database can be lost on restart/redeploy.

1. Create a **private** GitHub repository named `iassist-by-ak` (recommended because the source is marked proprietary).
2. Upload all files and folders from this project to the repository root. Do not upload `.env`, `data.sqlite`, database backups, audio files, or secrets.
3. In Render, choose **New → Blueprint**, connect GitHub, and select the repository.
4. Review the `iassist-by-ak` service and create it. Render generates `OWNER_PASSWORD` and `SESSION_SECRET`; save the generated owner password securely.
5. In the Render service's Environment settings, set `OPENAI_API_KEY`. Add SMTP settings (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`) if you want signup and approval emails.
6. Deploy. Open the service's HTTPS URL. Sign in as `ashishkochhar@hotmail.com` with the generated `OWNER_PASSWORD`.
7. For future GitHub publishing, push commits to the connected repository; Render will deploy from that repository. For a public GitHub release, first decide whether making this proprietary source public is intended.

The owner account is created the first time the service starts against an empty database. **Save the generated owner password.** If you lose it, use a controlled database reset/password-recovery procedure; changing the environment variable alone does not overwrite an existing password hash.

## Environment variables

| Variable | Required | Purpose |
|---|---:|---|
| `OWNER_EMAIL` | Yes | Reserved owner email; defaults to Ashish's email in the example. |
| `OWNER_NAME` | Yes | Owner display name. |
| `OWNER_PASSWORD` | Yes | Initial owner password, 12+ characters. |
| `SESSION_SECRET` | Yes | Random secret, 32+ characters. |
| `OPENAI_API_KEY` | For AI features | Server-side API key; never expose it in frontend code. |
| `OPENAI_ANALYSIS_MODEL` | No | Analysis model; default `gpt-6.3-astra`, configurable for your API account. |
| `OPENAI_QUICK_MODEL` | No | Model for AK Quick Answer with web search; default `gpt-6.3-astra`. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | For email signup | SMTP delivery for access requests and approval notifications. |
| `APP_BASE_URL` | No | Public app URL used in email links; if omitted, request host is used. |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Yes | Turso/libSQL connection for account records and sessions. |
| `PORT` | No | Server port; hosting platform usually supplies this. |

## Roles

- **Viewer:** read-only workspace.
- **Editor:** capture, transcribe, analyse, edit meeting content.
- **Enhanced Editor:** Editor plus personal theme customization.
- **Full Access:** broad workspace use, but no owner governance, role assignment, or owner-account privileges.
- **Owner:** Ashish Kochhar only; manages approvals and role assignment.

## Important limitations before production

This is a testable starter, not a fully hardened enterprise product. In particular:

- Meeting content/history is stored in each browser's local storage and does not sync between devices or users. Account records and server-side sessions are stored in Turso.
- Server-side sessions are stored in Turso for the Vercel deployment. Verify database connectivity and session persistence after deployment.
- Add rate limiting, CSRF protection, account recovery, audit logging, backup/restore, retention/deletion controls, encryption-at-rest strategy, and security testing before public commercial launch.
- Configure HTTPS for public use; microphone access requires a secure context.
- Live capture is incremental six-second chunk upload with retries, not full-duplex Realtime transcription. Browser speech recognition and far-field/low-volume pickup vary by device and cannot be guaranteed.
- AK Quick Answer uses browser SpeechRecognition where supported; availability, accuracy, latency and microphone distance performance vary. Speech recognition may rely on browser/cloud services. Distant speech cannot be guaranteed; use a close or external microphone for best results. The portal stops listening when the page is hidden and requires a visible, user-initiated session.
- Upload limit is 25 MB per audio file. Speaker diarization is not enabled.
- Word export is Word-compatible HTML with a `.doc` extension, not a true `.docx` file. PDF is generated through the browser print dialog.
- AI-generated minutes and MOA are drafts. Verify all names, decisions, owners, dates, obligations, and legal terms before circulation or signature.
- Record meetings only with required participant consent and in compliance with applicable laws and workplace policies.

## Android / iOS installation

After deployment over HTTPS, open the app URL in Chrome on Android or Safari on iOS and use the browser's **Install app** / **Add to Home Screen** command. This installs the PWA shell. A native signed APK/AAB still requires a separate Android build and signing process.

## Licence and ownership

This project is labelled proprietary and attributed to Ashish Kochhar. A repository notice alone does not establish ownership of every dependency or guarantee trademark/copyright rights in every jurisdiction. Keep the repository private unless you intentionally want to publish the source.
