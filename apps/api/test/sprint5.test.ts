import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import { withScope } from '../src/db/pool.js';
import { parseBankAmount, parseBankDate, parseCsv, parseStatement } from '../src/finance/bank.js';
import { Client, getApp, newTenant } from './helpers.js';

type T = Awaited<ReturnType<typeof newTenant>>;
let x: T;
let prop = '';
let budget = '';
let gen = '';
let lift = '';
const U = {} as { B1: string; B2: string; P1: string };
const base = () => `/api/t/properties/${prop}`;
const today = new Date().toISOString().slice(0, 10);

async function balance(unitId: string) {
  return ((await x.admin.get(`${base()}/accounts`)).body as any[]).find((r) => r.unit_id === unitId).balance_cents as number;
}
async function mails(kind: string) {
  return withScope({ tenantId: x.tenantId }, (trx) => trx.selectFrom('email_outbox').select(['to_email', 'subject', 'text_body']).where('kind', '=', kind).orderBy('created_at').execute());
}
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

beforeAll(async () => {
  x = await newTenant('Sprint5 Manager');
  prop = (await x.admin.post('/api/t/properties', { name: 'Sea View', code: 'SEAV', generalKeyTotal: 1000 })).body.id;
  gen = (await x.admin.get(`${base()}/keys`)).body[0].id;
  U.B1 = (await x.admin.post(`${base()}/units`, { ref: 'B1', unitType: 'apartment', shares: { [gen]: 600 } })).body.id;
  U.B2 = (await x.admin.post(`${base()}/units`, { ref: 'B2', unitType: 'apartment', shares: { [gen]: 400 } })).body.id;
  U.P1 = (await x.admin.post(`${base()}/units`, { ref: 'P1', unitType: 'parking', attachedToUnitId: U.B1 })).body.id;
  lift = (await x.admin.post(`${base()}/keys`, { code: 'LIFT', name: 'Lift', declaredTotal: 50 })).body.id;
});

describe('several apportionment keys: shares of a key in one go (BUD-08 prerequisite)', () => {
  it('sets all the shares of the lift key and its total', async () => {
    const r = await x.admin.call('PUT', `${base()}/keys/${lift}/shares`, { shares: { [U.B1]: 20, [U.B2]: 80, [U.P1]: 0 }, declaredTotal: 100 });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ units: 2, total: 100 });
    const k = (await x.admin.get(`${base()}/keys`)).body.find((k: any) => k.code === 'LIFT');
    expect(k).toMatchObject({ declaredTotal: 100, allocated: 100, balanced: true, unitsCount: 2 });
    expect((await x.admin.get(`${base()}/keys/${lift}/shares`)).body).toEqual({ [U.B1]: 20, [U.B2]: 80 });
  });

  it('refuses units of another property', async () => {
    const other = (await x.admin.post('/api/t/properties', { name: 'Other', code: 'OTH', generalKeyTotal: 10 })).body.id;
    const ou = (await x.admin.post(`/api/t/properties/${other}/units`, { ref: 'Z1', unitType: 'apartment' })).body.id;
    expect((await x.admin.call('PUT', `${base()}/keys/${lift}/shares`, { shares: { [ou]: 5 } })).body.error).toBe('invalid_unit');
  });

  it('calls use each key: B1 pays 20% of the lift, B2 80%', async () => {
    budget = (await x.admin.post(`${base()}/budgets`, { label: '2026', yearStart: '2026-01-01', schedule: 'quarterly' })).body.id;
    expect((await x.admin.put(`${base()}/budgets/${budget}`, {
      label: '2026', schedule: 'quarterly', reserveCents: 6_000_00,
      lines: [{ heading: 'General charges', keyId: gen, amountCents: 100_000_00 }, { heading: 'Lift maintenance', keyId: lift, amountCents: 20_000_00 }],
    })).status).toBe(200);
    expect((await x.admin.post(`${base()}/budgets/${budget}/approve`, { approvedAt: '2025-12-15' })).status).toBe(200);
    for (let q = 0; q < 4; q++) {
      const c = await x.admin.post(`${base()}/budgets/${budget}/calls`, { periodIndex: q });
      expect((await x.admin.post(`${base()}/calls/${c.body.id}/issue`)).status).toBe(200);
    }
    // per quarter: B1 = 15,000 general + 1,000 lift + 900 reserve; B2 = 10,000 + 4,000 + 600
    expect(await balance(U.B1)).toBe(4 * 16_900_00);
    expect(await balance(U.B2)).toBe(4 * 14_600_00);
  });
});

describe('bank statement import and automatic matching (PAY-01)', () => {
  it('reads the formats banks print', () => {
    expect(parseBankDate('05/03/2026')).toBe('2026-03-05');
    expect(parseBankDate('5-3-26')).toBe('2026-03-05');
    expect(parseBankDate('05-Mar-2026')).toBe('2026-03-05');
    expect(parseBankDate('5 mars 2026')).toBe('2026-03-05');
    expect(parseBankDate('2026-03-05')).toBe('2026-03-05');
    expect(parseBankDate('31/02/2026')).toBeNull();
    expect(parseBankDate('46086')).toBe('2026-03-05');
    expect(parseBankAmount('1,234.50')).toBe(123_450);
    expect(parseBankAmount('Rs 16 900.00')).toBe(1_690_000);
    expect(parseBankAmount('(500.00)')).toBe(-50_000);
    expect(parseBankAmount('500.00 DR')).toBe(-50_000);
    expect(parseBankAmount('500 CR')).toBe(50_000);
    expect(parseBankAmount('abc')).toBeNull();
    expect(parseCsv('a;b\n"x; y";2\n')).toEqual([['a', 'b'], ['x; y', '2']]);
    const single = parseStatement([['Txn Date', 'Narrative', 'Amount'], ['01/02/2026', 'IN', '100.00'], ['02/02/2026', 'OUT', '-40.00']]);
    expect(single.lines).toHaveLength(1);
    expect(single.skipped).toBe(1);
  });

  let statementId = '';
  const csv = [
    'Account statement 000111222',
    'Date,Description,Debit,Credit,Balance',
    'Opening balance,,,,"10,000.00"',
    '05/01/2026,IB TRANSFER FROM J SMITH REF SEAV-B1-01,,"16,900.00","26,900.00"',
    '06/01/2026,BANK CHARGES,50.00,,"26,850.00"',
    '07/01/2026,JUICE PAYMENT FOR UNIT B2,,"14,600.00","41,450.00"',
    '08/01/2026,CASH DEPOSIT,,"1,000.00","42,450.00"',
    '04/04/2026,IB TRF MRS DUPONT,,"14,600.00","57,050.00"',
  ].join('\n');

  it('imports the credits and matches them: by reference, by unit and amount, by declaration', async () => {
    // B2's resident declared a payment in April ("I have paid")
    await withScope({ tenantId: x.tenantId }, (trx) => trx.insertInto('payment_declarations').values({
      tenant_id: x.tenantId, property_id: prop, unit_id: U.B2, amount_cents: 14_600_00, paid_on: '2026-04-03', method: 'bank_transfer',
    }).execute());
    const r = await x.admin.post(`${base()}/bank-statements`, { fileName: 'january.csv', fileBase64: b64(csv) });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ credits: 4, alreadyImported: 0, matched: 3 });
    statementId = r.body.statementId;
    const lines = (await x.admin.get(`${base()}/bank-statements/${statementId}`)).body.lines;
    expect(lines.map((l: any) => [l.unit_ref, l.match_reason, l.status])).toEqual([
      ['B1', 'reference', 'matched'],
      ['B2', 'unit_amount', 'matched'],
      [null, null, 'unmatched'],
      ['B2', 'declaration', 'matched'],
    ]);
  });

  it('the same statement imported again adds nothing', async () => {
    const r = await x.admin.post(`${base()}/bank-statements`, { fileName: 'january-again.csv', fileBase64: b64(csv) });
    expect(r.body).toMatchObject({ credits: 0, alreadyImported: 4 });
  });

  it('records the matched lines as receipts; the declaration is confirmed; an unknown credit is set aside', async () => {
    const before = await balance(U.B2);
    const lines = (await x.admin.get(`${base()}/bank-statements/${statementId}`)).body.lines;
    const unknown = lines.find((l: any) => l.status === 'unmatched');
    expect((await x.admin.patch(`${base()}/bank-lines/${unknown.id}`, { ignored: true })).body.status).toBe('ignored');
    const r = await x.admin.post(`${base()}/bank-statements/${statementId}/record`, { lineIds: lines.map((l: any) => l.id) });
    expect(r.body).toMatchObject({ recorded: 3 });
    expect(await balance(U.B2)).toBe(before - 2 * 14_600_00);
    expect(await balance(U.B1)).toBe(3 * 16_900_00);
    const decl = await withScope({ tenantId: x.tenantId }, (trx) => trx.selectFrom('payment_declarations').select('status').where('unit_id', '=', U.B2).executeTakeFirstOrThrow());
    expect(decl.status).toBe('confirmed');
    const after = (await x.admin.get(`${base()}/bank-statements/${statementId}`)).body.lines;
    expect(after.filter((l: any) => l.status === 'recorded')).toHaveLength(3);
    expect(after.every((l: any) => l.status !== 'recorded' || l.receipt_number > 0)).toBe(true);
    // a recorded line cannot be changed
    expect((await x.admin.patch(`${base()}/bank-lines/${after[0].id}`, { unitId: U.B2 })).body.error).toBe('bank_line_recorded');
    const list = (await x.admin.get(`${base()}/bank-statements`)).body;
    expect(list.find((s: any) => s.id === statementId)).toMatchObject({ recorded: 3, auto_matched: 3 });
  });

  it('a credit can be assigned by hand; a likely duplicate of a receipt is flagged', async () => {
    const file = ['Date;Libellé;Montant', '10/01/2026;VIREMENT DIVERS;500,00'.replace('500,00', '500.00'), '05/01/2026;SEAV-B1-01 again;16900.00'].join('\n');
    const r = await x.admin.post(`${base()}/bank-statements`, { fileName: 'misc.csv', fileBase64: b64(file) });
    expect(r.body.credits).toBe(2);
    const lines = (await x.admin.get(`${base()}/bank-statements/${r.body.statementId}`)).body.lines;
    expect(lines[1].duplicate_receipt).toBeGreaterThan(0);
    const m = await x.admin.patch(`${base()}/bank-lines/${lines[0].id}`, { unitId: U.B1 });
    expect(m.body.status).toBe('matched');
    expect((await x.admin.patch(`${base()}/bank-lines/${lines[0].id}`, { unitId: U.P1 })).body.error).toBe('invalid_account');
  });

  it('refuses a file without a recognisable header', async () => {
    expect((await x.admin.post(`${base()}/bank-statements`, { fileName: 'x.csv', fileBase64: b64('hello\nworld') })).body.error).toBe('bank_file_no_header');
  });
});

describe('year-end adjustment (BUD-08)', () => {
  let lineIds: { general: string; lift: string };
  it('every budget heading must be given an actual amount', async () => {
    const b = (await x.admin.get(`${base()}/budgets/${budget}`)).body;
    lineIds = { general: b.lines.find((l: any) => l.keyId === gen).id, lift: b.lines.find((l: any) => l.keyId === lift).id };
    const r = await x.admin.post(`${base()}/budgets/${budget}/year-end/preview`, { lines: [{ budgetLineId: lineIds.general, heading: 'General charges', keyId: gen, actualCents: 1 }] });
    expect(r.body.error).toBe('year_end_missing_lines');
  });

  const actuals = () => [
    { budgetLineId: lineIds.general, heading: 'General charges', keyId: gen, actualCents: 110_000_00 },
    { budgetLineId: lineIds.lift, heading: 'Lift maintenance', keyId: lift, actualCents: 5_000_00 },
  ];

  it('previews: actual share minus what each account was called for', async () => {
    const r = await x.admin.post(`${base()}/budgets/${budget}/year-end/preview`, { lines: actuals() });
    expect(r.status).toBe(200);
    // B1: 66,000 + 1,000 − (60,000 + 4,000) = +3,000 · B2: 44,000 + 4,000 − (40,000 + 16,000) = −8,000
    expect(r.body.accounts).toEqual([
      { unitId: U.B1, ref: 'B1', amountCents: 3_000_00 },
      { unitId: U.B2, ref: 'B2', amountCents: -8_000_00 },
    ]);
    expect(r.body.totals).toMatchObject({ calledCents: 120_000_00, actualCents: 115_000_00, differenceCents: -5_000_00, toCollectCents: 3_000_00, toRefundCents: 8_000_00 });
    expect(r.body).toMatchObject({ calledPeriods: 4, periods: 4 });
  });

  it('posts: accounts adjusted, budget closed, residents told; a refund counts as credit', async () => {
    await x.admin.call('PUT', `${base()}/units/${U.B2}/resident`, { fullName: 'Bob B2', email: 'bob.b2@test.local', language: 'fr' });
    const b1 = await balance(U.B1);
    const b2 = await balance(U.B2);
    const r = await x.admin.post(`${base()}/budgets/${budget}/year-end`, { lines: actuals(), entryDate: today });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ accounts: 2, emailed: 1 });
    expect(await balance(U.B1)).toBe(b1 + 3_000_00);
    expect(await balance(U.B2)).toBe(b2 - 8_000_00);
    expect((await x.admin.get(`${base()}/budgets/${budget}`)).body.budget?.status ?? (await x.admin.get(`${base()}/budgets`)).body.find((b: any) => b.id === budget).status).toBe('closed');
    expect((await mails('year_end'))[0]!.subject).toContain('régularisation');
    // the refund settles B2's oldest open call: overdue drops by 8,000
    const arrears = (await x.admin.get(`${base()}/arrears`)).body.find((a: any) => a.unitId === U.B2);
    expect(arrears.overdue + arrears.notDue).toBe(b2 - 8_000_00);
    expect((await x.admin.post(`${base()}/budgets/${budget}/year-end`, { lines: actuals() })).body.error).toBe('budget_not_approved');
    const shown = (await x.admin.get(`${base()}/budgets/${budget}/year-end`)).body.adjustment;
    expect(shown.lines).toHaveLength(2);
    expect(shown.accounts).toHaveLength(2);
  });

  it('a posted adjustment is cancelled by reversal and can be posted again', async () => {
    const b1 = await balance(U.B1);
    expect((await x.admin.post(`${base()}/budgets/${budget}/year-end/cancel`, { reason: 'wrong lift invoice' })).body).toEqual({ reversed: 2 });
    expect(await balance(U.B1)).toBe(b1 - 3_000_00);
    expect((await x.admin.post(`${base()}/budgets/${budget}/year-end`, { lines: actuals(), entryDate: today, notify: false })).status).toBe(200);
    expect(await balance(U.B1)).toBe(b1);
  });
});

describe('transfer of ownership with balances (PRO-05)', () => {
  it('previews the balance at the sale date', async () => {
    const r = await x.admin.get(`${base()}/units/${U.B1}/transfer-preview?date=${today}`);
    expect(r.body.balanceCents).toBe(await balance(U.B1));
    expect((await x.admin.get(`${base()}/units/${U.P1}/transfer-preview`)).body.error).toBe('transfer_attached_unit');
  });

  it('balance kept by the seller: moved out of the unit account and followed up separately', async () => {
    await x.admin.call('PUT', `${base()}/units/${U.B1}/resident`, { fullName: 'Seller One', email: 'seller.one@test.local' });
    const owed = await balance(U.B1);
    expect(owed).toBeGreaterThan(0);
    const r = await x.admin.post(`${base()}/units/${U.B1}/transfer`, {
      transferDate: today, settlement: 'kept_by_seller', buyer: { fullName: 'Buyer One', email: 'buyer.one@test.local', language: 'en' },
    });
    expect(r.status).toBe(200);
    expect(r.body.balanceCents).toBe(owed);
    expect(await balance(U.B1)).toBe(0);
    const arrears = (await x.admin.get(`${base()}/arrears`)).body.find((a: any) => a.unitId === U.B1);
    expect(arrears?.overdue ?? 0).toBe(0);
    const residents = (await x.admin.get(`${base()}/residents`)).body.find((u: any) => u.unitId === U.B1);
    expect(residents.resident.fullName).toBe('Buyer One');
    const t = (await x.admin.get(`${base()}/transfers`)).body[0];
    expect(t).toMatchObject({ ref: 'B1', seller_name: 'Seller One', buyer_name: 'Buyer One', settlement: 'kept_by_seller', seller_status: 'open' });
    expect((await x.admin.patch(`${base()}/transfers/${t.id}`, { sellerStatus: 'settled', sellerNote: 'paid via notary' })).status).toBe(200);
    // the next sale cannot be dated before (or on the day of) this one
    expect((await x.admin.post(`${base()}/units/${U.B1}/transfer`, { transferDate: today, settlement: 'to_buyer', buyer: { fullName: 'Someone Else' } })).body.error).toBe('transfer_not_chronological');
  });

  it('balance paid at the sale: a receipt is recorded; the buyer only sees the account from the sale', async () => {
    const owed = await balance(U.B2);
    expect(owed).toBeGreaterThan(0);
    const r = await x.admin.post(`${base()}/units/${U.B2}/transfer`, {
      transferDate: today, settlement: 'paid_at_sale', payment: { method: 'cheque', reference: 'Notary cheque 123' },
      buyer: { fullName: 'Buyer Two', email: 'buyer.two@test.local', language: 'en' },
    });
    expect(r.status).toBe(200);
    expect(r.body.paymentId).toBeTruthy();
    expect(await balance(U.B2)).toBe(0);

    // the buyer registers and looks at the account
    await x.admin.post(`${base()}/residents/invite`, { residentIds: [r.body.buyerResidentId] });
    const invite = (await mails('resident_invitation')).find((m) => m.to_email === 'buyer.two@test.local')!;
    const token = /token=([A-Za-z0-9_-]+)/.exec(invite.text_body)![1]!;
    const buyer = new Client(await getApp());
    expect((await buyer.post(`/api/public/invitations/${token}/accept`, { fullName: 'Buyer Two', password: 'Buyer-Pass-123', acceptTerms: true })).status).toBe(200);
    const acc = (await buyer.get('/api/r/account')).body[0];
    expect(acc.balanceCents).toBe(0);
    expect(acc.entries).toHaveLength(1);
    expect(acc.entries[0]).toMatchObject({ description: 'Solde reporté / Balance brought forward', amount_cents: 0 });
    expect(acc.notices).toHaveLength(0);
    const pays = (await buyer.get('/api/r/payments')).body;
    expect(pays.receipts).toHaveLength(0);
    expect(pays.declarations).toHaveLength(0);
  });
});

describe('deleting a property manager still works with bank, year-end and sale records', () => {
  it('the operator purge removes everything of the manager', async () => {
    const operatorId = (await withScope({ operator: true }, (trx) => trx.selectFrom('users').select('id').where('is_operator', '=', true).executeTakeFirstOrThrow())).id;
    await withScope({ operator: true, userId: operatorId }, (trx) => sql`select operator_purge_tenant(${x.tenantId}::uuid, true)`.execute(trx));
    const left = await withScope({ operator: true, userId: operatorId }, async (trx) => ({
      lines: (await trx.selectFrom('bank_lines').select('id').where('tenant_id', '=', x.tenantId).execute()).length,
      adjustments: (await trx.selectFrom('year_end_adjustments').select('id').where('tenant_id', '=', x.tenantId).execute()).length,
      transfers: (await trx.selectFrom('ownership_transfers').select('id').where('tenant_id', '=', x.tenantId).execute()).length,
      ledger: (await trx.selectFrom('ledger_entries').select('id').where('tenant_id', '=', x.tenantId).execute()).length,
    }));
    expect(left).toEqual({ lines: 0, adjustments: 0, transfers: 0, ledger: 0 });
  });
});
