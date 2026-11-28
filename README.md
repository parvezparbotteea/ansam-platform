# Ansam — property management (syndic) SaaS for Mauritius

Digital Breez Ltd. Multi-tenant platform: each **property manager** (customer account) manages its
**properties** (syndicats), its **staff** (up to 15) and its **residents** (1 login per unit).
Design & roadmap: [`docs/Product_Design_and_Delivery_Plan_v1.2_FINAL.md`](docs/Product_Design_and_Delivery_Plan_v1.2_FINAL.md).

## Structure

| Folder | What |
|---|---|
| `apps/api` | Fastify API (TypeScript). Also serves the built web app in production. |
| `apps/api/migrations` | SQL migrations, applied automatically at start-up (in order, once). |
| `apps/web` | React web app (Mantine UI, English/French). |
| `packages/domain` | Pure business rules: money in cents, apportionment by tantièmes, pricing. |

## Isolation (most important rule)

* The API connects to Postgres as the restricted role `ansam_app`; **row-level security** policies
  (see `migrations/0001_foundation.sql`) make PostgreSQL itself refuse another manager's rows.
* Every request touching tenant data goes through `tenantTx()` / `operatorTx()` (`src/http.ts`),
  which set `app.tenant_id` / `app.user_id` / `app.operator` for the transaction.
* Digital Breez operators can manage accounts but **cannot read property data**.
* `apps/api/test/foundation.test.ts` proves it on every run (SAS-02).

## Local development

Requires Node 22+ and Docker Desktop.

```powershell
npm install
Copy-Item .env.example apps/api/.env
docker compose up -d db          # Postgres on localhost:5434
npm run dev:api                  # API on http://localhost:3000 (migrates + creates the super admin)
npm run dev:web                  # web on http://localhost:5173
```

First sign-in: `SUPERADMIN_EMAIL` / `SUPERADMIN_PASSWORD` from `.env`, then set up 2FA and choose a
permanent password. Local test account used during development: super admin permanent password
`LocalAdmin-Perm-2026` (local database only).

### Tests

```powershell
npm test   # domain unit tests + API integration/isolation tests (uses a throwaway ansam_test database)
```

### Production-like run

```powershell
docker compose --profile app up --build   # http://localhost:8080
```

## Schema changes

Add a new numbered file in `apps/api/migrations` (e.g. `0002_units.sql`). It runs automatically on the
next start, locally and on Railway — no manual SQL on the server. Never edit a migration that has
already been deployed; add a new one. Prefer additive changes (new tables/columns with defaults) so the
running version keeps working during a deploy.

## Deployment

See [`DEPLOYMENT.md`](DEPLOYMENT.md).
