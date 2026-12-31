# Nexus CRM

An all-in-one CRM for agencies and their clients. It runs on your own server, under your own name.

**What works today (step 1)**

- Three levels: platform owner, agencies, sub-accounts. Each agency has its own address, name, colour and logo, and can use its own domain.
- Logins with roles, invitations, password reset, two-step login and a list of devices.
- Contacts: search, tags, owner, notes, custom fields, CSV import and export, duplicate check, and deleted contacts can be brought back.
- Automatic daily backups, separate for the whole system, every agency and every sub-account. Encrypted and checked. Kept on the server and in Google Drive, Amazon S3, Cloudflare R2 or Backblaze B2.
- Audit log. 11 languages, right to left included. Light and dark. Phone and desktop.

The screen "Build progress" inside the CRM shows what comes next.

**Install:** [INSTALL.md](INSTALL.md) (English) or [INSTALL.bn.md](INSTALL.bn.md) (বাংলা).

## For developers

Node.js 22 (TypeScript runs without a build step), Fastify, PostgreSQL 17 with row level security, plain JavaScript in the browser.

| Folder | What is inside |
|---|---|
| `db/` | database changes, applied once each in order |
| `server/` | the API, the worker for backups, one file per area in `routes/` |
| `web/` | screens, styles, fonts, translations in `js/lang/` |
| `scripts/` | restore the whole system, open a backup file by hand |
| `test/` | automatic tests: `npm ci && npm test` (needs a PostgreSQL in `TEST_ADMIN_URL`) |

Rules that keep client data apart: the web server uses the role `nexus_app`, which can never skip row level security, and every query runs inside `tx()` with the present agency and account. A new table with client data needs a policy in `db/` and an entry in `PARTS` in `server/backup/engine.ts`, otherwise it is not in the account backups.

`node tools/strings.mjs web/js/lang/bn.js` lists text that has no translation yet.
