# Property Management SaaS (working name "Ansam") — Product Design & Delivery Plan

| | |
|---|---|
| **Owner** | Digital Breez Ltd: owns the software, code, brand and platform |
| **First customer** | Mo Syndic Services Co. Ltd, a property manager (syndic firm) |
| **Source** | *Mo Syndic Platform Specification v1.4* (requirement IDs kept for traceability) + Product Owner decisions of 20 Nov 2026 |
| **Version** | v1.1, 20 Nov 2026. Replaces v1.0 |
| **Status** | For sign-off by Parvez |

---

## 0. What changed since v1.0

| # | Product Owner decision | Effect on the design |
|---|---|---|
| 1 | Software is Digital Breez property. Mo Syndic is a **customer** (property manager), not the product name. | New product name needed (Section 1). Mo Syndic is "Customer account #1". |
| 2 | Digital Breez sells access to **any property manager**, who manages several properties and gives access to their own residents. | Tenant = property manager. Residents of property X never see property Y (Section 2). |
| 3 | Residents **self-register from an email invitation**. | Bulk invite by email from the unit list (Section 2.3). |
| 4 | **No escrow.** Digital Breez bills property managers **per unit managed, volume bands, all features included**. Property managers bill residents, who pay by **internet banking / Juice transfer**. MIPS QR comes later. | No payment gateway in the MVP. Payment by reference, then "I have paid" declaration and staff confirmation (Section 4.2). Digital Breez's billing is based on property count (Section 3). |
| 5 | **Remove the tender part.** | Procurement module (RFQ, sealed quotes, tender for a syndic, transparency file: PRC-01…15, SUP-08) **removed from scope**. Section XII of the spec (code ownership, proposal) also removed. Simple supplier bills stay for later. |
| 6 | **10–15 staff** per property manager; **50–200 residents** per property; **1 resident login per unit**. | Plan limits set to these numbers (Section 3). |
| 7 | **Zoho Books later**: API push of invoices and bills only; **1 property = 1 Zoho organisation**. | Moved to Phase 2. Our platform keeps the owner accounts. |
| 8 | **Sellable as soon as possible.** | Thin MVP that can be sold in about **10 weeks** (Section 5). |

---

## 1. Product name proposals

The product must not carry a customer's name. Here are short names rooted in Mauritius that work in English, French and Kreol:

| Name | Meaning / angle | Possible domain |
|---|---|---|
| **Ansam** ⭐ | Kreol "ensemble / together": the spirit of co-ownership. Short, positive, easy to say for foreign owners. | ansam.mu |
| **Lakour** | Kreol "the courtyard": the shared space of a home or community | lakour.mu |
| **Nou Lakaz** | Kreol "our home": warm, resident-facing | noulakaz.mu |
| **Kopro** | Short for *copropriété*, so the job is obvious in FR/EN | kopro.mu |
| **Kartie** | Kreol "neighbourhood" | kartie.mu |
| **Vakoa** | The vacoas (pandanus) tree, found all over Mauritius | vakoa.mu |
| **Syndik.mu** | Descriptive, good for search ranking | syndik.mu |

**Recommendation:** **Ansam**, with the tagline *"Gestion de copropriété, ansam"* / *"Property management, together"*. Before deciding: check domain availability (.mu and .com) and do a trademark search at the Industrial Property Office (MoFED) and on the app stores. "Ansam" is used as the working name in the rest of this document.

---

## 2. Tenancy and access model

### 2.1 Who is who

```
Digital Breez (super admin / operator)
 └─ Property manager = customer account   e.g. Mo Syndic Services Co. Ltd   ← pays Digital Breez
     ├─ Staff (10–15)                     admin, property officers, accountant
     └─ Properties (syndicats)            e.g. Palm Plaza, MAB Building, Morning Sun…
         └─ Buildings (optional) › Units  (50–200 units per property)
             └─ Resident login (1 per unit): owner, or tenant if the owner delegates
```

### 2.2 Isolation rules

- **Between property managers:** complete isolation, enforced in the database (PostgreSQL row-level security on `tenant_id`). Automated tests try to cross tenants on every release.
- **Between properties of the same manager:** every resident record, call, payment, document, announcement and incident carries `property_id`. A resident's login is scoped to **their unit and their property only**. A resident of Palm Plaza can never see anything of MAB Building: no units, no documents, no announcements, no names.
- **Staff scoping:** staff can be limited to some properties (e.g., an officer handling 5 of the firm's 20 properties). The admin sees all of them.
- **One email, several units:** if the same person owns units in two properties, they get one login and choose between them with a property switcher. Each view still shows only that unit's data.

### 2.3 Resident self-registration

1. Staff import the unit list (Excel template: unit, owner name, email, phone, share/tantièmes) or type it in.
2. Staff click **"Send invitations"**, for one unit, one property, or all.
3. Each resident receives an email in FR or EN with a **personal, single-use, time-limited link** (valid 14 days, can be re-sent).
4. The resident opens the link, confirms name and phone, sets a password (or chooses email one-time code login), and accepts the terms and privacy notice.
5. The account is linked to that unit only. Staff see the invitation status per unit: *not invited / invited / registered / expired*.
6. If the owner changes (sale), staff close the old access and invite the new owner. History is kept.

*Rule: 1 resident login per unit (Product Owner decision). Joint owners or a tenant can be added later as an option without changing the design.*

### 2.4 Roles in the MVP

| Role | Can do |
|---|---|
| **Super admin (Digital Breez)** | Create property-manager accounts, set plan & property limit, enable modules, view usage for billing. No access to resident data unless the customer grants it. |
| **Manager admin** | Everything in their account: properties, staff, settings |
| **Property officer** | Assigned properties: units, residents, calls, payments, announcements, incidents |
| **Accountant** | Calls, payments, confirmations, statements, exports |
| **Read-only** | View only (e.g., director, auditor) |
| **Resident** | Own unit: account balance, statements, pay instructions, declare payment, documents, announcements, incidents |
| *Council member (Phase 1b)* | Property-wide view of accounts, approvals, AGM preparation |

---

## 3. Commercial model: how Digital Breez charges

**Digital Breez charges the property manager by the number of properties (units: apartment, villa, shop, office, plot) it manages. All functionality is included; there are no feature tiers.** Residents never pay Digital Breez.

**Volume pricing (Product Owner decision, 20 Nov 2026).** The manager's **total unit count across all its syndicates** sets the band, and **every unit is charged at that band's rate**:

| Total units managed | Rate per unit / month* |
|---|---|
| 1 – 10 | Rs 200 |
| 11 – 25 | Rs 175 |
| 26 – 50 | Rs 150 |
| 51 – 100 | Rs 100 |
| 101 + | Rs 50 |

**Examples (floor rule applied):** 8 units = 8 × 200 = Rs 1,600 · 40 units = 40 × 150 = Rs 6,000 · 120 units = Rs 10,000 (floor; 120 × 50 would be Rs 6,000) · Mo Syndic with e.g. 400 units = 400 × 50 = Rs 20,000 / month.

\*Assumed to be **monthly, excluding VAT**. Bands and rates are stored as configuration, so they can change without code changes, and a special rate can be set for a given customer.

**Floor rule (Product Owner decision, 20 Nov 2026: ON).** Pure volume pricing would let a manager pay *less* by adding units (100 units = Rs 10,000 but 101 units = Rs 5,050). So the bill is never lower than the price of the top of the previous band:

`Monthly fee = max( units × band rate , floor of the band )`

| Total units | Rate | Floor (top of previous band) | Units where the floor applies |
|---|---|---|---|
| 1 – 10 | Rs 200 | none | none |
| 11 – 25 | Rs 175 | 10 × 200 = Rs 2,000 | 11 units (Rs 2,000 instead of Rs 1,925) |
| 26 – 50 | Rs 150 | 25 × 175 = Rs 4,375 | 26–29 units |
| 51 – 100 | Rs 100 | 50 × 150 = Rs 7,500 | 51–74 units (75 units = Rs 7,500 exactly) |
| 101 + | Rs 50 | 100 × 100 = Rs 10,000 | 101–199 units (200 units = Rs 10,000 exactly) |

Result: the monthly bill **never goes down when a unit is added**. The floor is a setting (on by default) and can be switched off per customer. The invoice line shows "Minimum for band" when the floor applies.

**What a counted unit is:** a unit with at least one active call for funds or an active resident login in the month. Parking spaces and store rooms attached to a main unit are not counted. Archived properties are not counted.

**Included for every customer:** all modules as they are released (calls, payments, resident portal, documents, announcements, incidents, AGM & e-voting, recovery, council space, mobile apps, Zoho Books sync), up to 15 staff logins, 1 resident login per unit.

**Charged separately only where a third party bills us per use (later phases):** WhatsApp/SMS messages, MIPS transaction fees (paid by the property, not via Digital Breez).

**Billing in the MVP:** the super admin console shows each customer's counted units for the month, the band, the rate and the total. Digital Breez issues the invoice from its own Zoho Books as today. Automatic subscription invoicing comes in Phase 3.

---

## 4. Key functional design (MVP)

### 4.1 Money: calls for funds (appels de fonds)
- Budget per property by heading. Apportionment by tantièmes (one general key in the MVP; extra keys in Phase 1b). Amounts are held to the cent and **the shares always add up exactly** (documented rounding rule).
- Schedule quarterly (Code Civil default) or monthly. **Fonds de prévoyance** call of at least 5%, shown separately.
- **Issue the calls in one run**: a PDF notice per unit in the resident's language, emailed, and visible in the portal.
- Each notice shows the **property's own bank account**, **Juice instructions** and a **unique payment reference** (e.g., `PP-A12-2601`).
- Validated entries are never edited. Corrections are made by reversal, and everything is logged.

### 4.2 Collections (no gateway)
1. The resident pays by internet banking or Juice to the property's account using the reference.
2. In the portal, the resident taps **"I have paid"**: amount, date, method, and an optional screenshot of the transfer.
3. Staff see a **"Payments to confirm"** list, check it against the bank, and confirm or reject with a reason.
4. Staff can also record payments directly (transfer, cheque, cash) with a numbered receipt.
5. On confirmation the payment is allocated to the oldest amounts due, an **e-receipt is emailed**, and the resident's balance updates.
6. *Phase 1b:* bank statement import (CSV/Excel) with automatic matching on the reference, so the accountant stops confirming one payment at a time.
7. *Phase 2:* MIPS QR / card payment.

### 4.3 Resident portal (web app, installable on the phone)
Home (balance, next due date, latest payments, news) · account statement with each call's PDF · how to pay plus "I have paid" · documents (règlement, minutes, budget, insurance) · announcements · report an incident with a photo and follow its status · contact the manager. Works on entry-level phones and slow connections. FR/EN.

### 4.4 Staff back-office
Dashboard (collected vs called, arrears by age, payments to confirm, open incidents, invitations pending) · properties & units · residents & invitations · budget & calls · payments & confirmations · arrears list & reminder emails · announcements · documents · incidents · exports (Excel/CSV/PDF) · staff & roles · settings (bank details, logo, templates).

---

## 5. Phased delivery: what is in each phase

Sprints are 2 weeks long, with a demo on staging at the end of each sprint. Durations are estimates for Claude building and Parvez acting as product owner and tester.

### PHASE 1: SELLABLE MVP (~10 weeks) 🟢 *sell from week 10*

| Sprint | Weeks | Deliverable | Spec IDs |
|---|---|---|---|
| **S0** | 1–3 | Foundation: code base, local Docker sandbox, Railway staging + production, login (staff password + 2FA, residents), property-manager accounts, row-level isolation + tests, roles, audit log, FR/EN, **super admin console** (create manager, plan, property limit, modules) | SAS-01/02, ADM-02/03/07, COM-02 |
| **S1** | 4–5 | Properties, buildings, units, tantièmes with total check, **Excel import** with error report, staff limited to properties | PRO-01/02/03/11/12 |
| **S2** | 6–7 | Residents per unit, **email invitations & self-registration**, resident portal shell, documents, announcements by email + portal | PRO-04/07, APP-01/04/08, DOC-01, COM-01 |
| **S3** | 8–9 | Budget, schedule, apportionment, fonds de prévoyance, **issue calls** (PDF + email + reference + bank/Juice details), owner account statement | BUD-01/02/03/04/06, ACC-04/09 |
| **S4** | 10 (+1 buffer) | **"I have paid" + staff confirmation**, manual receipts, allocation, e-receipts, arrears ageing, reminder emails, incidents with photo, dashboards, exports, usage view for Digital Breez billing | PAY-02/06/07/08, ARR-01/09, APP-02/03/05/06, MNT-01/02/04, RPT-01, ACC-10, ADM-04 |

**Go-live:** Palm Plaza (Mo Syndic) runs one real quarterly call in parallel with its current tools, then moves fully. **Sales to other managers start here.**

### PHASE 1b: governance & recovery, free upgrade for all customers (~8 weeks) 🟡 *weeks 11–18*

| Sprint | Deliverable | Spec IDs |
|---|---|---|
| S5 | Bank statement import & auto-matching; several apportionment keys (lifts, building, parking); year-end adjustment; transfer of ownership with balances | PAY-01 (matching), BUD-08, PRO-05 |
| S6 | Legal recovery: reminder scenario, formal demand (mise en demeure), late interest, payment plans, **état daté**, 25% arrears alert | ARR-02/03/04/07/08 |
| S7–S8 | **AGM**: planning, agenda & resolutions with majority types, notice with 15-day check and proof, meeting pack, **e-proxies**, **remote voting before the meeting** (OTP, owners abroad in their own time zone), attendance, **majority engine** incl. second vote and suspended votes, minutes PDF, notification to those opposing or absent | GOV-01…07, 09, 11…16, ARR-05, COM-04/05, APP-07 |
| S9 | Council space (accounts, documents, comments), syndic mandate & insurance expiry alerts, legal alerts dashboard | CNL-01/03/05, GOV-17/18, RPT-03 |

*Remote voting ships switched off for each property until the manager records its legal basis (règlement clause or AGM decision).*

### PHASE 2: integrations & mobile (~12 weeks) 🔵 *weeks 19–30*

| Deliverable | Spec IDs |
|---|---|
| **Zoho Books** (1 property = 1 organisation): push calls as invoices, payments, supplier bills; connection & error screen | ACC-01/02/05 (one-way), ADM-08 |
| **Native mobile apps** iOS & Android (Expo), push notifications, one app for all managers | APP-01 (native) |
| **MIPS QR / card payment** for residents (money goes to the property's merchant account) | PAY-03 |
| WhatsApp & SMS notifications (metered add-on) | COM-01 channels |
| Suppliers & bills: supplier file, bill upload, approval by threshold, AI bill reading | SUP-01/02/03/06, AI-01/06 |
| Maintenance log & preventive maintenance, work orders | MNT-03/05/06 |
| Live AGM: live voting during the meeting with an external video link, e-signature of minutes | GOV-08/10, DOC-03/04 |
| Kreol Morisien for residents | COM-03 |

### PHASE 3: extend the offer 🟣 *week 31 onward, in the order the market asks for*

| Deliverable | Spec IDs |
|---|---|
| **Rental management** for landlords/agents: leases, rent calls, receipts, landlord statements | REN-01…07 |
| **Self-service sign-up** & automatic subscription billing by Digital Breez, trials, white-label branding | SAS-03…09, SAS-13, IND-01…06 |
| **Field service with photo proof (FSM)** for site staff, linked to Digital Breez Payroll | FSM-01…14 |
| MRA e-invoicing of managers' fee invoices (reuse the Digital Breez MRA connector) | INV-01/03/04 |
| Bookings, visitors, insurance claims, cyclone procedures, AI assistant, open API | APP-09/10, MNT-08/09, AI-02…05, ADM-06 |

### Removed from scope
Procurement & tenders (PRC-01…15, SUP-05 related-party tender rules, SUP-08 supplier portal, IND-07 syndic tender), escrow / collection accounts (PAY-09 escrow part), code ownership and tender proposal sections of the spec.

---

## 6. Technical design (unchanged from v1.0, summarised)

- **Stack:** TypeScript monorepo: Fastify API, PostgreSQL 16 with row-level security, Drizzle migrations (run automatically on deploy), pg-boss background jobs, React back-office, React PWA for residents, Expo mobile in Phase 2.
- **Hosting:** Railway, EU West region; environments local Docker → staging → production; deploy from GitHub after your "push".
- **Files:** encrypted S3-compatible storage with time-limited links. **Email:** transactional provider with SPF/DKIM/DMARC.
- **Sizing:** about 15 staff and up to 200 units per property, with dozens of properties per manager, is a light load. One Postgres instance and one API instance cover year 1. Estimated Railway cost is USD 30–100/month at start.
- **Security & DPA 2017:** staff 2FA, residents' passwords or one-time codes, audit log, encryption, backups with a restore test. Digital Breez is the data processor and the property manager is the controller (data processing agreement template supplied).

---

## 7. Decisions for sign-off

| # | Decision | Recommendation |
|---|---|---|
| D1 | Product name | **Ansam** (after domain + trademark check) |
| D2 | Volume price per unit on total units managed, **with floor rule** (Section 3): **agreed 20 Nov 2026**. Still open: monthly & excl. VAT? | Confirm monthly, excl. VAT |
| D3 | MVP scope = Phase 1 (Section 5) | Yes, sell from week 10 |
| D4 | Interpretation of "remove the tender part" = remove the procurement/tenders module | Confirm |
| D5 | Stack & hosting: TypeScript on Railway EU West | Yes |
| D6 | Pilot: Palm Plaza with Mo Syndic | Need unit list with tantièmes, owner emails, last budget, bank details |
| D7 | Domains (e.g., ansam.mu, app.ansam.mu) | Register once the name is chosen |
| D8 | Logo & colours of the product | Needed before S2 (resident portal) |
