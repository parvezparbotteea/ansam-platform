import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import { withScope } from '../src/db/pool.js';
import { addDays, addMonths } from '../src/finance/recovery.js';
import { Client, getApp, newTenant } from './helpers.js';

type T = Awaited<ReturnType<typeof newTenant>>;
let x: T;
let prop = '';
const U = {} as { B1: string; B2: string; B3: string };
const base = () => `/api/t/properties/${prop}`;
const today = new Date().toISOString().slice(0, 10);
const lastYear = new Date().getFullYear() - 1;
const Q = { B1: 15_900_00, B2: 10_600_00 };

async function balance(unitId: string) {
  return ((await x.admin.get(`${base()}/accounts`)).body as any[]).find((r) => r.unit_id === unitId).balance_cents as number;
}
async function arrearsRow(unitId: string) {
  return ((await x.admin.get(`${base()}/arrears`)).body as any[]).find((r) => r.unitId === unitId);
}
async function mails(kind: string) {
  return withScope({ tenantId: x.tenantId }, (trx) => trx.selectFrom('email_outbox').select(['to_email', 'subject', 'text_body']).where('kind', '=', kind).orderBy('created_at').execute());
}
const asTenant = <R>(fn: Parameters<typeof withScope<R>>[1]) => withScope({ tenantId: x.tenantId }, fn);

beforeAll(async () => {
  x = await newTenant('Sprint6 Manager');
  prop = (await x.admin.post('/api/t/properties', { name: 'Hill Side', code: 'HILL', generalKeyTotal: 1000 })).body.id;
  const gen = (await x.admin.get(`${base()}/keys`)).body[0].id;
  U.B1 = (await x.admin.post(`${base()}/units`, { ref: 'B1', unitType: 'apartment', shares: { [gen]: 600 } })).body.id;
  U.B2 = (await x.admin.post(`${base()}/units`, { ref: 'B2', unitType: 'apartment', shares: { [gen]: 400 } })).body.id;
  U.B3 = (await x.admin.post(`${base()}/units`, { ref: 'B3', unitType: 'parking' })).body.id;
  // last year's budget, all four quarters called and overdue: B1 owes 4 × 15,900, B2 4 × 10,600 (incl. reserve 900 / 600)
  const budget = (await x.admin.post(`${base()}/budgets`, { label: String(lastYear), yearStart: `${lastYear}-01-01`, schedule: 'quarterly' })).body.id;
  await x.admin.put(`${base()}/budgets/${budget}`, { label: String(lastYear), schedule: 'quarterly', reserveCents: 6_000_00, lines: [{ heading: 'General', keyId: gen, amountCents: 100_000_00 }] });
  await x.admin.post(`${base()}/budgets/${budget}/approve`, { approvedAt: `${lastYear - 1}-12-15` });
  for (let q = 0; q < 4; q++) {
    const c = await x.admin.post(`${base()}/budgets/${budget}/calls`, { periodIndex: q });
    expect((await x.admin.post(`${base()}/calls/${c.body.id}/issue`)).status).toBe(200);
  }
  expect(await balance(U.B1)).toBe(4 * Q.B1);
  expect(await balance(U.B2)).toBe(4 * Q.B2);
  await x.admin.put(`${base()}/units/${U.B1}/resident`, { fullName: 'Owner One', email: 'owner.one@test.local', relation: 'owner', language: 'fr', postalAddress: '12 Rue Royale, Port Louis' });
  await x.admin.put(`${base()}/units/${U.B2}/resident`, { fullName: 'Owner Two', relation: 'owner', language: 'en' });
});

describe('recovery settings', () => {
  it('stores the rules of the règlement', async () => {
    const r = await x.admin.put(`${base()}/recovery-settings`, {
      interestRateBp: 1000, interestFrom: 'formal_demand', interestGraceDays: 0, demandDeadlineDays: 15, demandFeeCents: 500_00, demandAfterDays: 60, arrearsWarningPct: 20,
    });
    expect(r.status).toBe(200);
    expect((await x.admin.get(`${base()}/recovery-settings`)).body).toMatchObject({ interestRateBp: 1000, demandFeeCents: 500_00, interestFrom: 'formal_demand' });
  });
});

describe('graduated recovery and formal demand (ARR-01/02)', () => {
  it('suggests a reminder first, then a formal demand once reminded', async () => {
    expect((await arrearsRow(U.B1)).recovery.next).toBe('reminder');
    // a reminder sent 10 days ago, the debt more than 60 days old
    await asTenant((trx) => trx.insertInto('reminders').values({ tenant_id: x.tenantId, property_id: prop, unit_id: U.B1, level: 2, overdue_cents: 4 * Q.B1, sent_to: 'owner.one@test.local', created_at: new Date(Date.now() - 10 * 86_400_000) }).execute());
    const row = await arrearsRow(U.B1);
    expect(row.recovery).toMatchObject({ next: 'formal_demand', reminderLevel: 2, demand: null });
  });

  it('issues the formal demand: items listed, costs charged, owner emailed, PDF', async () => {
    const pv = (await x.admin.get(`${base()}/units/${U.B1}/formal-demand/preview`)).body;
    expect(pv).toMatchObject({ totalCents: 4 * Q.B1, feeCents: 500_00, deadlineOn: addDays(today, 15), addressee: 'Owner One', address: '12 Rue Royale, Port Louis', language: 'fr' });
    expect(pv.items).toHaveLength(8); // 4 quarters × (operating + reserve)
    const r = await x.admin.post(`${base()}/units/${U.B1}/formal-demands`, { addressee: pv.addressee, address: pv.address, language: 'fr' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ number: 1, emailed: true });
    expect(await balance(U.B1)).toBe(4 * Q.B1 + 500_00);
    const mail = (await mails('formal_demand'))[0]!;
    expect(mail.to_email).toBe('owner.one@test.local');
    expect(mail.subject).toContain('mise en demeure n° 1');
    expect((await x.admin.post(`${base()}/units/${U.B1}/formal-demands`, { addressee: 'Owner One', language: 'fr' })).body.error).toBe('demand_already_open');
    const pdf = await (await getApp()).inject({ method: 'GET', url: `${base()}/formal-demands/${r.body.id}/pdf`, headers: { cookie: x.admin.cookie } });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((await arrearsRow(U.B1)).recovery).toMatchObject({ next: null, demand: { number: 1, status: 'open', remainingCents: 4 * Q.B1 + 500_00 } });
    // the "remind everyone" run leaves an account under formal demand alone
    const sent = (await x.admin.post(`${base()}/reminders`, { allOverdue: true })).body;
    expect(sent.skipped).toContainEqual({ unitId: U.B1, reason: 'formal_demand' });
  });

  it('records the registered letter, then hands the file to a lawyer', async () => {
    const d = (await x.admin.get(`${base()}/units/${U.B1}/recovery`)).body.demands[0];
    expect((await x.admin.patch(`${base()}/formal-demands/${d.id}`, { registeredPostRef: 'RR 1234 5678 MU', postedOn: today })).status).toBe(200);
    const after = (await x.admin.get(`${base()}/units/${U.B1}/recovery`)).body.demands[0];
    expect(after).toMatchObject({ registered_post_ref: 'RR 1234 5678 MU', posted_on: today, status: 'open' });
  });
});

describe('late interest (ARR-03)', () => {
  let demandId = '';
  it('runs from the formal demand, on what is still unpaid day by day', async () => {
    demandId = (await x.admin.get(`${base()}/units/${U.B1}/recovery`)).body.demands[0].id;
    // the demand was sent 30 days ago; the first quarter was paid 10 days ago
    await asTenant((trx) => trx.updateTable('formal_demands').set({ issued_on: addDays(today, -30) }).where('id', '=', demandId).execute());
    expect((await x.admin.post(`${base()}/payments`, { unitId: U.B1, amountCents: Q.B1, paidOn: addDays(today, -10), method: 'cheque' })).status).toBe(200);
    const pv = (await x.admin.get(`${base()}/interest/preview?asOf=${today}`)).body;
    expect(pv.accounts).toHaveLength(1); // B2 has no formal demand: no interest
    // 10 % a year: Q1 (operating 15,000 + reserve 900) 20 days; Q2–Q4 30 days; rounded per item
    const per = (c: number, d: number) => Math.round((c * d * 1000) / 10_000 / 365);
    const expected = per(15_000_00, 20) + per(900_00, 20) + 3 * (per(15_000_00, 30) + per(900_00, 30));
    expect(pv.totalCents).toBe(expected);
    const before = await balance(U.B1);
    const r = await x.admin.post(`${base()}/interest`, { asOf: today });
    expect(r.body).toMatchObject({ totalCents: expected, accounts: 1 });
    expect(await balance(U.B1)).toBe(before + expected);
    // never twice for the same days
    expect((await x.admin.post(`${base()}/interest`, { asOf: today })).body.error).toBe('no_interest_due');
  });

  it('a run can be cancelled (reversal) and posted again', async () => {
    const runs = (await x.admin.get(`${base()}/interest-runs`)).body;
    const before = await balance(U.B1);
    expect((await x.admin.post(`${base()}/interest-runs/${runs[0].id}/cancel`, { reason: 'wrong rate' })).body).toEqual({ reversed: 1 });
    expect(await balance(U.B1)).toBe(before - runs[0].total_cents);
    expect((await x.admin.post(`${base()}/interest`, { asOf: today })).body.totalCents).toBe(runs[0].total_cents);
  });

  it('is refused when the règlement sets no rate', async () => {
    const other = (await x.admin.post('/api/t/properties', { name: 'No Interest', code: 'NOI', generalKeyTotal: 10 })).body.id;
    expect((await x.admin.get(`/api/t/properties/${other}/interest/preview`)).body.error).toBe('interest_not_configured');
  });
});

describe('payment plans (ARR-04)', () => {
  let planId = '';
  it('splits the debt into monthly instalments and tells the owner', async () => {
    const first = addDays(today, 5);
    const r = await x.admin.post(`${base()}/units/${U.B2}/payment-plans`, { totalCents: 4 * Q.B2, instalments: 4, firstDueOn: first, note: 'Agreed by phone' });
    expect(r.status).toBe(200);
    planId = r.body.id;
    expect(r.body.instalments).toEqual([0, 1, 2, 3].map((n) => ({ due: addMonths(first, n), amount: Q.B2 })));
    expect(r.body.emailed).toBe(false); // B2 has no email
    expect((await x.admin.post(`${base()}/units/${U.B2}/payment-plans`, { totalCents: 100_00, instalments: 2, firstDueOn: first })).body.error).toBe('plan_already_active');
    expect((await arrearsRow(U.B2)).recovery).toMatchObject({ next: null, plan: { late: false, remainingCents: 4 * Q.B2 } });
    expect((await x.admin.post(`${base()}/reminders`, { unitIds: [U.B2] })).body.skipped).toEqual([{ unitId: U.B2, reason: 'payment_plan' }]);
  });

  it('shows a missed instalment as late, and catches up with the payment', async () => {
    await asTenant((trx) => trx.updateTable('payment_plan_instalments').set({ due_on: addDays(today, -5) }).where('plan_id', '=', planId).where('no', '=', 1).execute());
    expect((await arrearsRow(U.B2)).recovery.plan).toMatchObject({ late: true, lateDays: 5 });
    expect((await x.admin.post(`${base()}/reminders`, { unitIds: [U.B2] })).body.skipped).toEqual([{ unitId: U.B2, reason: 'no_email' }]);
    await x.admin.post(`${base()}/payments`, { unitId: U.B2, amountCents: Q.B2, paidOn: today, method: 'cash' });
    const plan = (await x.admin.get(`${base()}/units/${U.B2}/recovery`)).body.plans[0];
    expect(plan).toMatchObject({ status: 'active', late: false, paidCents: Q.B2, remainingCents: 3 * Q.B2 });
    expect(plan.instalments[0]).toMatchObject({ no: 1, paid: Q.B2 });
  });

  it('can be marked broken; recovery resumes', async () => {
    expect((await x.admin.patch(`${base()}/payment-plans/${planId}`, { status: 'broken', reason: 'stopped paying' })).status).toBe(200);
    expect((await arrearsRow(U.B2)).recovery.plan).toBeNull();
  });
});

describe('état daté and opposition deadline (ARR-07/08)', () => {
  let etatId = '';
  it('lists what the seller owes, the reserve fund and the procedures', async () => {
    const pv = (await x.admin.get(`${base()}/units/${U.B1}/etat-date/preview`)).body;
    expect(pv.seller).toBe('Owner One');
    expect(pv.figures.owedBySeller.totalCents).toBe(await balance(U.B1));
    expect(pv.figures.reserveCents).toBe(4 * 900_00);
    expect(pv.figures.procedures.demands).toHaveLength(1);
    const r = await x.admin.post(`${base()}/units/${U.B1}/etats-dates`, { requestedBy: 'Me Ramdin, notary', sellerName: 'Owner One', buyerName: 'New Buyer', saleDate: addDays(today, 30), language: 'fr' });
    expect(r.body.number).toBe(1);
    etatId = r.body.id;
    const pdf = await (await getApp()).inject({ method: 'GET', url: `${base()}/etats-dates/${etatId}/pdf`, headers: { cookie: x.admin.cookie } });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
  });

  it('the notice of sale starts the 15-day opposition deadline, shown on the dashboard', async () => {
    await x.admin.patch(`${base()}/etats-dates/${etatId}`, { saleNotifiedOn: today });
    const row = (await x.admin.get(`${base()}/etats-dates`)).body[0];
    expect(row).toMatchObject({ opposition_deadline: addDays(today, 15), status: 'issued', owed_cents: await balance(U.B1) });
    const dash = (await x.admin.get('/api/t/dashboard')).body.properties.find((p: any) => p.id === prop);
    expect(dash).toMatchObject({ oppositionsDue: 1, nextOppositionDeadline: addDays(today, 15) });
    await x.admin.patch(`${base()}/etats-dates/${etatId}`, { oppositionOn: today, oppositionCents: row.owed_cents });
    expect((await x.admin.get(`${base()}/etats-dates`)).body[0]).toMatchObject({ status: 'opposed', opposition_on: today });
  });
});

describe('alert before 25 % arrears (art. 664-104)', () => {
  it('warns the staff once when the threshold is reached', async () => {
    const a = (await x.admin.get(`${base()}/arrears-alert`)).body;
    expect(a.level).toBe('critical');
    expect(a.pct).toBeGreaterThan(25);
    expect(await mails('arrears_alert')).toHaveLength(1);
    await x.admin.get(`${base()}/arrears-alert`);
    expect(await mails('arrears_alert')).toHaveLength(1);
  });
});

describe('resident portal', () => {
  it('the owner sees the formal demand and can download the letter', async () => {
    const res = (await x.admin.get(`${base()}/residents`)).body.find((u: any) => u.unitId === U.B1).resident;
    await x.admin.post(`${base()}/residents/invite`, { residentIds: [res.id] });
    const invite = (await mails('resident_invitation')).find((m) => m.to_email === 'owner.one@test.local')!;
    const token = /token=([A-Za-z0-9_-]+)/.exec(invite.text_body)![1]!;
    const owner = new Client(await getApp());
    expect((await owner.post(`/api/public/invitations/${token}/accept`, { fullName: 'Owner One', password: 'Owner-Pass-123', acceptTerms: true })).status).toBe(200);
    const r = (await owner.get('/api/r/recovery')).body;
    expect(r.demands).toHaveLength(1);
    expect(r.demands[0]).toMatchObject({ number: 1, status: 'open' });
    const pdf = await (await getApp()).inject({ method: 'GET', url: `/api/r/formal-demands/${r.demands[0].id}/pdf`, headers: { cookie: owner.cookie } });
    expect(pdf.statusCode).toBe(200);
  });
});

describe('deleting a property manager still works with recovery records', () => {
  it('the operator purge removes demands, interest, plans and états datés', async () => {
    const operatorId = (await withScope({ operator: true }, (trx) => trx.selectFrom('users').select('id').where('is_operator', '=', true).executeTakeFirstOrThrow())).id;
    await withScope({ operator: true, userId: operatorId }, (trx) => sql`select operator_purge_tenant(${x.tenantId}::uuid, true)`.execute(trx));
    const left = await withScope({ operator: true, userId: operatorId }, async (trx) => {
      const n = async (t: 'formal_demands' | 'interest_runs' | 'payment_plans' | 'etats_dates' | 'ledger_entries') => (await trx.selectFrom(t).select('tenant_id').where('tenant_id', '=', x.tenantId).execute()).length;
      return [await n('formal_demands'), await n('interest_runs'), await n('payment_plans'), await n('etats_dates'), await n('ledger_entries')];
    });
    expect(left).toEqual([0, 0, 0, 0, 0]);
  });
});
