import ExcelJS from 'exceljs';
import { beforeAll, describe, expect, it } from 'vitest';
import { withScope } from '../src/db/pool.js';
import { Client, getApp, newTenant } from './helpers.js';

type T = Awaited<ReturnType<typeof newTenant>>;
let x: T;
let y: T;
let prop = '';
let budget = '';
const U = {} as { A1: string; A2: string };
let alice: Client;
const PDF = Buffer.from('%PDF-1.4\n%%EOF').toString('base64');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64');
const base = () => `/api/t/properties/${prop}`;

async function age(unit: keyof typeof U) {
  return ((await x.admin.get(`${base()}/arrears`)).body as any[]).find((r) => r.unitId === U[unit]);
}
async function balance(unit: keyof typeof U) {
  return ((await x.admin.get(`${base()}/accounts`)).body as any[]).find((r) => r.unit_id === U[unit]).balance_cents as number;
}
async function issue(periodIndex: number) {
  const c = await x.admin.post(`${base()}/budgets/${budget}/calls`, { periodIndex });
  expect(c.status).toBe(200);
  expect((await x.admin.post(`${base()}/calls/${c.body.id}/issue`)).status).toBe(200);
  return c.body.id as string;
}
async function mails(kind: string) {
  return withScope({ tenantId: x.tenantId }, (trx) => trx.selectFrom('email_outbox').select(['to_email', 'subject', 'text_body']).where('kind', '=', kind).orderBy('created_at').execute());
}

beforeAll(async () => {
  x = await newTenant('Payments Manager X');
  y = await newTenant('Payments Manager Y');
  prop = (await x.admin.post('/api/t/properties', { name: 'Morning Sun', code: 'MSUN', generalKeyTotal: 1000, bankAccountNumber: '111222333' })).body.id;
  const gen = (await x.admin.get(`${base()}/keys`)).body[0].id;
  U.A1 = (await x.admin.post(`${base()}/units`, { ref: 'A1', unitType: 'apartment', shares: { [gen]: 600 } })).body.id;
  U.A2 = (await x.admin.post(`${base()}/units`, { ref: 'A2', unitType: 'apartment', shares: { [gen]: 400 } })).body.id;
  // a year that started in the past, so calls are already due
  budget = (await x.admin.post(`${base()}/budgets`, { label: '2026', yearStart: '2026-01-01', schedule: 'quarterly' })).body.id;
  await x.admin.put(`${base()}/budgets/${budget}`, { label: '2026', schedule: 'quarterly', reserveCents: 20_000_00, lines: [{ heading: 'Charges', keyId: gen, amountCents: 400_000_00 }] });
  await x.admin.post(`${base()}/budgets/${budget}/approve`, { approvedAt: '2025-12-15' });
  await issue(0); // Q1 due 01/01/2026: A1 63,000 · A2 42,000
  await issue(1); // Q2 due 01/04/2026
  // Alice, resident of A1
  await x.admin.call('PUT', `${base()}/units/${U.A1}/resident`, { fullName: 'Alice A1', email: 'alice.pay@test.local' });
  const rid = (await x.admin.get(`${base()}/residents`)).body.find((r: any) => r.unitId === U.A1).resident.id;
  await x.admin.post(`${base()}/residents/invite`, { residentIds: [rid] });
  const token = /token=([A-Za-z0-9_-]+)/.exec((await mails('resident_invitation'))[0]!.text_body)![1]!;
  alice = new Client(await getApp());
  await alice.post(`/api/public/invitations/${token}/accept`, { fullName: 'Alice A1', password: 'Alice-Pass-123', acceptTerms: true });
});

describe('"I have paid" and confirmation (PAY-02, PAY-06, PAY-07, PAY-08)', () => {
  let declId = '';
  it('the resident declares a payment with a proof, for their own unit only', async () => {
    const r = await alice.post('/api/r/payments', { unitId: U.A1, amountCents: 63_000_00, paidOn: '2026-01-05', method: 'bank_transfer', reference: 'MSUN-A1-01', proof: { fileName: 'transfer.pdf', fileBase64: PDF } });
    expect(r.status).toBe(200);
    declId = r.body.id;
    expect((await alice.post('/api/r/payments', { unitId: U.A2, amountCents: 100, paidOn: '2026-01-05', method: 'juice' })).status).toBe(404);
    expect((await alice.post('/api/r/payments', { unitId: U.A1, amountCents: 100, paidOn: '2099-01-01', method: 'juice' })).body.error).toBe('date_in_future');
    const pending = (await x.admin.get(`${base()}/declarations`)).body;
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ ref: 'A1', amount_cents: 63_000_00, declared_by_name: 'Alice A1' });
    const proof = await (await getApp()).inject({ method: 'GET', url: `${base()}/declarations/${declId}/proof`, headers: { cookie: x.admin.cookie } });
    expect(proof.headers['content-type']).toBe('application/pdf');
    expect(await balance('A1')).toBe(126_000_00); // nothing changes until confirmed
  });

  it('staff confirm: receipt, account credited, oldest call settled first, receipt emailed', async () => {
    const r = await x.admin.post(`${base()}/declarations/${declId}/confirm`);
    expect(r.body).toMatchObject({ receiptNumber: 1, emailed: true });
    expect(await balance('A1')).toBe(63_000_00);
    const a1 = await age('A1');
    expect(a1.overdue).toBe(63_000_00);
    expect(a1.oldestDue).toBe('2026-04-01'); // Q1 is settled, Q2 remains
    expect((await mails('receipt'))[0]).toMatchObject({ to_email: 'alice.pay@test.local' });
    expect((await x.admin.post(`${base()}/declarations/${declId}/confirm`)).body.error).toBe('declaration_not_pending');
  });

  it('staff can reject a declaration with a reason; the resident is told', async () => {
    const d = (await alice.post('/api/r/payments', { unitId: U.A1, amountCents: 5_00, paidOn: '2026-02-01', method: 'juice' })).body.id;
    expect((await x.admin.post(`${base()}/declarations/${d}/reject`, { reason: 'Not on the bank statement' })).status).toBe(200);
    const mine = (await alice.get('/api/r/payments')).body;
    expect(mine.declarations.find((x: any) => x.id === d)).toMatchObject({ status: 'rejected', reject_reason: 'Not on the bank statement' });
    expect((await mails('declaration_rejected'))).toHaveLength(1);
  });

  it('staff record a cash payment directly; receipt numbers follow on; partial payment ages correctly', async () => {
    const r = await x.admin.post(`${base()}/payments`, { unitId: U.A2, amountCents: 50_000_00, paidOn: '2026-04-10', method: 'cash' });
    expect(r.body.receiptNumber).toBe(2);
    const a2 = await age('A2');
    expect(a2.overdue).toBe(34_000_00); // Q1 42,000 settled, 8,000 of Q2
    expect(r.body.emailed).toBe(false); // no resident email for A2
  });

  it('an advance stays as credit and automatically settles the next call', async () => {
    await x.admin.post(`${base()}/payments`, { unitId: U.A1, amountCents: 100_000_00, paidOn: '2026-05-01', method: 'bank_transfer' });
    let a1 = await age('A1');
    expect(a1).toMatchObject({ overdue: 0, credit: 37_000_00 });
    await issue(2); // Q3 63,000 for A1
    a1 = await age('A1');
    expect(a1).toMatchObject({ overdue: 26_000_00, credit: 0 });
    expect(await balance('A1')).toBe(26_000_00);
  });

  it('reversing a receipt restores the debt; cancelling a paid call frees the money', async () => {
    const pays = (await x.admin.get(`${base()}/payments`)).body;
    const big = pays.find((p: any) => p.amount_cents === 100_000_00);
    expect((await x.admin.post(`${base()}/payments/${big.id}/reverse`, { reason: 'Bounced transfer' })).status).toBe(200);
    expect(await balance('A1')).toBe(126_000_00);
    expect((await x.admin.post(`${base()}/payments/${big.id}/reverse`, { reason: 'again again' })).body.error).toBe('payment_already_reversed');
    // cancel Q1 which A1 had paid: the 63,000 now settles Q2 instead
    const q1 = (await x.admin.get(`${base()}/calls`)).body.find((c: any) => c.title.startsWith('Q1'));
    await x.admin.post(`${base()}/calls/${q1.id}/cancel`, { reason: 'Wrong period called' });
    const a1 = await age('A1');
    expect(a1.oldestDue).toBe('2026-07-01');
    expect(a1.overdue).toBe(63_000_00);
  });

  it('receipt PDFs: staff and the resident (own receipts only)', async () => {
    const app = await getApp();
    const pays = (await x.admin.get(`${base()}/payments`)).body;
    const own = pays.find((p: any) => p.receipt_number === 1);
    const other = pays.find((p: any) => p.receipt_number === 2);
    const staff = await app.inject({ method: 'GET', url: `${base()}/payments/${own.id}/receipt`, headers: { cookie: x.admin.cookie } });
    expect(staff.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    const res = await app.inject({ method: 'GET', url: `/api/r/receipts/${own.id}/pdf`, headers: { cookie: alice.cookie } });
    expect(res.statusCode).toBe(200);
    expect((await alice.get(`/api/r/receipts/${other.id}/pdf`)).status).toBe(404);
  });
});

describe('arrears and reminders (ARR-01, ARR-09)', () => {
  it('reminds overdue owners with an email, not more than once a week', async () => {
    const r = await x.admin.post(`${base()}/reminders`, { allOverdue: true });
    expect(r.body.sent).toBe(1);
    expect(r.body.skipped).toEqual([{ unitId: U.A2, reason: 'no_email' }]);
    const m = (await mails('reminder'))[0]!;
    expect(m.text_body).toContain('Rs 63,000.00');
    const again = await x.admin.post(`${base()}/reminders`, { unitIds: [U.A1] });
    expect(again.body).toEqual({ sent: 0, skipped: [{ unitId: U.A1, reason: 'recently_reminded' }] });
  });
});

describe('incidents (MNT-01, MNT-02, MNT-04, APP-06)', () => {
  let inc = '';
  it('a resident reports with a photo; staff are emailed', async () => {
    const r = await alice.post('/api/r/incidents', { unitId: U.A1, title: 'Water leak in lift lobby', description: 'Water coming from the ceiling.', category: 'plumbing', urgency: 'high', photo: { fileName: 'leak.png', fileBase64: PNG } });
    expect(r.status).toBe(200);
    expect(r.body.number).toBe(1);
    inc = r.body.id;
    const staffMail = await mails('incident_new');
    expect(staffMail.map((m) => m.to_email)).toContain(x.email);
  });

  it('staff triage; the reporter is emailed and sees the update and the photo', async () => {
    const list = (await x.admin.get(`${base()}/incidents?open=1`)).body;
    expect(list[0]).toMatchObject({ number: 1, status: 'new', urgency: 'high', unit_ref: 'A1' });
    expect((await x.admin.patch(`${base()}/incidents/${inc}`, { status: 'acknowledged', assignedTo: 'Plumber Ltd', message: 'Plumber coming tomorrow 9am.' })).status).toBe(200);
    expect((await mails('incident_update'))[0]).toMatchObject({ to_email: 'alice.pay@test.local' });
    const mine = (await alice.get(`/api/r/incidents/${inc}`)).body;
    expect(mine.incident.status).toBe('acknowledged');
    expect(mine.updates.map((u: any) => u.status_change ?? u.message ?? 'photo')).toEqual(['photo', 'acknowledged']);
    const photo = mine.updates[0].attachment_id;
    expect((await (await getApp()).inject({ method: 'GET', url: `/api/r/incidents/${inc}/attachments/${photo}`, headers: { cookie: alice.cookie } })).headers['content-type']).toBe('image/png');
    expect((await alice.post(`/api/r/incidents/${inc}/comments`, { message: 'Thanks!' })).status).toBe(200);
  });

  it('a resident never sees incidents they did not report; another manager sees nothing', async () => {
    const staffInc = await x.admin.post(`${base()}/incidents`, { title: 'Broken gate', description: 'Gate motor broken', reporterName: 'Guard' });
    expect((await alice.get(`/api/r/incidents/${staffInc.body.id}`)).status).toBe(404);
    expect((await alice.get('/api/r/incidents')).body.map((i: any) => i.id)).toEqual([inc]);
    expect((await y.admin.get(`${base()}/incidents`)).status).toBe(404);
    const rows = await withScope({ tenantId: y.tenantId }, async (trx) => ({
      i: await trx.selectFrom('incidents').select('id').execute(), a: await trx.selectFrom('attachments').select('id').execute(),
      p: await trx.selectFrom('payments').select('id').execute(), d: await trx.selectFrom('payment_declarations').select('id').execute(),
    }));
    expect(rows).toEqual({ i: [], a: [], p: [], d: [] });
    expect((await alice.get(`${base()}/incidents`)).status).toBe(403);
  });
});

describe('dashboard and export (RPT-01, ACC-10, ADM-04)', () => {
  it('dashboard figures per property', async () => {
    const d = (await x.admin.get('/api/t/dashboard')).body;
    const p = d.properties.find((r: any) => r.id === prop);
    expect(p).toMatchObject({ accounts: 2, open_incidents: 2, new_incidents: 1, pending_payments: 0, residents: 1, registered: 1 });
    expect(p.balanceCents).toBe((await balance('A1')) + (await balance('A2')));
    expect(p.overdueCents).toBe((await age('A1')).overdue + (await age('A2')).overdue);
  });

  it('exports the whole property to Excel', async () => {
    const res = await (await getApp()).inject({ method: 'GET', url: `${base()}/export`, headers: { cookie: x.admin.cookie } });
    expect(res.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.rawPayload as never);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Property', 'Keys', 'Units', 'Residents', 'Owner ledger', 'Balances', 'Receipts', 'Calls', 'Incidents']);
    expect(wb.getWorksheet('Receipts')!.rowCount).toBe(4); // header + 3 receipts
    expect((await alice.get(`${base()}/export`)).status).toBe(403);
  });
});
