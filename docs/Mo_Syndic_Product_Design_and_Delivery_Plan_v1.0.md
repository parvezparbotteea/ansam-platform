# Mo Syndic — Product Design & Delivery Plan

| | |
|---|---|
| **Product** | Mo Syndic — co-ownership (syndic), estate and rental management SaaS for Mauritius |
| **Product owner** | Digital Breez Ltd (owns code, brand and platform; sells subscriptions) |
| **Source** | *Mo Syndic Platform Specification v1.4* (17 Nov 2026, Mo Syndic Services Co. Ltd) — 196 requirements, 21 modules |
| **This document** | v1.0 — 20 Nov 2026 — **for sign-off by Parvez** |
| **Status** | Draft. Development starts only after sign-off of Section 12 (decisions) |

> **How to read this:** Section 1 is the one-page summary. Sections 2–3 are my review of the spec as a domain expert. Sections 4–8 are the final design (modules, pricing, architecture, data, security). Sections 9–11 are the agile delivery plan. **Section 12 lists the decisions I need from you before I start coding.**

---

## 1. Executive summary

**What we are building.** One multi-tenant SaaS, *Mo Syndic*, sold by Digital Breez to any property manager in Mauritius — professional syndic firms, independent (self-managed) syndicats, associations foncières, and landlords/rental agents. Each client is a **customer account (tenant)**; Digital Breez creates the account and switches **modules** on according to the plan purchased — exactly the model of Digital Breez Payroll.

**Mo Syndic Services Co. Ltd is customer #1 and the design partner**, not the owner. Their 196-requirement spec is excellent domain input and is kept as the requirement catalogue (same IDs: PRO-01, GOV-07 …), but:

- The tender sections (code ownership, repository in their name, fixed-price proposal, warranty) are **removed**. Digital Breez owns everything; customers get **data reversibility** (full export, ADM-04) instead of code ownership.
- Anything specific to one customer (Mo Syndic's own staff, group companies, their brand colours) becomes **configuration**, never code.

**Key recommendations (detailed in Section 3):**

1. **Their "Phase 1" (128 requirements) is not an MVP** — it is 9–12 months of work. We deliver a thin **MVP in ~12 weeks** that lets one pilot building (Palm Plaza) run its calls for funds, collections, owner accounts, documents and incidents, then add a release every 4–6 weeks.
2. **Modular product with 3 tiers + add-ons**, priced **per unit (lot) per month**, not per user — residents are unlimited; *staff seats* are capped by plan (up to 200 for the top plan).
3. **Our own owner sub-ledger is the source of truth; Zoho Books is an optional integration (add-on)**, not a prerequisite. Forcing one paid Zoho organisation per syndicat would kill sales to small buildings.
4. **Digital Breez never holds residents' money.** Every payment goes straight to the syndicat's bank/merchant account. Holding funds would expose us to Bank of Mauritius payment-services licensing.
5. **Mobile:** an installable web app (PWA) for residents from the MVP; **native iOS/Android (Expo/React Native) in Phase 2**, one app for all clients (the user picks their residence after login).
6. **Stack:** TypeScript end-to-end (Node API + React web + React Native mobile), PostgreSQL with row-level security, hosted on **Railway (EU region)** — same platform as Payroll. Rationale in Section 6.
7. **Remote AGM voting is the killer feature for Mauritius** (owners abroad) but needs a legal opinion before first use. We build it in Release 3, behind a per-syndicat switch that stays off until the legal basis is recorded (GOV-09).

---

## 2. Review of the specification (expert reading)

### 2.1 What is very good — keep as is

| Strength | Why it matters |
|---|---|
| Data model starts from the **copropriété**, not the lease | Correct. Products that bolt syndic onto rental (or vice-versa) fail on apportionment and voting. |
| **Code Civil Mauricien (Act 15 of 2018) translated into rules** — majorities 664-34…38, proxy caps 664-32, notice 15 days 664-26, fonds de prévoyance 5% 664-76, état daté, 25% arrears 664-104 | This is the moat. No foreign product (Vilogi, Buildium, DoorLoop) does it. |
| Money as integer cents, sum of shares = amount called, no edits (reversal only), append-only evidence | Professional accounting discipline; required to defend an AGM or a recovery case. |
| "One person, one login" across units, councils and tenancies | Essential for owners with several units and for council members. |
| Blocking acceptance scenarios (Section XI) | Excellent — kept as our automated test suite (Section 11). |
| Procurement with sealed quotes + related-party rule (664-55) | Strong differentiator for selling to councils who distrust syndics. |
| FSM (field service with photo proof) as a separate product | Right call — it can be sold to cleaning/security companies that are not syndics. |

### 2.2 Gaps and risks I found

| # | Issue in the spec | Risk | Recommendation |
|---|---|---|---|
| G1 | 128 requirements in "Phase 1" | No usable product for 9–12 months; no revenue; late feedback | Split into an MVP + 5 releases (Section 9). Pilot live after ~12 weeks. |
| G2 | Zoho Books "is the accounting backbone", **one Zoho organisation per syndicat** | Each Zoho Books organisation is a separate paid subscription; Free plan capped (≈1,000 invoices/yr). A 20-unit building cannot carry that cost. | Built-in **owner sub-ledger + essential accounting** is the core. Zoho Books sync is an **add-on** for clients who want it (Digital Breez's accounting clients). Built-in accounting moves from Phase 2 to Phase 1 scope (ACC-08 promoted). |
| G3 | Card payment via "Mo Syndic escrow account paid over daily" (Sec. XIII) | Holding third-party funds can require a licence under the National Payment Systems Act 2018; breaches art. 664-52(4°) (funds in syndicat's name) | **No escrow by Digital Breez.** One merchant account per syndicat (or per syndic firm with sub-merchants) at the gateway (MIPS / Peach / bank). We only generate payment links and receive webhooks. |
| G4 | "80% receipts matched automatically" + MauCAS QR | Mauritian banks offer few open APIs; dynamic QR needs bank merchant onboarding | MVP: unique payment reference per unit + **bank statement import (CSV/Excel/MT940)** with auto-matching; static MauCAS merchant QR printed on calls. Dynamic QR & bank feeds when a bank partner is signed. |
| G5 | Remote voting for copropriété AGMs — no express legal provision (spec admits it) | Decisions could be challenged | Build it, but **switched off per syndicat until legal basis recorded** (GOV-09). E-proxies with voting instructions (expressly legal, 664-32) available everywhere. Customer obtains legal opinion — Digital Breez provides the tool, not legal advice (in Terms of Service). |
| G6 | "Integrated video provider" for live AGMs in Phase 1 | Cost, complexity, identity checks in video | Release 3: meeting link (Zoom/Teams/Meet) + **in-app identity-checked live voting**. Embedded video later (Phase 2) if clients ask. |
| G7 | 18 user profiles hard-coded | Rigid, hard to sell to firms organised differently | **Role templates + scopes** (account / portfolio / estate / copropriété / unit). Customer can clone and adjust roles. |
| G8 | "Max 200 users per customer" (your brief) vs. residents | A 50-building firm has 2,000+ owners and tenants | Price and limit by **units**. Residents, council members and suppliers are unlimited; **staff seats** are limited by plan (5 / 25 / 200). |
| G9 | Product name = name of customer #1 ("Mo Syndic") | Competing syndic firms may refuse a product carrying a rival's name; IP ambiguity | Confirm in writing that **Digital Breez owns the "Mo Syndic" product name/brand** (Section 12, D1). Offer **white-label branding** (SAS-13) so other firms show their own logo — moved earlier (Release 7). |
| G10 | Rental management in Phase 3 | Your target market includes **landlords and rental agents** (IRS/PDS/RES villas owned by foreigners, apartments let by agencies) | Offer **Rental Lite** (leases, rent calls, receipts, landlord statements) as an add-on in Phase 2 (Release 8). Full rental (inventories, applications) in Phase 3. |
| G11 | Hosting "in Mauritius or abroad with s.36 safeguards" — undecided | DPA 2017 compliance | Railway **EU West (Amsterdam)** region: GDPR jurisdiction gives the strongest s.36 argument; DPIA + transfer note in the DPA pack. |
| G12 | Backups: 1-hour data loss max (RPO) | Railway's built-in Postgres backups are scheduled snapshots, not point-in-time | Add continuous WAL archiving to encrypted object storage (pgBackRest/WAL-G) from go-live; quarterly restore test. |
| G13 | No mention of e-signature legal basis | Minutes/contracts validity | Built-in **simple electronic signature** (OTP-confirmed, timestamp, SHA-256 seal on the PDF) under the Electronic Transactions Act; optional third-party qualified signature provider later. |
| G14 | WhatsApp "first-class" | WhatsApp Business API charges per conversation and needs pre-approved templates | Email + in-app + push first (free); WhatsApp and SMS as **metered add-on bundles** passed on to the client. |
| G15 | Schema changes in production | (Lesson from Payroll — manual `ALTER TABLE` before deploy) | Proper versioned migrations run automatically on deploy, "expand-then-contract" pattern; a **staging environment** on Railway before production. |

### 2.3 Things to drop or simplify

- **Occupancy rate** — already dropped by the spec; agreed.
- **AI writing binding content** — AI only proposes (AI-06); kept.
- **Tender/procurement section XII** — removed (you own the product).
- **"Git repository in Mo Syndic's name"** — removed; replaced by full data export + documented schema (reversibility is a sales argument).

---

## 3. Product positioning

| Segment (Mauritius) | Pain | What we sell |
|---|---|---|
| **Professional syndic firms** (Mo Syndic Services and competitors) | Excel + Zoho + WhatsApp chaos, AGM legal risk, owners abroad, council distrust | Professional / Enterprise plan |
| **Independent syndicats** (volunteer syndic in a 10–60 unit building) | Doesn't know the law, no tools | Essentiel plan, self-service (Phase 2) |
| **Associations foncières / gated estates (smart cities, IRS/PDS)** | Two-level charges, many foreign owners | Professional + estate features |
| **Landlords & rental agents** | Rent collection, landlord statements, foreign owners | Rental add-on |
| **Cleaning / security / maintenance companies** | Prove attendance to clients | FSM product (separate subscription) |

**Differentiators to put on the website:** Code Civil Mauricien built-in · remote AGM voting for owners abroad · MauCAS/Juice/card payments · French/English/Kreol · WhatsApp · transparent tenders · your data is always exportable.

---

## 4. Module catalogue (what can be switched on per client)

Every requirement ID of the source spec is assigned to exactly one module. The operator (Digital Breez super admin) switches modules on/off per customer account, and plan limits are enforced without redeployment.

| Code | Module | Contents (spec IDs) | Availability |
|---|---|---|---|
| **CORE** | Platform core (always on) | Accounts, users, roles & scopes, audit log, i18n EN/FR, documents basic, announcements by email/in-app, data export · ADM-01…05, ADM-07, SAS-01/02/10/11, DOC-01/02, COM-01/02 | All plans |
| **PROP** | Property & people | Hierarchy, units, tantièmes & keys, register of co-owners, transfers, tenants link, owners abroad, estates/associations foncières, site file, Excel import · PRO-01…12 | All plans |
| **FIN** | Budget, calls & collections | Budget, schedules, apportionment, fonds de prévoyance, works calls, payment references & QR, receipts, allocation, owner sub-ledger, built-in essential accounting · BUD-01…08, PAY-01/02/04/06/07/08/09, ACC-04/08/09/10 | All plans |
| **APP** | Residents' app | Home, balance, pay, documents, incidents, directory, announcements · APP-01…08, APP-11 | All plans |
| **MNT** | Incidents & maintenance | Reporting (app/email/QR), triage, work orders, maintenance log, preventive maintenance · MNT-01…06 (07–11 in Phase 2) | All plans (log & preventive: Pro+) |
| **REC** | Arrears & recovery | Reminder scenarios, mise en demeure, interest, payment plans, état daté, 25% alert, aged balance, litigation file · ARR-01…09 | Basic reminders all plans; legal recovery Pro+ |
| **GOV** | General meetings & e-voting | AGM planning, notices with proof, proxies engine, remote & live voting, majority engine, minutes, notifications, mandates, council, associations foncières · GOV-01…19, COM-04/05/07, DOC-03/04, APP-07 | Pro+ |
| **CNL** | Council space | Accounts access, approvals on mobile, monthly dashboard, opinions · CNL-01…05 | Pro+ |
| **SUP** | Suppliers & bills | Supplier file, bill capture & AI reading, approval workflow, related parties, contracts, supplier rating · SUP-01…07, AI-01, AI-06 | Pro+ |
| **PRC** | Procurement & tenders | Needs, routes & delegations, RFQ, sealed quotes, comparison, award, PO, 3-way match, transparency file, purchasing register, supplier portal · PRC-01…15, SUP-08 | Enterprise (add-on for Pro) |
| **ZOHO** | Zoho Books integration | Two-way sync, daily reconciliation, budget vs actual from Zoho, council accounts from Zoho reports · ACC-01/02/03/05/06/07, ADM-08, SUP-04 | Add-on |
| **PAYON** | Online payments | Card gateway (MIPS/Peach), dynamic MauCAS QR, standing orders, supplier payment batches · PAY-03/05/10 | Add-on (gateway fees paid by client) |
| **MSG** | WhatsApp & SMS | WhatsApp Business notices/receipts/OTP, SMS, bundles · (channel layer of COM, ARR, PAY-08) | Add-on (metered) |
| **INV** | Syndic fees & MRA e-invoicing | Fee computation per mandate, à la carte services, MRA clearance (reuse of Digital Breez's MRA e-invoicing connector), credit/debit notes · INV-01…05 | Add-on |
| **RPT** | Dashboards & reports | Dashboards by profile, KPIs, legal alerts; report builder & scheduling · RPT-01…04 | Basic all plans; builder Enterprise |
| **AI** | AI assistant | Message triage, draft minutes, automations, residents' Q&A on documents · AI-02…05 | Enterprise / add-on |
| **RENT** | Rental management | Mandates with landlords, leases, rent calls & receipts, landlord statements & payout, inventories, applications, landlord portal · REN-01…07 | Add-on (Lite in Phase 2, full in Phase 3) |
| **AMEN** | Bookings & visitors | Facility booking, visitor QR invitations, guard log · APP-09/10 | Add-on |
| **BRAND** | White-label | Firm logo, colours, sender name on documents, emails, app · SAS-13 | Enterprise |
| **API** | Open API & webhooks | Documented REST API, webhooks, connectors · ADM-06 | Enterprise |
| **FSM** | Field service with photo proof | *Separate product*: clients, sites, rounds, photo-proof visits, supervisor dashboard, payroll export to Digital Breez Payroll, client reports, stock · FSM-01…14 | Separate subscription |
| **SAAS** | Operator layer (Digital Breez only) | Plans, subscriptions, trials, metering, operator console, billing, lifecycle, status page · SAS-03…09, SAS-12, IND-01…08 | Internal |

---

## 5. Plans & pricing (proposal — to validate with the market)

Priced **per unit (lot) per month, billed monthly or annually (2 months free)**, with a monthly minimum, excluding VAT. A unit = apartment, villa, shop, office, plot. Parking/store rooms attached to a main unit are free.

| | **Essentiel** | **Professionnel** | **Entreprise** |
|---|---|---|---|
| Target | Independent syndicat, small building | Syndic firm, estates | Large syndic firm / multi-portfolio |
| Indicative price | Rs 35 / unit / month | Rs 65 / unit / month | Rs 95 / unit / month |
| Monthly minimum | Rs 1,500 | Rs 5,000 | Rs 15,000 |
| Staff seats included | 5 | 25 | 200 |
| Residents, council, suppliers | Unlimited | Unlimited | Unlimited |
| CORE, PROP, FIN, APP, basic MNT/REC/RPT | ✔ | ✔ | ✔ |
| GOV (AGM & e-voting), CNL, legal REC, SUP, maintenance log | — | ✔ | ✔ |
| PRC (tenders), AI, BRAND, API, report builder | — | add-on | ✔ |
| Support | Help centre + email | + WhatsApp, business hours | + priority, named contact |

**Add-ons (any plan):** Zoho Books sync (Rs 10/unit/month) · Online payments (gateway fees borne by payer or syndicat) · WhatsApp/SMS bundles (cost + margin) · MRA e-invoicing (per firm, monthly fee) · Rental (Rs 150 per active lease/month) · Bookings & visitors (Rs 10/unit/month) · **FSM** (Rs 250 per field employee/month, separate product).

**One-off:** onboarding & data import per building (e.g., Rs 5,000–15,000 depending on size), training day.

*Figures are placeholders to calibrate: rule of thumb, software should cost 3–6% of what a syndic charges per unit.*

---

## 6. Solution architecture

### 6.1 Technology choice

| Layer | Choice | Why |
|---|---|---|
| Language | **TypeScript everywhere** | One language for API, web and mobile; shared validation and business rules (apportionment, majority engine) run identically on server and phone (offline voting/inspection screens). Digital Breez's MRA e-invoicing connector is already TypeScript → reused for INV-03. |
| API | Node.js 22 + **Fastify**, OpenAPI generated from schemas (zod) | Fast, typed, documented API (needed for mobile and ADM-06). |
| Database | **PostgreSQL 16** with **row-level security (RLS)** | Transactional integrity, tenant isolation enforced by the database (SAS-02). |
| Data access | **Drizzle ORM** + versioned SQL migrations (auto-run on deploy) | Works cleanly with RLS; fixes the Payroll "manual ALTER TABLE" pain. |
| Background jobs | **pg-boss** (queue inside Postgres) | No extra Redis service; retries, scheduling (reminders, Zoho sync, bulk calls). |
| Back-office web | **React + Vite + TanStack Router/Query + Mantine UI** | Rich data-heavy screens (grids, forms). |
| Residents' web app | Separate lightweight **React PWA** (installable, offline cache, web push) | Must load fast on 3G / entry phones (APP-11). |
| Mobile (Phase 2) | **React Native (Expo)**, EAS build & over-the-air updates | One codebase iOS + Android, shares packages with web. |
| Files | S3-compatible object storage (Railway Bucket or Cloudflare R2, EU), encrypted, signed time-limited links | Documents, photos, archives. |
| PDF | Server-side HTML→PDF (Playwright/Chromium) templates | Calls, receipts, minutes, état daté in FR/EN with firm branding. |
| Email | Transactional provider (Postmark / Amazon SES) with SPF, DKIM, DMARC | Proof of delivery (COM-04). |
| WhatsApp / SMS | Meta WhatsApp Cloud API via BSP; local SMS gateway (Emtel/my.t) or Twilio | Metered add-on. |
| Payments | MIPS (or Peach) gateway, per-syndicat merchant credentials, webhooks | Funds go directly to the syndicat. |
| AI | LLM API (Anthropic Claude) for bill reading and drafting, behind human validation | AI-01…06. |
| Monitoring | Sentry (errors), structured logs, uptime checks, status page | Observability NFR. |

**Alternative considered:** Python/FastAPI like Payroll. Rejected for this product because the mobile apps and offline voting/inspection need business logic in TypeScript on the device; maintaining the rules in two languages would introduce errors in the most legally sensitive parts.

### 6.2 Code organisation (monorepo)

```
mosyndic/
├─ apps/
│  ├─ api/          Fastify REST API (all modules), OpenAPI docs
│  ├─ worker/       Background jobs: bulk calls, reminders, Zoho sync, PDF, imports, AI
│  ├─ backoffice/   React web: syndic team, accountant, council, supplier portal, operator console
│  ├─ resident/     React PWA: owners, landlords, tenants
│  ├─ mobile/       Expo React Native app (Phase 2)
│  └─ fsm/          FSM product (Phase 2): own API module + own DB schema + field PWA/app
├─ packages/
│  ├─ domain/       Pure business rules, 90%+ tested: money, apportionment, schedules,
│  │                interest, majority & proxy engine, deadlines (Code Civil defaults)
│  ├─ db/           Drizzle schema, migrations, RLS policies, seed data
│  ├─ contracts/    zod schemas & API types shared by api/web/mobile
│  ├─ ui/           Shared React components, design tokens, branding
│  ├─ i18n/         EN / FR / Kreol message catalogues
│  └─ integrations/ Zoho Books, payment gateways, MRA e-invoicing, WhatsApp, SMS, email, storage
├─ tests/e2e/       Playwright end-to-end + blocking acceptance scenarios
├─ docker-compose.yml   Local sandbox (Postgres + api + worker + web) — verify-first workflow
└─ docs/
```

### 6.3 Deployment on Railway

```
                    ┌───────────────────── Railway project "Mo Syndic" (EU West) ─────────────────────┐
  Residents  ──►    │  resident  (static PWA)        app.mosyndic.mu / my.mosyndic.mu                  │
  Staff/council ──► │  backoffice (static SPA)       manage.mosyndic.mu                                │
  Mobile apps ──►   │  api  (Fastify, 2+ replicas)   api.mosyndic.mu   ──► Postgres 16 (RLS)           │
  Gateways/Zoho ──► │      webhooks                                     ──► Object storage (EU, encr.) │
                    │  worker (pg-boss jobs)  ──► Zoho Books · MIPS · WhatsApp · SMS · Email · MRA · AI │
                    │  WAL archiving → encrypted bucket (PITR, RPO ≤ 1h)                                │
                    └───────────────────────────────────────────────────────────────────────────────────┘
  Environments:  local Docker  →  staging (Railway env, anonymised data)  →  production
  Deploy:        GitHub → CI (lint, types, unit, isolation tests, e2e) → auto-deploy staging → manual promote to production
```

**Capacity sizing.** Target per customer: up to 200 staff seats and tens of thousands of residents. Year-1 planning figure: 30 customer accounts, 60,000 units, 100,000 resident logins — comfortably served by one Postgres instance (4 vCPU / 8 GB) and 2 API replicas. Railway scales vertically on demand; heavy jobs run in the worker so screens stay < 2 s. Peak load = the last hour before an AGM voting cut-off (NFR) → load-tested in Release 3.

**Indicative running costs (year 1):** Railway USD 60–200/month · storage USD 5–20 · email USD 15–50 · Sentry USD 0–26 · Apple developer USD 99/yr · Google Play USD 25 once · domain(s). WhatsApp/SMS and gateway fees are re-billed to clients.

---

## 7. Multi-tenancy, data model and access control

### 7.1 Tenancy model

- **Customer account (tenant)** = the client company or independent syndicat that signs the subscription (e.g., *Mo Syndic Services Co. Ltd* is one tenant; a self-managed building is another).
- Inside a tenant: **portfolios → estates → copropriétés (syndicats, each a legal entity with its own accounts) → buildings (optional) → units**.
- Every tenant-owned row carries `tenant_id`. Each API request runs in a DB transaction with `SET LOCAL app.tenant_id = …`; RLS policies refuse any row of another tenant even if the application has a bug. The application DB role cannot bypass RLS.
- An **automated isolation test suite** runs on every release: a user of tenant A tries to read/write every resource of tenant B by ID manipulation → must be refused and logged (SAS-02 acceptance).
- **Persons and logins are global** (one person, one login), linked to tenants through **memberships**. A person who owns units managed by two different syndic firms sees both in one app, but each firm sees only its own data.
- **Operator (Digital Breez) access** to customer data requires a time-limited, logged permission granted by the customer (SAS-08).

### 7.2 Module entitlement

```
plan(id, code, name, price_per_unit, min_monthly, staff_seats, …)
plan_module(plan_id, module_code, limits jsonb)
tenant_subscription(tenant_id, plan_id, status: trial|active|overdue|read_only|closed, period, …)
tenant_module(tenant_id, module_code, enabled, source: plan|addon|manual, limits jsonb, valid_until)
```
- API guard `requireModule('GOV')` on every route of a module; UI menus built from the tenant's entitlements.
- The super admin console (like Payroll's) creates accounts, picks the plan, toggles add-ons, sets limits — no deployment needed.

### 7.3 Roles, scopes and permissions

- **Permissions** are fine-grained (`calls.issue`, `bills.approve`, `agm.open_voting` …).
- **Role templates** shipped by default, mapped from the spec's 18 profiles: Firm management, Syndic manager, Accountant, Recovery officer, Technical manager, Site staff, Admin, Non-professional syndic, Council chair, Council member, Owner, Landlord, Tenant, Supplier, Third party (notary/lawyer/auditor), FSM supervisor, Field employee, Service client, Operator.
- **Role assignment = person + role + scope** (`tenant | portfolio | estate | copropriété | unit`) + optional `valid_from/valid_to` (dated delegations, auditor access).
- **Segregation of duties** enforced in workflows: the person who enters a bill cannot be its sole approver; payments need two approvals.
- Owner/tenant rights derive automatically from the **register** (ownership, usufruct, lease) — no manual role setup for residents.

### 7.4 Core data entities (first version)

| Area | Main tables |
|---|---|
| Tenancy & identity | tenant, person, login (email/phone, MFA), membership, role, role_assignment, consent, session |
| Property | portfolio, estate, copropriete, building, unit, apportionment_key, unit_share (tantièmes per key), equipment, insurance_policy |
| People & rights | unit_right (owner/usufruct/bare/use, from–to, deed), lease, occupancy, contact_pref (language, channel, time zone) |
| Finance | financial_year, budget, budget_line, call_schedule, call, call_line (per unit, per key), ledger_entry (double-entry, immutable), receipt, allocation, payment_intent, bank_account, bank_statement_line, reserve_fund |
| Recovery | reminder_scenario, reminder_event, formal_demand, interest_calc, payment_plan, etat_date |
| Governance | meeting, agenda_item, resolution (majority type), notice (delivery proof), proxy, attendance, vote, ballot_receipt, minutes, decision, mandate, council, council_opinion, delegation |
| Operations | incident, work_order, maintenance_plan, inspection, contract |
| Suppliers & procurement | supplier, supplier_document, bill, bill_approval, purchase_need, rfq, rfq_invite, quote (sealed), award, purchase_order, transparency_file |
| Integrations | zoho_connection, sync_job, sync_log, idempotency_key, gateway_account, webhook_event |
| Cross-cutting | document (versions, rights), template, message, notification (delivery/read proof), task, audit_event (hash-chained, append-only) |

Rules carried over from the spec: amounts in **integer cents (MUR)**; shares always sum exactly (largest-remainder rounding, documented); **no update/delete of validated entries** (DB triggers enforce; correction by reversal); every reference-data change logged (who, when, before, after).

### 7.5 Legal rules engine (configurable defaults)

Each copropriété has a `rule_set` initialised from **Code Civil Mauricien defaults** and overridable by its règlement/AGM, with the source recorded:

| Rule | Default | Spec |
|---|---|---|
| Notice period before AGM | 15 days from receipt | 664-26 |
| AGM after year-end | ≤ 6 months | 664-75 |
| Call schedule | Quarterly, ¼ budget, 1st day of quarter | 664-75 |
| Fonds de prévoyance | ≥ 5% annual budget, works only | 664-76 |
| Urgent works provision | ≤ ⅓ of quote, after council opinion | 664-76 |
| Proxy cap | 3, unless total ≤ 20% of votes; excluded persons | 664-32 |
| Vote suspension | Arrears > 1 year | 664-32 |
| Majorities | 664-34 / 35 / 36 (second vote ≥ ⅓) / 37 / 38; AF accounts 40% | 664-34…38, 664-130 |
| Arrears alert | Before 25% of sums due | 664-104 |
| État daté objection | 15 days | 664-78/79 |
| Challenge notification | ≤ 2 months, text of 664-114 para 2 | 664-42 |
| Electronic notices | Allowed unless > ⅓ members object | 664-117 |
| Syndic mandate | ≤ 3 years, no tacit renewal | 664-46 |

---

## 8. Security, privacy and compliance (non-functional)

| Area | Design |
|---|---|
| Authentication | Staff & council: password + **mandatory TOTP 2FA** (passkeys later). Owners/tenants: passwordless one-time code by email or WhatsApp, optional password/passkey; **re-confirmation by OTP before any vote or payment instruction**. FSM: signed links (FSM-07). |
| Sessions | Short-lived access token + rotating refresh token (httpOnly cookie on web, secure storage on mobile). |
| Isolation | RLS + tenant-scoped storage prefixes + isolation tests every release. |
| Audit | Append-only `audit_event` with SHA-256 hash chain: logins, personal-data access, entries, votes, payments, rights changes (ADM-03). |
| Encryption | TLS 1.2+ in transit; storage and DB encrypted at rest; secrets in Railway variables (never in git); gateway/Zoho tokens encrypted at application level. |
| Standards | OWASP ASVS L2 checklist in CI; dependency scanning; external penetration test before general availability and yearly. |
| Backups | Daily snapshots + continuous WAL archiving (RPO ≤ 1 h, RTO ≤ 8 h); quarterly restore test; per-tenant export/restore tooling. |
| Data Protection Act 2017 | Digital Breez registers as **processor**; customers are controllers. Deliverables: DPA template with sub-processor list, record of processing, DPIA (remote voting, photo proof), 72-hour breach procedure, rights requests (access/rectification/erasure subject to retention), s.36 transfer note (EU hosting), DPO designation per 2026 regulations. |
| Availability | Target 99.5% monthly; maintenance announced 48 h ahead; zero-downtime deploys; status page. |
| Accessibility & locale | WCAG 2.1 AA, large-font mode; Rs, DD/MM/YYYY, Mauritius time + owner's own time zone; EN/FR at MVP, Kreol Morisien in Phase 2. |
| Code quality | TypeScript strict, CI on every change, ≥ 90% test coverage on `packages/domain` (sub-ledger, apportionment, majority engine, Zoho sync). |

---

## 9. Delivery plan (agile)

### 9.1 Way of working

- **2-week sprints.** Each sprint ends with a demo of working software on staging (to you, and to Mo Syndic's team as design partner).
- **Backlog** = the spec's requirement IDs + user stories; any change is recorded in this document's change log.
- **Verify-first** (same as Payroll): every change is tested in the local Docker sandbox and on staging; nothing goes to production without your explicit "push".
- **Feature switches**: unfinished features are deployed switched off; modules are enabled per tenant.
- **Pilot customer**: Mo Syndic Services — Palm Plaza (typical copropriété), then MAB Building (commercial/special charges), then Morning Sun, Earl's Court.
- **Release = usable increment**, roughly every 4–8 weeks. Durations below assume Claude building with you as product owner and Mo Syndic giving feedback within the sprint; they are estimates, not commitments.

### 9.2 Roadmap overview

| Phase | Release | Theme | Duration (est.) | Cumulative | Outcome |
|---|---|---|---|---|---|
| **1 — Managed estates** | **R0** | Foundation | 3 wks | wk 3 | Multi-tenant skeleton live on staging |
| | **R1 = MVP** | Run a building's money | 9 wks | wk 12 | **Palm Plaza live**: calls, collections, owner accounts, resident app |
| | R2 | Zoho Books, online payments, WhatsApp, fees | 5 wks | wk 17 | Accountants stop double keying; owners abroad pay by card |
| | R3 | AGM, e-voting, council | 7 wks | wk 24 | First AGM with remote voting & e-proxies |
| | R4 | Suppliers, bills & procurement | 6 wks | wk 30 | Sealed tenders, approvals, transparency file |
| | R5 | Legal recovery, maintenance log, dashboards | 5 wks | wk 35 | **Spec Phase 1 complete**; whole Mo Syndic portfolio onboarded |
| **2 — Scale the product** | R6 | Native mobile apps + Kreol | 6 wks | wk 41 | iOS & Android apps in stores |
| | R7 | Self-service SaaS, billing, white-label, MRA e-invoicing | 6 wks | wk 47 | Independent syndicats sign up alone; other syndic firms onboarded |
| | R8 | Rental Lite | 5 wks | wk 52 | Landlords & agents served |
| | R9 | FSM product | 7 wks | wk 59 | Site staff with photo proof; cleaning companies as customers |
| | R10 | Advanced ops, AI, API | 6 wks | wk 65 | Cyclones, insurance claims, automations, open API |
| **3 — Extend** | R11 | Full rental, bookings, visitors, AI Q&A, FSM stock & client view | 6 wks | wk 71 | Complete offer |

Commercial sales to **other syndic firms can start after R3** (AGM is what they buy), with manual onboarding by Digital Breez; self-service arrives in R7.

### 9.3 Release content

#### R0 — Foundation (3 weeks)
- Monorepo, Docker sandbox, CI, Railway staging + production, domains, Sentry.
- Tenants, persons, logins (staff password+2FA, resident OTP), memberships, role templates & scopes.
- RLS on all tables + **isolation test suite** (SAS-01, SAS-02, ADM-07).
- Module entitlement + **super admin console v1** (create customer account, choose plan, toggle modules, create first admin) — like Payroll's SA screens.
- Audit log (ADM-03), i18n EN/FR (COM-02), document storage basics, PDF template engine.
- `packages/domain` started: money type, apportionment algorithm with tests (BUD-03 scenario: Rs 1,000,000 over 37 unequal units).

#### R1 — MVP: run a building's money (9 weeks, ~4.5 sprints)
*Goal: Palm Plaza runs its calls for funds and collections in Mo Syndic; owners see and pay their account.*

| Sprint | Scope | Spec IDs |
|---|---|---|
| S1 | Property hierarchy, units, keys & tantièmes with total check, site file | PRO-01/02/03/08/09/11 |
| S2 | Register of co-owners, joint owners/companies, usufruct, tenants link, owners abroad prefs, dated transfers; **Excel import with anomaly report** | PRO-04/05/06/07/12 |
| S3 | Budget by heading & key, schedule (quarterly/monthly), apportionment, fonds de prévoyance call, **issue calls in one run** (PDF + email in owner's language, payment reference, static MauCAS QR) | BUD-01/02/03/04/06 |
| S4 | Owner sub-ledger (double-entry, immutable), receipts (transfer, cheque, cash with numbered receipt), **bank statement import + auto-matching**, allocation oldest-first, e-receipts, aged balance, friendly reminder emails | ACC-04/09, PAY-01/02/04/06/07/08/09, ARR-01 (email), ARR-09 |
| S5 | **Residents' PWA**: home (balance, next call, payments, incidents, news), statement with documents, documents library, incident reporting with photo & tracking, directory, announcements; staff incident triage; exports; basic dashboard | APP-01…06/08/11, DOC-01/02, COM-01 (email/in-app), MNT-01/02/04, ACC-10, ADM-04, RPT-01 (basic) |

**MVP exit criteria:** blocking scenarios BUD-03, ACC-09, ADM-02/03, SAS-02 green; Palm Plaza data migrated and one full quarterly call cycle run in parallel with the old tools; ≥ 60% of receipts matched automatically from bank statements.

#### R2 — Zoho Books, online payments, WhatsApp, firm invoicing (5 weeks)
- Zoho Books connection per organisation (OAuth, data centre, plan & API usage), sync engine (queue, retries, idempotency, error list), contacts/invoices/payments/credit notes push, bills pulled & flagged, daily reconciliation, budget vs actual and council accounts from Zoho reports — ACC-01/02/03/05/06/07, ADM-08, SUP-04.
- Card payments (MIPS/Peach) with per-syndicat merchant account; payment in two taps — PAY-03, APP-03.
- WhatsApp & SMS channel (notices, receipts, reminders, OTP) — MSG add-on.
- Syndic fees & à la carte services invoiced from the firm's Zoho org; group-company invoices as suppliers — INV-01/02.
- Year-end adjustment — BUD-08.

#### R3 — General meetings, e-voting, council (7 weeks)
- AGM planning & back-schedule, resolution library with majority types, notices with 15-day check and delivery proof, consent register & ⅓ objection tracking, printed letters batch — GOV-01/02/03/05, COM-04/05/07.
- Meeting pack (accounts, budget, contracts, quotes) — GOV-04.
- **Proxy engine** (caps, excluded persons) & e-proxies with instructions — GOV-06.
- **Remote voting before the meeting** with OTP, receipts, change until cut-off, time zones — GOV-07/09/11 (switch per syndicat).
- **Live meeting**: electronic attendance (tablet/QR), live in-app voting for remote participants (video via external link), single tally, amended resolutions rule, **majority engine** incl. second vote, vote suspension for arrears — GOV-08/10/12/13, ARR-05.
- Minutes generated & signed in meeting / remotely (OTP e-signature), notification to opposing/absent with 664-114 text, register of decisions, mandates & council — GOV-14…19, DOC-03/04.
- Council space: accounts & documents, approvals on mobile, monthly dashboard, opinions — CNL-01/02/03/05; residents' meetings space — APP-07.
- Load test: all owners voting in the last hour.

#### R4 — Suppliers, bills & procurement (6 weeks)
- Supplier file with document expiry (BRN, VAT, CIA, insurance), contracts — SUP-01/06.
- Bill capture (dedicated email address/upload) with **AI reading** + confidence score, coding proposal, threshold approvals, related-party control — SUP-02/03/05, AI-01/06.
- Procurement: needs, routes & delegations, RFQ templates by trade, invitations, **sealed quotes**, comparison, written award, PO with e-signature, 3-way match, transparency file, purchasing register, supplier portal, urgent works — PRC-01…05/07…10/14/15, SUP-08, BUD-05.

#### R5 — Legal recovery, maintenance log, dashboards (5 weeks)
- Mise en demeure with proof, interest & penalties, payment plans, état daté with 15-day alert, 25% arrears alert — ARR-01 (full)/02/03/04/07/08.
- Work orders with costs, maintenance log per building, preventive maintenance — MNT-03/05/06.
- KPI dashboards & portfolio legal alerts — RPT-02/03.
- Takeover of a syndicat from a previous syndic, archive handover & retention — ADM-05, DOC-05; per-mandate configuration screens — ADM-01.
- Hardening: penetration test, restore test, DPIA sign-off → **general availability**.

#### Phase 2 — R6 to R10
- **R6 Mobile & Kreol:** Expo app (owner/tenant/council), push notifications, biometric unlock, Kreol Morisien, offline inspections — APP-01 (native), COM-03, MNT-07.
- **R7 Self-service SaaS:** online sign-up & verification, guided set-up, trial, subscription billing (card/MauCAS), lifecycle (overdue → read-only), operator console v2, metering, terms & status page, **white-label branding**, MRA e-invoicing for fee/subscription invoices (reuse connector), standing orders, supplier payment batches — IND-01…08, SAS-03…09/12/13, INV-03/04/05, PAY-05/10.
- **R8 Rental Lite:** management mandates, leases & alerts, rent calls & receipts, landlord statements & payout, landlord portal — REN-01…04/06.
- **R9 FSM product:** separate module & DB schema, standalone or connected, photo-proof visits (live camera, server time, geofence, SHA-256), rounds, states & anomalies, supervisor dashboard, export to **Digital Breez Payroll**, client monthly reports — FSM-01…12.
- **R10 Advanced:** insurance claims, cyclone procedures, private works, breaches, litigation file, third parties with rights of use, metered charges, supplier rating, Q&A in RFQs, works contracts, renewals, syndic tender, shared AGM preparation, polls, report builder, AI triage/draft minutes/automations, open API & webhooks — MNT-08…11, ARR-06, PRO-10, BUD-07, SUP-07, PRC-06/11/12/13, CNL-04, COM-08, RPT-04, AI-02/03/04, ADM-06.

#### Phase 3 — R11
Full rental (inventories, applications, e-signed leases) REN-05/07 · facility bookings & visitors APP-09/10 · AI answers on residence documents AI-05 · FSM stock & client view FSM-13/14.

---

## 10. Go-live & onboarding approach

- **Import templates** (Excel) for units/tantièmes, people, opening balances; anomaly report before validation (PRO-12).
- Opening balances agreed with Zoho Books receivables or previous syndic's handover statement.
- **Parallel run** over one full call cycle per building before switching off old tools.
- Training: workshop per staff profile, one session per council, one-page guide + short video in FR/EN/Kreol for owners.
- Reinforced support during the first quarter of each new customer.
- Repeatable onboarding checklist so Digital Breez can onboard a new syndic firm in days, not weeks (this is what makes it sellable).

---

## 11. Acceptance testing

The spec's **blocking scenarios (Section XI) become automated tests**, run in CI on every release, mapped to the release that delivers them:

| Release | Blocking scenarios |
|---|---|
| R0–R1 | Rs 1,000,000 over 37 unequal units sums exactly · edit of validated entry impossible · co-owner opening another syndicat's document refused & logged · cross-tenant URL manipulation refused · full export readable without the platform · backup restore within RTO |
| R2 | Same call pushed twice to Zoho creates nothing new · MauCAS/transfer payment matched & receipted · owner in France pays by card · bill entered in Zoho flagged not approved |
| R3 | Owner in Australia votes in own time zone · amended resolution rule · 13-month debtor's votes suspended · 4th proxy >20% and employee proxy refused · 664-35 at 40% → second vote · notice at 14 days blocked · notification with 664-114 text |
| R4 | Cleaning bill to fonds de prévoyance refused · group-company bill without AGM authorisation blocked · order above delegation with one quote blocked · late quote refused, sealed until deadline · non-cheapest award needs reasons · bill above PO held |
| R7 | Unpaid subscription → read-only with export · operator access without permission refused · FSM customer adds platform: one login, one bill · independent 40-unit building live same day · fee invoice cleared by MRA |
| R9 | Gallery photo refused · photo 800 m away flagged · unvisited sites marked missing, reversible · standalone FSM company report · attendance to Payroll without re-keying |

---

## 12. Decisions needed for sign-off

| # | Decision | My recommendation |
|---|---|---|
| **D1** | **Brand & IP**: "Mo Syndic" is also the name of customer #1 (Mo Syndic Services Co. Ltd). | Get a short written agreement that Digital Breez owns the product, code and the "Mo Syndic" product name, and that Mo Syndic Services is a customer/design partner. Offer white-label so competitor firms can show their own brand. |
| **D2** | **Technology**: TypeScript stack (Section 6) vs. Python/FastAPI like Payroll. | TypeScript. |
| **D3** | **Hosting region**: Railway EU West (Amsterdam). | Yes — strongest DPA s.36 position; Mauritius data centre only if a client demands it. |
| **D4** | **Accounting model**: built-in sub-ledger + essential accounting as core; Zoho Books as add-on. | Yes (removes a cost barrier for small buildings; Digital Breez clients still get Zoho). |
| **D5** | **Money flow**: Digital Breez never holds funds; per-syndicat merchant accounts. | Yes. Choose first gateway: **MIPS** (most common in Mauritius) — needs a merchant agreement per syndicat/firm. |
| **D6** | **MVP scope & pilot**: R1 as defined, pilot Palm Plaza with Mo Syndic Services. | Yes. Need from Mo Syndic: Palm Plaza division schedule, owner register, last budget & AGM minutes, bank statements (anonymised for staging). |
| **D7** | **Rental**: Rental Lite in Phase 2 (R8) rather than Phase 3. | Yes, if landlords/agents are a sales target. Can be moved before R4 if a paying landlord client appears. |
| **D8** | **Pricing**: tiers and indicative prices in Section 5. | Validate with 2–3 prospects; I build plans/limits as configuration so prices can change anytime. |
| **D9** | **Remote voting legal opinion**: obtained by the customer (Mo Syndic Services) before first use; model règlement clause. | Yes; feature ships switched off per syndicat until recorded. Digital Breez Terms state we provide tools, not legal advice. |
| **D10** | **Domain names**: e.g., mosyndic.mu / app.mosyndic.mu / api.mosyndic.mu. | Register now (.mu and .com). |
| **D11** | **Mobile store accounts** under Digital Breez Ltd (Apple Developer, Google Play). | Yes — needed by R6 (Apple D-U-N-S number can take weeks; start early). |
| **D12** | **Visual identity**: Mo Syndic gold & ink (2026 profile) vs. original green; logo files. | Need final logo/colours before R1 sprint 5 (resident app). |
| **D13** | **Staff-seat limits per plan** (5 / 25 / 200) and "unlimited residents". | Yes — confirms your "max 200 users per property manager" brief applies to staff, not residents. |
| **D14** | **FSM first users**: Mo Syndic site staff or a group cleaning company; link with the existing ATM cleaning app (reuse or replace?). | Decide by R8; may move earlier if a cleaning company is ready to pay. |

### What happens after sign-off

1. I create the `mosyndic` monorepo and local Docker sandbox, and walk you step by step through: a new GitHub repository, a new Railway project (EU West) with staging + production environments, and the domain DNS.
2. Sprint 0 (R0) starts; first demo after 2 weeks: log in, create a customer account in the super admin console, switch modules on/off, isolation tests passing.
3. In parallel you collect from Mo Syndic Services the Palm Plaza data listed in D6.

---

## Change log

| Version | Date | Change |
|---|---|---|
| 1.0 | 20 Nov 2026 | First design & plan derived from Mo Syndic Platform Specification v1.4 |
