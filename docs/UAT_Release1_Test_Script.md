# Release 1 — user acceptance test script (staging)

Site: **https://app-staging-b777e71b.up.railway.app** · Tick each line (✅ / ❌ + note). About 2 hours.

## Before you start

| # | Prepare | Why |
|---|---|---|
| P1 | Nothing to do: email sending is already configured on staging (sender ansam@digibreez.com) | Invitations, notices, receipts are sent by email |
| P2 | An authenticator app on your phone (Google / Microsoft Authenticator) | Staff sign-in uses 2FA |
| P3 | 3 email addresses you can read, e.g. `parvez+admin@…`, `parvez+owner1@…`, `parvez+owner2@…` (the `+` trick works on Gmail / Outlook / Google Workspace) | One for the manager admin, two for residents |
| P4 | Two browsers (or one normal + one private window) | Manager in one, resident in the other |

Without P1 you can still test, but residents cannot receive their invitation link.

---

## A. Digital Breez console (you, super admin)

| # | Do | Expected |
|---|---|---|
| A1 | Sign in with parvez@digibreez.com (temporary password in `.env.railway-staging`) | Asked to set up 2FA → scan QR → code → choose a new password |
| A2 | Property managers → **New property manager** "Test Syndic Ltd", admin = your `+admin` email | A temporary password is shown **once** |
| A3 | Open the manager → switch off "Rental management", switch on again | Saved, no error |
| A4 | Switch the interface to **FR** | Every label in French |

## B. Manager admin (browser 1, `+admin`)

| # | Do | Expected |
|---|---|---|
| B1 | Sign in with the temporary password | 2FA set-up, then new password |
| B2 | Staff → add a **Property officer** and an **Accountant** | Temporary passwords shown; counter "2 / 15" etc. |
| B3 | Properties → **New property** "Test Residence", code `TEST`, total tantièmes 1000 | Opens with key GEN (1000) and a warning "tantièmes do not add up" |
| B4 | Property file → fill **bank name, account number, Juice** → Save | Saved |
| B5 | Excel import → download template → put 4 units: A-1 (400), A-2 (300), A-3 (300), P-1 parking attached to A-1 (0); Resident/Email for A-1 = `+owner1`, A-2 = `+owner2`; Opening balance A-3 = 1500 → upload | Anomaly report first; fix any error; **Confirm** |
| B6 | Keys & tantièmes | GEN shows **1000 / 1000 balanced** |
| B7 | Units tab | 4 units, P-1 attached to A-1, totals row green |
| B8 | Owner accounts | A-3 balance **Rs 1,500.00** (opening balance) |
| B9 | Try a bad file: duplicate a unit reference in Excel and upload | Error with sheet / row / column; nothing imported |

## C. Residents (invitation and portal)

| # | Do | Expected |
|---|---|---|
| C1 | Residents tab → **Invite everyone not yet registered** | 2 invitations sent; status "Invited" |
| C2 | Emails sent page | 2 emails "Sent" (or "Not sent" if P1 not done) |
| C3 | Browser 2: open the link in the `+owner1` email | Page shows manager, property, unit A-1 |
| C4 | Create the access (password, accept terms) | Lands in the residents' portal, **no 2FA** asked |
| C5 | Portal Home | Only unit **A-1** (with nothing of other units or other properties) |
| C6 | Open the link a second time | "Invitation not valid / already used" |
| C7 | Resident tries `…/app/properties` in the address bar | Sent back to the portal |
| C8 | Phone: open the portal on your mobile | Readable, tabs usable |

## D. Documents and announcements

| # | Do | Expected |
|---|---|---|
| D1 | Manager: Documents → upload a PDF "Règlement", visible to **Residents** | Listed |
| D2 | Upload another PDF visible to **Staff only** | Listed |
| D3 | Resident: Documents | Sees the Règlement only, downloads it |
| D4 | Manager: Announcements → "Water cut Tuesday", send by email | "2 emails queued"; resident sees it in News and receives the email |

## E. Budget and calls for funds

| # | Do | Expected |
|---|---|---|
| E1 | Budget & calls → **New budget**, year **2026**, quarterly | Budget 2026 draft (a past year, so calls are already overdue for the arrears test) |
| E2 | Line "Cleaning" GEN Rs 400,000; Fonds de prévoyance Rs 10,000 → **Record AGM approval** | Refused: minimum 5% = Rs 20,000 |
| E3 | Click **5%**, approve with an AGM date | Status Approved; 4 quarters with due dates 01/01, 01/04, 01/07, 01/10 |
| E4 | **Prepare** Q1 | Draft Rs 105,000; A-1 Rs 42,000, A-2 31,500, A-3 31,500 (parking P-1 has 0 tantièmes, shown on A-1's notice) |
| E5 | Open the PDF of A-1 | Amount, reference `TEST-A1-01`, bank and Juice details |
| E6 | Change a tantième of A-2 (300 → 299), then try to **Issue** Q1 | Refused: "tantièmes changed / keys do not balance". Put it back to 300 |
| E7 | **Issue** Q1, then prepare and issue Q2 | Owner accounts debited; `+owner1` receives the call email (French/English per resident) |
| E8 | Owner accounts → A-1 statement | Q1 charges + fonds de prévoyance lines, running balance |
| E9 | Resident: My account | Balance, reference to quote, notices with PDF |

## F. Payments, arrears, reminders

| # | Do | Expected |
|---|---|---|
| F1 | Resident: **I have paid** Rs 42,000, attach a screenshot | "To confirm" |
| F2 | Manager: Payments → view proof → **Confirm** | Receipt no. 1; resident gets the receipt email; A-1 balance = Q2 only |
| F3 | Resident declares Rs 10 → manager **Rejects** with a reason | Resident sees "Not confirmed" + reason, gets an email |
| F4 | Manager: **Record a payment** for A-2, cash Rs 50,000 | Receipt no. 2; A-2: Q1 settled, part of Q2 |
| F5 | Arrears tab | Ages 0–30 / 31–60 / … by due date; totals |
| F6 | **Send a reminder to every overdue owner** | Only owners with an email get it; running it again → "recently reminded" |
| F7 | Reverse receipt no. 2 (reason "test") | A-2 balance goes back up; receipt marked Reversed |
| F8 | Cancel the Q2 call (reason) | Counter-entries on each account; Q2 can be prepared again |

## G. Incidents

| # | Do | Expected |
|---|---|---|
| G1 | Resident: Incidents → report "Lift stuck", urgency High, with a photo | Listed as New; manager staff receive an email |
| G2 | Manager: Incidents → open → status **Acknowledged**, assign "Lift company", message | Resident gets an email and sees the update |
| G3 | Resident adds a message | Manager sees it in the timeline |

## H. Dashboard, export, security

| # | Do | Expected |
|---|---|---|
| H1 | Dashboard | Called, collected (%), overdue, payments to confirm, open incidents, residents registered |
| H2 | Property → **Export to Excel** | One file, 9 sheets (units, residents, ledger, balances, receipts, calls, incidents…) |
| H3 | Sign in as the **Accountant** (B2) | Can confirm payments; cannot manage staff |
| H4 | Limit the Property officer to another property only → sign in as officer | Test Residence not visible |
| H5 | Console: create a 2nd manager "Other Syndic"; sign in as its admin | Sees **nothing** of Test Syndic |
| H6 | Audit log (manager admin) | Every action above listed with who and when |
| H7 | Wrong password 5 times on any staff account | Account locked 15 minutes |

## I. Sprint 5 — bank import, keys, year-end, sale of a unit

| # | Do | Expected |
|---|---|---|
| I1 | Keys & tantièmes → **New key** "ASC — Lift", total 100 → **Shares** → filter Building A → **Equal shares** → Save | Only building A units have shares; key shows balanced (100/100) |
| I2 | Budget (draft) → set the "Lift maintenance" heading on the ASC key → approve → issue a call | Ground-floor/other-building units pay no lift share; A units pay it |
| I3 | Make a CSV: header `Date,Description,Debit,Credit`, one credit line with A-1's notice reference (e.g. `FLAM A1-01`) and amount, one with unknown text, one debit line | — |
| I4 | Payments → Bank statements → **Import a bank statement** (the CSV) | 2 credits read, debit ignored; A-1 line matched "Reference" and ticked |
| I5 | Assign the unknown line to A-2 with the account list → **Record 2 receipts** | Two receipts, emailed; balances go down; lines show receipt numbers |
| I6 | Import the same file again | "already imported" — no new lines, no duplicate receipts |
| I7 | Resident declares "I have paid", then import a statement line with the same amount within 10 days | Matched "I have paid"; recording it confirms the declaration (no double receipt) |
| I8 | Budget (approved, calls issued) → **Year-end adjustment** → enter actual per heading → **Calculate** | Called vs actual, difference; per-owner amount to pay or credit, by each heading's key |
| I9 | **Post** the adjustment (notify on) | Accounts charged/credited; owners emailed; budget shows Closed |
| I10 | **Cancel** the adjustment (reason) | Reversal entries; balances back; budget Approved again |
| I11 | Owner accounts → a unit that owes → **Sale of the unit** → "kept by the seller", buyer with your `+owner2` email, invite ticked | Unit balance 0; seller balance listed in **Sales history** as Open; buyer invited |
| I12 | Buyer registers and opens My account | Sees "Balance brought forward" from the sale date only — none of the seller's notices or receipts |
| I13 | Sales history → **Edit** → Settled + note | Status Settled |
| I14 | Another unit → sale "paid at the sale" (cheque, notary reference) | A receipt is recorded for the seller's balance; balance 0 |

## J. Sprint 6 — legal recovery

| # | Do | Expected |
|---|---|---|
| J1 | Property → Arrears → **Recovery rules** (manager admin): interest 8 %/an from the formal demand, demand fee Rs 750, deadline 15 days, demand after 60 days, warning at 20 % → Save | Saved; the Accountant and Property officer cannot change these rules |
| J2 | Arrears list | Each owing unit shows its stage (reminder 1/2/3, "Next: formal demand", demand open, plan…); a banner appears if overdue ≥ the warning % of the last 12 months' calls |
| J3 | A unit overdue 60+ days that already had a reminder → **Recovery** → **Formal demand** → check addressee/address, French, charge fee, email on → Issue | Demand no. 1; Rs 750 fee on the owner's account; owner emailed; **PDF** is a one-page registered letter listing the overdue items, deadline, and interest from the demand date (art. 664-77) |
| J4 | Try issuing a second demand for the same unit | Refused: a demand is already open |
| J5 | Edit the demand → registered post number + posting date; then send all reminders | Saved; this unit is skipped ("formal demand open") |
| J6 | Arrears → **Late interest** → preview at today | Lists units with interest (none for units without a demand, as interest runs from the demand); total shown |
| J7 | **Post** the interest | "Late interest" lines on those accounts; run listed; posting again the same day gives "no interest due" |
| J8 | **Cancel** the latest run (reason) | Interest reversed; balances back |
| J9 | Another owing unit → **Payment plan**: total = overdue, 6 instalments, first next month, freeze interest, email on → Create | 6 monthly instalments (rounding on the last); owner emailed the schedule; stage "Payment plan on track"; reminders skip this unit |
| J10 | Owner of that unit → portal **My account** | Card shows the plan and its instalments; any formal demand PDF can be downloaded |
| J11 | Plan → **Mark broken** (reason) | Plan broken; the unit is again eligible for reminders/interest |
| J12 | Owner accounts → a unit → **État daté** → seller/buyer, sale date, French → Issue | État daté no. 1; PDF: amounts owed by the seller (overdue / not yet due), credit, upcoming calls, reserve fund, procedures, art. 664-79 note |
| J13 | États datés list → **Edit** → sale notified today | Opposition deadline = +15 days; dashboard shows the opposition due date |
| J14 | Edit → opposition filed with amount | Status Opposed |
| J15 | Withdraw the demand from J3 (Edit → Withdrawn) | Fee reversed on the owner's account |
| J16 | Dashboard when a property's overdue reaches the warning % (or 25 %) | Orange/red % next to the overdue column; staff receive one alert email when the level rises |

## K. Sprints 7–8 — general meetings

| # | Do | Expected |
|---|---|---|
| K1 | Property → Meetings → **Meeting rules** (manager admin): switch on remote voting without a legal basis → Save | Refused: basis and date required. Enter "Règlement art. …" + date → saved |
| K2 | **New meeting**: ordinary, date 14 days from today, remote voting ticked | Drawer shows red: notice must be sent at least 15 days before |
| K3 | Add resolutions: "Appointment of the managing agent" from the library (absolute majority), "Approval of accounts" (simple), one information item | Majority and article shown on each; order can be changed with ↑ ↓ |
| K4 | Meeting pack: pick 1–2 documents shared with residents; open **Notice with proxy form** (FR and EN) | 2-page PDF: agenda with majorities, how to vote (incl. remote voting deadline), proxy form with For / Against / Abstain boxes |
| K5 | **Send the notice** | Blocked (14 days). Move the date to 20 days → sent; owners emailed; those without email listed "to post"; agenda locked |
| K6 | Owners & notice → **Record posting** for an owner without email (post, date, registered number) | Saved and shown in the Notice column |
| K7 | A unit with a debt due more than a year before the meeting date | Votes suspended badge; its notice says so. **Lift the suspension** with a reason → lifted |
| K8 | Owner (`+owner`) → portal **Meetings** → **I confirm receipt** | Staff see "Receipt confirmed" |
| K9 | Owner → **Give a proxy** to another owner with an instruction on one resolution, confirm with the emailed code | Proxy listed for staff (source Portal); owner receives a confirmation email |
| K10 | Staff → Proxies → record a paper proxy to a person named like a staff member / with "works for the managing agent" ticked | Refused (art. 664-32) |
| K11 | Give 4 proxies to the same owner (staff, paper) so that their votes + proxies exceed 20 % | 4th refused with the 3-proxy / 20 % rule; allowed while under 20 % |
| K12 | A second owner (`+owner2`) on a computer set to another time zone (e.g. Australia) → **Vote remotely** → code → confirm | Meeting time also shown in their time zone; receipt number shown and emailed with the time in their zone; votes visible; can change until the cut-off |
| K13 | Staff → Meeting & minutes → **Open the meeting** (chair, secretary) | Remote voters marked "Voted remotely", owners with a proxy "Represented"; mark others Present in Owners |
| K14 | **Record the vote** on the absolute-majority resolution with some against so that "for" is between ⅓ and ½ of all votes | "Second vote possible" (art. 664-36) → **Second vote** → adopted at simple majority |
| K15 | **Amend** a resolution, then record its vote | Remote votes and proxy instructions on it no longer count (remote voter counted absent on it) |
| K16 | **Close the meeting** (French, notify on) | Minutes PDF in the property documents (residents see it); absent and opposing owners emailed with the 2-month challenge text (art. 664-114); those without email listed to post |
| K17 | Minutes PDF | Attendance (present / represented / remote / absent / suspended), each resolution with votes, names of those against and abstaining, result, second vote noted, signature lines |

## L. Sprint 9 — council space, mandate and insurance, legal alerts

| # | Do | Expected |
|---|---|---|
| L1 | Property → **Council & mandate** | Legal alerts for the property: "No syndic mandate recorded", "No building or multi-risk insurance recorded", "No council member recorded" |
| L2 | **Record a mandate** with an end date more than 3 years after the start | Red message under End (3 years at most, art. 664-46); Save refused with the latest allowed date |
| L3 | Record the mandate ending about 45 days from today | Listed "In force"; alert "mandate ends on … (in 45 days)"; if a meeting is planned before that date the alert says to put the appointment of the syndic on its agenda |
| L4 | Record a second mandate overlapping the first | Refused: overlaps another mandate. A mandate starting the day after the first ends is accepted and the expiry alert disappears |
| L5 | **Record a policy**: multi-risk, ending in less than 30 days | Alert "Urgent: insurance ends on … and no renewal is recorded". Record the renewal (starting the next day) → alert gone |
| L6 | Staff receive the expiry emails (Emails sent, kind "legal_alert") | One email per alert at 90 days (or the property's setting), 30 days, 7 days and on expiry — never twice for the same step |
| L7 | **Alert settings** (manager admin): change the warning period to 120 days | Saved; alerts appear earlier |
| L8 | **Add a member**: try a tenant | Refused: only an owner can sit on the council |
| L9 | Add an owner as **Chair**, another as Member (with term end) | Both listed with "Registered"/"Not registered"; each owner emailed about the council space; a second chair is refused |
| L10 | Chair (`+owner`) → portal | New **Council** tab; other owners do not have it |
| L11 | Council → Overview / Accounts | Called and collected this year, collection rate, overdue, points to watch, mandate and insurance in force, members; budget voted vs called; accounts in arrears **by unit, no names**, with formal demand / payment plan badges; latest calls |
| L12 | Staff → Documents → upload a document "Council only" | Council → Documents lists it (badge "Council only") and it downloads; it does **not** appear in ordinary residents' Documents |
| L13 | Staff → **New topic** → "Opinion requested", due date, attach that document | Council members emailed; topic #1 listed |
| L14 | Chair → Discussions → topic → **Favourable** + comment; member → Unfavourable then changes to Abstains | Each member has one opinion (latest kept); staff emailed each time; staff drawer shows the summary "1 favourable · 0 unfavourable · 1 abstain · 0 waiting" |
| L15 | Member → **Start a discussion**; staff reply in the drawer | Staff emailed about the new topic; council emailed about the reply |
| L16 | Staff → **Close the topic** with an outcome | Topic closed; outcome shown to the council; no more replies or opinions |
| L17 | End the resident of a council member's unit (unit sold) | Alert "… sits on the council but is no longer an owner"; their Council tab disappears. **End the seat** → alert gone |
| L18 | Menu → **Legal alerts**; dashboard | All properties' alerts, most urgent first, each linking to the right tab; dashboard banner with the counts |

---

**Report:** for each ❌ note the step number, what you saw, and a screenshot. Send them to me in one message and I fix them in order of importance.
