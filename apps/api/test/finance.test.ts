import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import { withScope } from '../src/db/pool.js';
import { Client, getApp, newTenant } from './helpers.js';

type T = Awaited<ReturnType<typeof newTenant>>;
let x: T;
let y: T;
let prop = '';
let budget = '';
const K = {} as { GEN: string; LIFT: string };
const U = {} as { A1: string; A2: string; P1: string };
let resident: Client;

const base = () => `/api/t/properties/${prop}`;

async function setShares(unit: keyof typeof U, shares: Partial<Record<keyof typeof K, number>>) {
  const body = Object.fromEntries(Object.entries(shares).map(([k, v]) => [K[k as keyof typeof K], v]));
  const r = await x.admin.patch(`${base()}/units/${U[unit]}`, { shares: body });
  expect(r.status).toBe(200);
}
async function balance(unit: keyof typeof U) {
  const rows = (await x.admin.get(`${base()}/accounts`)).body as any[];
  return rows.find((r) => r.unit_id === U[unit])?.balance_cents;
}

beforeAll(async () => {
  x = await newTenant('Finance Manager X');
  y = await newTenant('Finance Manager Y');
  prop = (await x.admin.post('/api/t/properties', { name: 'Palm Plaza', code: 'PALM', generalKeyTotal: 1000, bankName: 'MCB', bankAccountNumber: '000444555', juiceNumber: '5 123 4567' })).body.id;
  K.GEN = (await x.admin.get(`${base()}/keys`)).body[0].id;
  K.LIFT = (await x.admin.post(`${base()}/keys`, { code: 'LIFT', name: 'Lift', declaredTotal: 10 })).body.id;
  U.A1 = (await x.admin.post(`${base()}/units`, { ref: 'A-1', unitType: 'apartment', shares: { [K.GEN]: 500 } })).body.id;
  U.A2 = (await x.admin.post(`${base()}/units`, { ref: 'A-2', unitType: 'apartment', shares: { [K.GEN]: 400, [K.LIFT]: 10 } })).body.id;
  U.P1 = (await x.admin.post(`${base()}/units`, { ref: 'P-1', unitType: 'parking', attachedToUnitId: U.A1, shares: { [K.GEN]: 100 } })).body.id;
  // resident of A-1, registered
  await x.admin.call('PUT', `${base()}/units/${U.A1}/resident`, { fullName: 'Owner One', email: 'owner.one@test.local', language: 'fr' });
  const rid = (await x.admin.get(`${base()}/residents`)).body.find((r: any) => r.unitId === U.A1).resident.id;
  await x.admin.post(`${base()}/residents/invite`, { residentIds: [rid] });
  const mail = await withScope({ tenantId: x.tenantId }, (trx) => trx.selectFrom('email_outbox').select('text_body').where('to_email', '=', 'owner.one@test.local').executeTakeFirstOrThrow());
  const token = /token=([A-Za-z0-9_-]+)/.exec(mail.text_body)![1]!;
  resident = new Client(await getApp());
  expect((await resident.post(`/api/public/invitations/${token}/accept`, { fullName: 'Owner One', password: 'Owner-Pass-123', language: 'fr', acceptTerms: true })).status).toBe(200);
});

describe('budget (BUD-01, BUD-04)', () => {
  it('requires a fonds de prévoyance of at least 5% before approval', async () => {
    budget = (await x.admin.post(`${base()}/budgets`, { label: '2027', yearStart: '2027-01-01', schedule: 'quarterly' })).body.id;
    const lines = [{ heading: 'Cleaning', keyId: K.GEN, amountCents: 300_000_00 }, { heading: 'Lift maintenance', keyId: K.LIFT, amountCents: 40_000_00 }];
    expect((await x.admin.put(`${base()}/budgets/${budget}`, { label: '2027', schedule: 'quarterly', reserveCents: 10_000_00, lines })).status).toBe(200);
    const low = await x.admin.post(`${base()}/budgets/${budget}/approve`, { approvedAt: '2026-12-10' });
    expect(low.status).toBe(400);
    expect(low.body).toMatchObject({ error: 'reserve_below_minimum', minReserveCents: 17_000_00 });
    await x.admin.put(`${base()}/budgets/${budget}`, { label: '2027', schedule: 'quarterly', reserveCents: 17_000_00, lines });
    expect((await x.admin.post(`${base()}/budgets/${budget}/approve`, { approvedAt: '2026-12-10', approvalNote: 'AGM 10/12/2026, resolution 4' })).status).toBe(200);
    // an approved budget can no longer be edited
    expect((await x.admin.put(`${base()}/budgets/${budget}`, { label: 'Changed', schedule: 'monthly', reserveCents: 0, lines: [] })).status).toBe(409);
    const d = (await x.admin.get(`${base()}/budgets/${budget}`)).body;
    expect(d.periods.map((p: any) => p.due)).toEqual(['2027-01-01', '2027-04-01', '2027-07-01', '2027-10-01']);
  });
});

describe('calls for funds (BUD-03, BUD-06)', () => {
  let q1 = '';
  it('prepares the quarter: shares to the cent, parking billed to its apartment', async () => {
    const r = await x.admin.post(`${base()}/budgets/${budget}/calls`, { periodIndex: 0 });
    expect(r.status).toBe(200);
    q1 = r.body.id;
    expect(r.body.total).toBe(89_250_00); // (340,000 + 17,000) / 4
    const d = (await x.admin.get(`${base()}/calls/${q1}`)).body;
    expect(d.call.status).toBe('draft');
    expect(d.notices.map((n: any) => [n.ref, n.amount_cents, n.payment_reference])).toEqual([
      ['A-1', 47_550_00, 'PALM-A1-01'], // 37,500 + parking 7,500 + reserve 2,550
      ['A-2', 41_700_00, 'PALM-A2-01'], // 30,000 + lift 10,000 + reserve 1,700
    ]);
    expect(d.notices.reduce((s: number, n: any) => s + n.amount_cents, 0)).toBe(d.call.totalCents);
    expect((await x.admin.post(`${base()}/budgets/${budget}/calls`, { periodIndex: 0 })).body.error).toBe('call_exists_for_period');
  });

  it('a draft writes nothing to owner accounts', async () => {
    expect(await balance('A1')).toBe(0);
  });

  it('refuses a call when a key used does not balance', async () => {
    await setShares('A2', { LIFT: 9 });
    const r = await x.admin.post(`${base()}/budgets/${budget}/calls`, { periodIndex: 1 });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: 'keys_not_balanced', keys: ['LIFT'] });
    await setShares('A2', { LIFT: 10 });
  });

  it('refuses to issue a draft that no longer matches the tantièmes', async () => {
    await setShares('A1', { GEN: 499 });
    await setShares('A2', { GEN: 401 });
    expect((await x.admin.post(`${base()}/calls/${q1}/issue`)).body.error).toBe('call_outdated');
    await setShares('A1', { GEN: 500 });
    await setShares('A2', { GEN: 400 });
  });

  it('issues the call: owner accounts debited, resident emailed in their language', async () => {
    const r = await x.admin.post(`${base()}/calls/${q1}/issue`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ notices: 2, emailed: 1, total: 89_250_00 });
    expect(await balance('A1')).toBe(47_550_00);
    expect(await balance('A2')).toBe(41_700_00);
    const mail = await withScope({ tenantId: x.tenantId }, (trx) => trx.selectFrom('email_outbox').select(['subject', 'text_body'])
      .where('kind', '=', 'call_notice').executeTakeFirstOrThrow());
    expect(mail.subject).toContain('appel de fonds');
    expect(mail.text_body).toContain('PALM-A1-01');
    expect(mail.text_body).toContain('Rs 47,550.00');
    expect(mail.text_body).toContain('000444555');
    expect((await x.admin.post(`${base()}/calls/${q1}/issue`)).body.error).toBe('call_not_draft');
  });

  it('the four quarters add up exactly to the voted budget', async () => {
    let sum = 89_250_00;
    for (const p of [1, 2, 3]) {
      const c = await x.admin.post(`${base()}/budgets/${budget}/calls`, { periodIndex: p });
      expect(c.status).toBe(200);
      sum += c.body.total;
      expect((await x.admin.post(`${base()}/calls/${c.body.id}/issue`)).status).toBe(200);
    }
    expect(sum).toBe(357_000_00);
    expect((await balance('A1')) + (await balance('A2'))).toBe(357_000_00);
  });
});

describe('ledger integrity (ACC-04, ACC-09)', () => {
  it('validated entries cannot be edited or deleted, even directly in the database', async () => {
    await expect(withScope({ tenantId: x.tenantId }, (trx) => sql`update ledger_entries set amount_cents = 1`.execute(trx))).rejects.toThrow();
    await expect(withScope({ tenantId: x.tenantId }, (trx) => sql`delete from ledger_entries`.execute(trx))).rejects.toThrow();
    await expect(withScope({ tenantId: x.tenantId }, (trx) => sql`update call_notices set amount_cents = 1`.execute(trx))).rejects.toThrow();
  });

  it('cancelling a call reverses its entries; the period can then be called again', async () => {
    const calls = (await x.admin.get(`${base()}/calls`)).body;
    const q4 = calls.find((c: any) => c.title.startsWith('Q4'));
    const before = await balance('A1');
    expect((await x.admin.post(`${base()}/calls/${q4.id}/cancel`, { reason: 'x' })).status).toBe(400); // reason too short
    const r = await x.admin.post(`${base()}/calls/${q4.id}/cancel`, { reason: 'Wrong budget figures, AGM to re-vote' });
    expect(r.body.reversed).toBe(4); // 2 accounts × (charges + reserve)
    expect(await balance('A1')).toBe(before - 47_550_00); // A-1's whole Q4 notice is reversed
    expect((await x.admin.post(`${base()}/calls/${q4.id}/cancel`, { reason: 'again again' })).status).toBe(409);
    const stmt = (await x.admin.get(`${base()}/accounts/${U.A1}`)).body.entries;
    expect(stmt.filter((e: any) => e.kind === 'reversal')).toHaveLength(2);
    expect(stmt[stmt.length - 1].balance_cents).toBe(await balance('A1'));
    expect((await x.admin.post(`${base()}/budgets/${budget}/calls`, { periodIndex: 3 })).status).toBe(200);
  });

  it('an opening balance can be recorded once per account', async () => {
    expect((await x.admin.post(`${base()}/accounts/${U.A2}/opening`, { amountCents: 5_000_00, date: '2026-12-31' })).status).toBe(200);
    expect((await x.admin.post(`${base()}/accounts/${U.A2}/opening`, { amountCents: 1_00 })).body.error).toBe('opening_exists');
    expect((await x.admin.post(`${base()}/accounts/${U.P1}/opening`, { amountCents: 1_00 })).status).toBe(404); // attached unit has no own account
  });
});

describe('notices and the resident', () => {
  it('staff download the notice PDF', async () => {
    const calls = (await x.admin.get(`${base()}/calls`)).body;
    const q1 = calls.find((c: any) => c.title.startsWith('Q1'));
    const d = (await x.admin.get(`${base()}/calls/${q1.id}`)).body;
    const res = await (await getApp()).inject({ method: 'GET', url: `${base()}/notices/${d.notices[0].id}/pdf`, headers: { cookie: x.admin.cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('the resident sees their balance and notices, and only their own', async () => {
    const acc = (await resident.get('/api/r/account')).body;
    expect(acc).toHaveLength(1);
    expect(acc[0]).toMatchObject({ ref: 'A-1', balanceCents: await balance('A1') });
    expect(acc[0].notices.map((n: any) => n.title.slice(0, 2))).toEqual(['Q3', 'Q2', 'Q1']); // Q4 cancelled, new Q4 still draft
    const own = await (await getApp()).inject({ method: 'GET', url: `/api/r/notices/${acc[0].notices[0].id}/pdf`, headers: { cookie: resident.cookie } });
    expect(own.statusCode).toBe(200);
    const calls = (await x.admin.get(`${base()}/calls`)).body;
    const q1 = (await x.admin.get(`${base()}/calls/${calls.find((c: any) => c.title.startsWith('Q1')).id}`)).body;
    const other = q1.notices.find((n: any) => n.ref === 'A-2');
    expect((await resident.get(`/api/r/notices/${other.id}/pdf`)).status).toBe(404);
    expect((await resident.get(`${base()}/accounts`)).status).toBe(403);
  });
});

describe('roles and isolation', () => {
  it('read-only staff cannot prepare or issue calls', async () => {
    const add = await x.admin.post('/api/t/staff', { email: 'viewer.fin@test.local', fullName: 'Viewer', role: 'read_only' });
    const viewer = new Client(await getApp());
    await viewer.firstSignIn('viewer.fin@test.local', add.body.temporaryPassword);
    expect((await viewer.get(`${base()}/calls`)).status).toBe(200);
    expect((await viewer.post(`${base()}/budgets/${budget}/calls`, { periodIndex: 2 })).status).toBe(403);
  });

  it('another manager sees nothing', async () => {
    expect((await y.admin.get(`${base()}/budgets`)).status).toBe(404);
    expect((await y.admin.get(`${base()}/accounts`)).status).toBe(404);
    const rows = await withScope({ tenantId: y.tenantId }, async (trx) => ({
      ledger: await trx.selectFrom('ledger_entries').select('id').execute(),
      calls: await trx.selectFrom('calls').select('id').execute(),
      notices: await trx.selectFrom('call_notices').select('id').execute(),
      budgets: await trx.selectFrom('budgets').select('id').execute(),
    }));
    expect(rows).toEqual({ ledger: [], calls: [], notices: [], budgets: [] });
  });
});
