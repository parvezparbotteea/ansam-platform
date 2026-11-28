# Property Management Platform — Product Design & Delivery Plan

**Working name: Ansam** (final name chosen at sign-off, Section 3)

| Document control | |
|---|---|
| Product owner of the software | Digital Breez Ltd, which owns the software, source code, brand and platform |
| First customer | Mo Syndic Services Co. Ltd (property manager) |
| Based on | *Mo Syndic Platform Specification v1.4* (17 Nov 2026) and the product decisions of 20 Nov 2026 |
| Version | **1.2, final for sign-off**, 20 Nov 2026 |
| Supersedes | v1.0 and v1.1 (working drafts) |

---

## 1. Purpose and summary

This document defines **what** the platform will do, **for whom**, **how it will be sold**, and **in which phases** it will be delivered. Once signed, it is the baseline for development. Changes after signature follow the change control in Section 11.

**In one paragraph.** Digital Breez Ltd will build and operate a multi-tenant SaaS platform for property managers (syndics) in Mauritius. Each property manager gets its own secure account. In it, the manager sets up the properties (syndicats) it manages and its staff, then invites its residents, who self-register by email. Residents see only their own unit and their own property. The property manager issues calls for funds to its residents. Residents pay the property's bank account by internet banking or Juice, declare their payment in the portal, and the manager confirms it. Digital Breez charges the property manager a monthly fee based on the number of units it manages. **A first sellable version (MVP) is planned in about 10 weeks**, followed by general meetings with remote voting, then integrations (Zoho Books, MIPS) and native mobile apps.

---

## 2. Scope

### 2.1 In scope

| Area | Summary | Phase |
|---|---|---|
| Accounts & access | Property-manager accounts, staff, resident self-registration, strict isolation | 1 |
| Properties | Properties, buildings, units, tantièmes, Excel import | 1 |
| Calls for funds | Budget, apportionment, fonds de prévoyance, notices with payment reference | 1 |
| Collections | Transfer/Juice payment, "I have paid" declaration, staff confirmation, receipts, arrears, reminders | 1 |
| Resident portal | Balance, statements, how to pay, documents, announcements, incidents | 1 |
| Staff back-office | Dashboard, all management screens, exports | 1 |
| Governance & recovery | Bank statement matching, legal recovery, état daté, AGM with e-proxies & remote voting, council space | 1b |
| Integrations & mobile | Zoho Books, native iOS/Android apps, MIPS QR, WhatsApp/SMS, supplier bills, maintenance log, live AGM, Kreol | 2 |
| Extensions | Rental management, self-service sign-up, field service with photo proof, MRA e-invoicing, bookings, AI assistant, open API | 3 |

### 2.2 Out of scope

- **Procurement and tenders**: requests for quotation, sealed quotes, syndic tender, transparency file, supplier portal (spec PRC-01…15, SUP-05 tender rules, SUP-08, IND-07).
- **Escrow or collection accounts.** Digital Breez never receives or holds residents' money. All payments go directly to the property's bank or merchant account.
- **Code ownership by customers**, and the tender/proposal sections of the source specification. The software remains the property of Digital Breez Ltd. Customers own their data and can export it at any time.
- Payroll, which is handled by Digital Breez Payroll; access-control/CCTV hardware; property listings; tenant credit checks.

---

## 3. Product name

The product carries its own brand, distinct from any customer's name. Proposed names rooted in Mauritius, working in English, French and Kreol:

| Name | Meaning | Choice ☐ |
|---|---|---|
| **Ansam** (recommended) | Kreol "together": the spirit of co-ownership | ☐ |
| Lakour | Kreol "the courtyard": the shared space of a community | ☐ |
| Nou Lakaz | Kreol "our home" | ☐ |
| Kopro | Short for *copropriété* | ☐ |
| Kartie | Kreol "neighbourhood" | ☐ |
| Vakoa | The vacoas (pandanus) tree, common across Mauritius | ☐ |
| Syndik.mu | Descriptive name | ☐ |

The chosen name is subject to a domain availability check (.mu / .com) and a trademark search before it is published.

---

## 4. Users and access

### 4.1 Structure

```
Digital Breez Ltd (platform operator)
 └─ Property manager (customer account)     e.g. Mo Syndic Services Co. Ltd
     ├─ Staff: 10 to 15 per manager          admin, property officers, accountant, read-only
     └─ Properties (syndicats)               e.g. Palm Plaza, MAB Building, Morning Sun
         └─ Buildings (optional) › Units     typically 50 to 200 units per property
             └─ 1 resident login per unit
```

### 4.2 Isolation rules

1. **Between property managers:** complete separation. One manager can never see another manager's data. This is enforced by the database itself and tested automatically at every release.
2. **Between properties of the same manager:** a resident of property X sees nothing of property Y: no units, names, documents, announcements or amounts.
3. **Staff** can be limited to the properties they handle. The manager's admin sees all properties.
4. **A person owning units in two properties** uses one login and switches between their units. Each view shows only that unit.

### 4.3 Resident self-registration

1. The manager imports the unit list (Excel template: unit, owner name, email, phone, tantièmes) or enters it on screen.
2. The manager sends invitations, for one unit, a whole property, or all properties.
3. The resident receives an email (English or French) with a **personal, single-use link valid for 14 days**, which can be re-sent.
4. The resident confirms their details, creates a password, and accepts the terms of use and privacy notice.
5. The manager sees each unit's status: *not invited / invited / registered / expired*.
6. When a unit is sold, the manager closes the former owner's access and invites the new owner. History is kept.

### 4.4 Roles

| Role | Rights |
|---|---|
| Platform operator (Digital Breez) | Creates property-manager accounts, enables features, views unit counts for billing. No access to resident data without the manager's written permission. |
| Manager admin | Full control of the manager's account: properties, staff, settings |
| Property officer | Assigned properties: units, residents, calls, payments, announcements, incidents |
| Accountant | Calls for funds, payments, confirmations, statements, exports |
| Read-only | Consultation only (e.g., director, auditor) |
| Resident | Own unit only: balance, statements, payment instructions, payment declaration, documents, announcements, incidents |
| Council member (Phase 1b) | Their property: accounts, documents, comments, AGM preparation |

---

## 5. Commercial model

**Digital Breez invoices each property manager monthly based on the number of units it manages. All functionality is included for every customer, with no feature tiers.** Residents never pay Digital Breez.

> **Prices are indicative.** The figures below are nominal, used to build and test the billing logic. Final prices will be set by Digital Breez after market research, and can be changed at any time as settings, without development.

**Indicative graduated bands**, applied to the manager's total units across all its properties (per month, excluding VAT):

| Units in the band | Rate per unit in the band | Monthly fee when the band is full |
|---|---|---|
| Units 1 – 10 | Rs 200 | Rs 2,000 |
| Units 11 – 25 | Rs 175 | Rs 4,625 |
| Units 26 – 50 | Rs 150 | Rs 8,375 |
| Units 51 – 100 | Rs 100 | Rs 13,375 |
| Units 101 + | Rs 50 | – |

Pricing is **graduated**, like tax bands: each unit is charged at the rate of the band it falls in, so adding a unit always adds to the bill. *Examples:* 8 units = Rs 1,600 · 11 units = 10 × 200 + 1 × 175 = Rs 2,175 · 40 units = Rs 6,875 · 120 units = Rs 14,375 · 400 units = Rs 28,375.

- **Counted unit:** a unit with an active call for funds or an active resident login in the month. Parking spaces and store rooms attached to a main unit, and archived properties, are not counted.
- **Included:** all features as they are released, up to 15 staff logins, and 1 resident login per unit.
- **Pass-through costs (later phases):** WhatsApp/SMS messages. MIPS card/QR fees are paid by the property to MIPS directly.
- **Invoicing:** Digital Breez invoices from its own accounting system based on the monthly unit report in the operator console. Automatic subscription invoicing is planned for Phase 3.

---

## 6. Functional design of the first version (Phase 1)

### 6.1 Calls for funds
- Annual budget per property by heading, apportioned to units by tantièmes. **Shares always add up exactly to the amount called**, to the cent.
- Quarterly schedule by default (Code Civil Mauricien), or monthly if the AGM decides. **Fonds de prévoyance** called separately, at least 5% of the budget.
- All calls issued in one run: a PDF notice per unit in the resident's language, sent by email and available in the portal.
- Each notice shows the **property's bank account**, **Juice payment instructions** and a **unique payment reference per unit and call**.
- Validated amounts are never modified. Corrections are made by a logged reversal.

### 6.2 Collections
1. The resident pays the property's account by internet banking or Juice, quoting the reference.
2. In the portal the resident clicks **"I have paid"** and enters amount, date and method, with an optional screenshot.
3. Staff check the bank and **confirm or reject** (with a reason) from a "Payments to confirm" list.
4. Staff can also record payments received directly (transfer, cheque, cash) with a numbered receipt.
5. Once confirmed, the payment settles the oldest amounts due first, an **e-receipt is emailed**, and the resident's balance updates.
6. Arrears by age (0–30, 31–60, 61–90, 90+ days) and reminder emails.

### 6.3 Resident portal
Installable on any smartphone from the browser, and works on entry-level phones and slow connections. English and French.
Home (balance, next due date, latest payments, news) · account statement with each notice · how to pay and "I have paid" · documents (règlement, minutes, budget, insurance) · announcements · incident reporting with photo and status tracking · contact the manager.

### 6.4 Staff back-office
Dashboard (amounts called vs collected, arrears, payments to confirm, open incidents, pending invitations) · properties & units · residents & invitations · budgets & calls · payments · arrears & reminders · announcements · documents · incidents · exports (Excel, CSV, PDF) · staff & roles · settings (bank details, logo, document templates).

---

## 7. Delivery roadmap

Delivery runs in **two-week sprints**, each ending with a demonstration of working software on a test environment. Durations are estimates and are confirmed sprint by sprint.

### Phase 1: Sellable first version (~10 weeks): *sales start at the end of Phase 1*

| Sprint | Weeks | Deliverable |
|---|---|---|
| S0 | 1–3 | Foundation: secure login (staff with two-factor authentication), property-manager accounts, data isolation and automated isolation tests, roles, audit log, English/French, operator console, test and production environments |
| S1 | 4–5 | Properties, buildings, units, tantièmes with total check, Excel import with error report, staff assigned to properties |
| S2 | 6–7 | Residents per unit, email invitations and self-registration, resident portal, documents, announcements |
| S3 | 8–9 | Budget, schedule, apportionment, fonds de prévoyance, issue of calls (PDF + email + reference + bank/Juice details), owner statements |
| S4 | 10 (+1 week buffer) | "I have paid" and confirmation, receipts, allocation, arrears and reminders, incidents, dashboards, exports, monthly unit report for billing |

**Pilot:** Palm Plaza (Mo Syndic Services) runs one real quarterly call in parallel with its current tools, then switches over.

### Phase 1b: Governance & recovery (~8 weeks, weeks 11–18): *free upgrade for all customers*

| Sprint | Deliverable |
|---|---|
| S5 | Bank statement import with automatic matching on references; several apportionment keys (lifts, building, parking); year-end adjustment; transfer of ownership with balances |
| S6 | Legal recovery: graduated reminders, formal demand (mise en demeure), late interest, payment plans, **état daté**, alert before 25% arrears |
| S7–S8 | **General meetings**: planning, agenda and resolutions with their majority, notice with 15-day check and proof of receipt, meeting pack, **electronic proxies**, **remote voting before the meeting** (one-time code, times shown in the owner's time zone), attendance, automatic majority calculation (second vote, suspended votes), minutes, notification to those opposing or absent |
| S9 | Council space; syndic mandate and insurance expiry alerts; legal alerts dashboard |

*Remote voting is switched on per property only once the manager has recorded its legal basis (règlement clause or AGM decision).*

### Phase 2: Integrations & mobile (~12 weeks, weeks 19–30)

- **Zoho Books**: each property linked to its own Zoho Books organisation; calls for funds created as invoices, payments and supplier bills pushed by API.
- **Native mobile apps** for iOS and Android (one app for all managers), with push notifications.
- **MIPS QR / card payment** for residents, paid directly to the property's merchant account.
- WhatsApp and SMS notifications.
- Supplier bills with approval by threshold and automatic reading of bills.
- Maintenance log, preventive maintenance, work orders.
- Live general meetings (in-app voting during the meeting, with a video link), electronic signature of minutes.
- Kreol Morisien for residents.

### Phase 3: Extensions (from week 31, in order of market demand)

Rental management for landlords and agents · self-service sign-up and automatic subscription billing · white-label branding per manager · field service with photo proof (linked to Digital Breez Payroll) · MRA e-invoicing of managers' fee invoices · facility bookings and visitors · insurance claims and cyclone procedures · AI assistant · open API.

---

## 8. Technical and security summary

| Topic | Commitment |
|---|---|
| Platform | Cloud SaaS on Railway (EU region), with separate test and production environments |
| Technology | TypeScript, PostgreSQL database with row-level isolation per property manager; mobile apps in React Native (Phase 2) |
| Security | Encrypted connections and storage, two-factor authentication for staff, audit log of sensitive actions, regular backups with restore tests |
| Personal data | Data Protection Act 2017: the property manager is the data controller and Digital Breez is the processor, under a data processing agreement |
| Availability target | 99.5% per month, planned maintenance announced 48 hours ahead |
| Data reversibility | Full export of a property's data (Excel/CSV/PDF) at any time |

---

## 9. Assumptions and dependencies

| # | Item | Owner | Needed by |
|---|---|---|---|
| A1 | Pilot data for Palm Plaza: unit list with tantièmes, owner names and emails, latest budget, property bank details | Mo Syndic Services | Week 4 |
| A2 | Product name chosen (Section 3); domain registration | Product owner / Digital Breez | Week 3 |
| A3 | Logo and colours of the product | Digital Breez | Week 6 |
| A4 | Legal basis for remote voting in each property (règlement clause or AGM decision), supported by a legal opinion | Property manager | Before first remote vote |
| A5 | Availability of the pilot team for sprint demonstrations and testing (about 2 hours every two weeks) | Mo Syndic Services | Throughout |
| A6 | Apple and Google developer accounts in the name of Digital Breez Ltd | Digital Breez | Week 19 |
| A7 | MIPS merchant agreements per property (for card/QR payment) | Property manager | Phase 2 |
| A8 | Zoho Books organisation per property, where Zoho integration is wanted | Property manager | Phase 2 |

Digital Breez provides software tools. It does not provide legal advice. Compliance of each property's decisions remains the responsibility of the property manager.

---

## 10. Acceptance criteria

Each phase is accepted when its features work as described above on the test environment and the following checks pass:

**Phase 1**
- A call of Rs 1,000,000 across 37 units with unequal tantièmes splits into shares that add up to exactly Rs 1,000,000.00.
- A resident of one property cannot open any data of another property, and a user of one manager cannot reach another manager's data. Every attempt is refused and logged.
- A validated amount cannot be edited. A correction is made by a logged reversal.
- A resident receives an invitation, self-registers, sees their balance, declares a payment, and receives a receipt after staff confirm it.
- A full export of a property can be read without the platform.

**Phase 1b**
- Notice sent less than 15 days before the AGM: blocked or flagged.
- Fourth proxy to one holder above 20% of the votes, or a proxy given to the syndic's employee: refused with a reason.
- Owner in arrears for more than a year: votes suspended and majority recalculated.
- Owner abroad votes remotely: times shown in their time zone, receipt sent, vote counted in the minutes.
- Resolution under art. 664-35 obtaining at least one third of the votes: second vote offered in the same meeting.

**Phase 2**
- The same call sent twice to Zoho Books creates no duplicate invoice.
- A resident pays by MIPS QR or card: payment recorded against the right call, receipt sent.

---

## 11. Change control

- After signature, any change to scope, priorities or acceptance criteria is recorded in a new dated version of this document.
- Priorities within a phase may be re-ordered by agreement at sprint reviews, without a new version, provided the phase content is unchanged.
- Requests that add scope are estimated and scheduled into a later sprint or phase.

---

## 12. Sign-off

By signing, the parties approve this document as the baseline for the development of the platform, including the scope (Section 2), the product name selected in Section 3, the access model (Section 4) and the phased roadmap (Section 7). The prices in Section 5 are indicative and are not binding.

| | **Product Owner** | **Digital Breez Ltd** |
|---|---|---|
| Name | | |
| Title | | |
| Signature | | |
| Date | | |

**Comments / reservations:**

&nbsp;

&nbsp;
