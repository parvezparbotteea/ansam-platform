# Pilot — Palm Plaza (Mo Syndic Services Co. Ltd)

Goal: Palm Plaza runs one full quarterly call for funds in the platform, **in parallel with the current tools**, then switches over.
The pilot runs in the **production** environment (real data), never on staging.

## 1. What Mo Syndic sends to Digital Breez

| # | Item | Format | Used for |
|---|---|---|---|
| D1 | Units list: unit reference, building, type, floor, area | Excel template (download from the platform: Property → Excel import) | Units |
| D2 | Tantièmes per unit for each apportionment key, and the **declared total** of each key (from the règlement / état descriptif de division) | Same file, Keys + Units sheets | Calls for funds |
| D3 | Parkings / store rooms attached to an apartment | Same file, "Attached to" column | Billed with the apartment |
| D4 | Owner (or tenant) of each unit: name, **email**, phone, language EN/FR | Same file, Resident / Email / Phone / Language columns | Invitations, notices, receipts |
| D5 | Balance of each owner on the start date (owed = positive, credit = negative) | Same file, "Opening balance" column | Opening balances |
| D6 | Budget voted by the last AGM: headings, amounts, key of each heading; fonds de prévoyance; schedule; AGM date | Copy of the minutes or a simple list | Budget |
| D7 | Property bank account (bank, account name, number) and Juice number | Text | Shown on every notice |
| D8 | Mo Syndic staff who will use the platform: name, email, role (admin, property officer, accountant, read-only) | List | Staff logins |
| D9 | Règlement, last minutes, insurance policy (PDF) | Files | Residents' documents |

Data protection: owners' personal data is processed by Digital Breez on behalf of Mo Syndic (data processing agreement to sign before the import).

## 2. Steps

| Step | Who | What | Check |
|---|---|---|---|
| 1 | Digital Breez | Create the Mo Syndic account in production, first admin login (2FA) | Admin can sign in |
| 2 | Mo Syndic admin | Add staff (D8) | Each staff member signs in with 2FA |
| 3 | Mo Syndic | Create property Palm Plaza (code `PALM`), fill bank details (D7) | Property file complete |
| 4 | Mo Syndic + DB | Excel import D1–D5 with the start date as opening date; read the anomaly report, correct, confirm | Every key **balanced**; opening balances total = previous tool |
| 5 | Mo Syndic | Upload documents D9 (visible to residents) | Residents can download |
| 6 | Mo Syndic | Enter the budget (D6), record the AGM approval | Fonds de prévoyance ≥ 5% |
| 7 | Mo Syndic | Invite residents (first 3–5 volunteers, then everyone) | Status "Registered" grows |
| 8 | Mo Syndic | Prepare the next quarter's call → check the PDF notices against the old tool → issue | Amounts identical to the old tool, to the cent |
| 9 | Residents + Mo Syndic | Residents pay and click "I have paid"; staff confirm after checking the bank statement | Receipts sent; balances match the bank |
| 10 | Mo Syndic | After the due date: arrears tab, reminders | Same arrears as the old tool |
| 11 | Both | End of quarter review → switch off the old tool for Palm Plaza | Sign-off |

## 3. Acceptance checks for the pilot

- Each owner's call amount equals the old tool's, to the cent (or the difference is explained).
- Sum of all notices = quarter of the voted budget + quarter of the fonds de prévoyance.
- After the quarter: each owner balance in the platform = the old tool's balance.
- At least 50% of residents registered; no resident sees another resident's data.
- Incidents reported by residents are acknowledged within 4 working hours.

## 4. Before step 1 (Digital Breez)

- Production environment on Railway with its own secrets and daily database backups.
- Email sending configured (Brevo API key + verified sender address).
- Final product name / domain if decided (otherwise the Railway address).
