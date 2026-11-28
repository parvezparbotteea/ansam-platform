# Deployment on Railway

One Railway project, two environments (`staging`, `production`), each with:

| Service | What |
|---|---|
| `app` | This repository, built with the `Dockerfile` (API + web app on one URL) |
| `Postgres` | Railway PostgreSQL |

## Variables of the `app` service

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `PORT` | `8080` |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (reference to the Postgres service) |
| `APP_DB_PASSWORD` | long random string (password of the restricted role `ansam_app`) |
| `APP_SECRET` | long random string, different per environment, **never change it** afterwards (it encrypts 2FA keys) |
| `APP_ORIGIN` | public URL of the environment, e.g. `https://app-staging.up.railway.app` (no trailing slash) |
| `SUPERADMIN_EMAIL` | Digital Breez super admin email |
| `SUPERADMIN_PASSWORD` | temporary password (must be changed at first sign-in) |
| `APP_NAME` | `Ansam` (or the final product name) |
| `BREVO_API_KEY` | Brevo API key (Settings → SMTP & API → API keys). Railway blocks SMTP, so email goes through Brevo's HTTP API. Without it, emails are logged and marked "not sent". |
| `EMAIL_FROM` | Sender address verified in Brevo, e.g. `no-reply@digibreez.com` |
| `EMAIL_FROM_NAME` | Sender name shown to residents (default: `APP_NAME`) |

The first start applies the migrations, creates the role `ansam_app` and the super admin.

## Environments (live)

| Environment | Services | Deploys from | URL |
|---|---|---|---|
| staging | `app`, `Postgres` | branch `main` (every push) | https://app-staging-b777e71b.up.railway.app |
| production | `app-production`, `Postgres-xwJp` (EU West, Amsterdam) | branch `production` | https://app-production-production-747ebf72.up.railway.app |

In production, `DATABASE_URL` = `${{Postgres-xwJp.DATABASE_URL}}`. Secrets of each environment are kept only in the
local, git-ignored files `.env.railway-staging` and `.env.railway-production`.

**Promote to production** (only after Parvez says so): `git push origin main:production`.

## Release flow

1. Develop and test locally (Docker sandbox + `npm test`).
2. Commit and push to `main` → Railway deploys to **staging** automatically (GitHub auto-deploy). Check it there.
   Fallback if auto-deploy is ever unavailable: `railway up --service app --detach` from the repository root.
3. Promote to **production** only after Parvez says so.

## Backups

Enable Railway's scheduled backups on the Postgres service (daily). Point-in-time recovery
(WAL archiving) is added before general availability (plan section 8).
