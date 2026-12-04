import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import { addYears, notifyExpiries, propertyAlerts, todayMu } from '../src/council/alerts.js';
import { withScope } from '../src/db/pool.js';
import { addDays } from '../src/finance/recovery.js';
import { Client, getApp, newTenant } from './helpers.js';

type T = Awaited<ReturnType<typeof newTenant>>;
let x: T;
let prop = '';
const U: Record<string, string> = {};
const R: Record<string, string> = {}; // resident id per unit
const owners: Record<string, Client> = {};
const base = () => `/api/t/properties/${prop}`;
const today = todayMu();
const lastYear = `${Number(today.slice(0, 4)) - 1}-01-01`;

async function mails(kind: string) {
  return withScope({ tenantId: x.tenantId }, (trx) => trx.selectFrom('email_outbox').select(['to_email', 'subject', 'text_body']).where('kind', '=', kind).orderBy('created_at').execute());
}
async function alerts() {
  return withScope({ tenantId: x.tenantId }, (trx) => propertyAlerts(trx, x.tenantId, { id: prop, name: 'Coral Bay' }));
}
async function register(unit: string, email: string, relation: 'owner' | 'tenant' = 'owner') {
  await x.admin.call('PUT', `${base()}/units/${U[unit]}/resident`, { fullName: `Owner ${unit}`, email, relation, language: 'en' });
  R[unit] = (await x.admin.get(`${base()}/residents`)).body.find((r: any) => r.unitId === U[unit]).resident.id;
  await x.admin.post(`${base()}/residents/invite`, { residentIds: [R[unit]] });
  const mail = (await mails('resident_invitation')).filter((e) => e.to_email === email).pop()!;
  const token = /token=([A-Za-z0-9_-]+)/.exec(mail.text_body)![1]!;
  const c = new Client(await getApp());
  expect((await c.post(`/api/public/invitations/${token}/accept`, { fullName: `Owner ${unit}`, password: 'Owner-Pass-123', language: 'en', acceptTerms: true })).status).toBe(200);
  owners[unit] = c;
}

beforeAll(async () => {
  x = await newTenant('Sprint9 Manager');
  prop = (await x.admin.post('/api/t/properties', { name: 'Coral Bay', code: 'CORAL', generalKeyTotal: 1000 })).body.id;
  const gen = (await x.admin.get(`${base()}/keys`)).body[0].id;
  for (const [ref, w] of Object.entries({ A1: 400, A2: 300, A3: 200, A4: 100 })) U[ref] = (await x.admin.post(`${base()}/units`, { ref, unitType: 'apartment', shares: { [gen]: w } })).body.id;
  await register('A1', 'chair.a1@test.local');
  await register('A2', 'member.a2@test.local');
  await register('A3', 'tenant.a3@test.local', 'tenant');
  await register('A4', 'owner.a4@test.local');
  // A4 owes an old sum: shows in the council's arrears list
  expect((await x.admin.post(`${base()}/accounts/${U.A4}/opening`, { amountCents: 5_000_00, date: lastYear })).status).toBe(200);
});

describe('syndic mandate (art. 664-46)', () => {
  it('flags a property with no mandate recorded', async () => {
    expect((await alerts()).map((a) => a.code)).toContain('mandate_missing');
  });

  it('refuses a mandate longer than three years', async () => {
    const r = await x.admin.post(`${base()}/mandates`, { syndicName: 'Sprint9 Manager', startOn: '2025-01-01', endOn: '2028-01-02' });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('mandate_too_long');
    expect(r.body.max).toBe('2028-01-01');
    expect(addYears('2024-02-29', 3)).toBe('2027-02-28');
  });

  it('records a mandate ending in 20 days: critical alert, one email per threshold', async () => {
    const end = addDays(today, 20);
    const r = await x.admin.post(`${base()}/mandates`, { syndicName: 'Sprint9 Manager', startOn: addDays(addYears(end, -3), 1), endOn: end });
    expect(r.status).toBe(200);
    const overlap = await x.admin.post(`${base()}/mandates`, { syndicName: 'Other', startOn: addDays(today, -5), endOn: addDays(today, 300) });
    expect(overlap.body.error).toBe('mandate_overlap');
    const a = (await alerts()).find((y) => y.code === 'mandate_expiring')!;
    expect(a.severity).toBe('critical');
    expect(a.days).toBe(20);
    expect((await alerts()).map((y) => y.code)).not.toContain('mandate_missing');

    const run = () => withScope({ tenantId: x.tenantId }, (trx) => notifyExpiries(trx, x.tenantId, { id: prop, name: 'Coral Bay' }));
    expect(await run()).toBeGreaterThanOrEqual(1);
    expect(await run()).toBe(0); // already told for this threshold
    const m = (await mails('legal_alert')).filter((e) => e.subject.includes('Syndic mandate'));
    expect(m).toHaveLength(1);
    expect(m[0]!.to_email).toBe(x.email);
    expect(m[0]!.text_body).toContain('No general meeting is planned');
  });

  it('a renewal voted in advance clears the alert', async () => {
    const cur = (await x.admin.get(`${base()}/governance`)).body.mandates[0];
    const r = await x.admin.post(`${base()}/mandates`, { syndicName: 'Sprint9 Manager', startOn: addDays(cur.end_on, 1), endOn: addYears(cur.end_on, 3) });
    expect(r.status).toBe(200);
    expect((await alerts()).map((y) => y.code)).not.toContain('mandate_expiring');
  });
});

describe('insurance', () => {
  it('missing, then expired, then renewed', async () => {
    expect((await alerts()).map((a) => a.code)).toContain('insurance_missing');
    const old = await x.admin.post(`${base()}/insurance`, { cover: 'multirisk', insurer: 'Swan', policyNumber: 'MR-1', startOn: addDays(today, -400), endOn: addDays(today, -35) });
    expect(old.status).toBe(200);
    let a = await alerts();
    expect(a.map((y) => y.code)).not.toContain('insurance_missing');
    const exp = a.find((y) => y.code === 'insurance_expired')!;
    expect(exp.severity).toBe('critical');
    expect(exp.params.insurer).toBe('Swan');
    await x.admin.post(`${base()}/insurance`, { cover: 'multirisk', insurer: 'Swan', policyNumber: 'MR-2', startOn: addDays(today, -34), endOn: addDays(today, 60) });
    a = await alerts();
    expect(a.map((y) => y.code)).not.toContain('insurance_expired');
    expect(a.find((y) => y.code === 'insurance_expiring')!.severity).toBe('warning'); // 60 days, within the 90-day lead
  });
});

describe('council', () => {
  it('only owners can sit on the council', async () => {
    const r = await x.admin.post(`${base()}/council`, { residentId: R.A3, role: 'member', electedOn: today });
    expect(r.body.error).toBe('council_owner_only');
  });

  it('adds the chair and a member, who are told by email', async () => {
    expect((await x.admin.post(`${base()}/council`, { residentId: R.A1, role: 'chair', electedOn: today, termEndsOn: addYears(today, 1) })).status).toBe(200);
    expect((await x.admin.post(`${base()}/council`, { residentId: R.A2, role: 'chair', electedOn: today })).body.error).toBe('chair_exists');
    expect((await x.admin.post(`${base()}/council`, { residentId: R.A2, role: 'member', electedOn: today })).status).toBe(200);
    expect((await mails('council_welcome')).map((m) => m.to_email).sort()).toEqual(['chair.a1@test.local', 'member.a2@test.local']);
    expect((await alerts()).map((a) => a.code)).not.toContain('council_missing');
  });

  it('a council member sees the accounts with arrears by unit; other owners cannot', async () => {
    const seats = (await owners.A1!.get('/api/r/council')).body;
    expect(seats).toEqual([{ propertyId: prop, propertyName: 'Coral Bay', role: 'chair' }]);
    const v = await owners.A1!.get(`/api/r/council/${prop}`);
    expect(v.status).toBe(200);
    expect(v.body.accounts.arrears).toHaveLength(1);
    expect(v.body.accounts.arrears[0]).toMatchObject({ ref: 'A4', overdueCents: 5_000_00 });
    expect(JSON.stringify(v.body.accounts)).not.toContain('Owner A4'); // units only, no names
    expect(v.body.cover.policies[0].insurer).toBe('Swan');
    expect(v.body.members).toHaveLength(2);
    expect((await owners.A4!.get(`/api/r/council/${prop}`)).body.error).toBe('not_council_member');
    expect((await owners.A4!.get('/api/r/council')).body).toEqual([]);
  });

  it('council documents are for the council only', async () => {
    const pdf = Buffer.from('%PDF-1.4\n%council\n').toString('base64');
    const d = await x.admin.post(`${base()}/documents`, { title: 'Draft accounts', category: 'accounts', visibility: 'council', fileName: 'draft.pdf', fileBase64: pdf });
    expect(d.status).toBe(200);
    const list = (await owners.A2!.get(`/api/r/council/${prop}/documents`)).body;
    expect(list.map((z: any) => z.title)).toContain('Draft accounts');
    expect((await owners.A2!.get(`/api/r/council/${prop}/documents/${d.body.id}/download`)).status).toBe(200);
    expect((await owners.A4!.get('/api/r/documents')).body.map((z: any) => z.title)).not.toContain('Draft accounts');
    expect((await owners.A4!.get(`/api/r/council/${prop}/documents/${d.body.id}/download`)).status).toBe(403);
  });

  it('the syndic asks for an opinion; members answer; the topic is closed', async () => {
    const t = await x.admin.post(`${base()}/council/topics`, { kind: 'opinion', title: 'Urgent roof repair', body: 'Quote of Rs 180,000 attached. Opinion before the works start (art. 664-76).', opinionDueOn: addDays(today, 7) });
    expect(t.status).toBe(200);
    expect(t.body.emailed).toBe(2);
    expect((await owners.A1!.put(`/api/r/council/${prop}/topics/${t.body.id}/opinion`, { opinion: 'favourable', comment: 'Agreed' })).status).toBe(200);
    expect((await owners.A2!.put(`/api/r/council/${prop}/topics/${t.body.id}/opinion`, { opinion: 'unfavourable' })).status).toBe(200);
    expect((await owners.A2!.put(`/api/r/council/${prop}/topics/${t.body.id}/opinion`, { opinion: 'abstain' })).status).toBe(200); // changed
    expect((await owners.A2!.post(`/api/r/council/${prop}/topics/${t.body.id}/comments`, { body: 'Can we get a second quote?' })).status).toBe(200);
    const d = (await x.admin.get(`${base()}/council/topics/${t.body.id}`)).body;
    expect(d.summary).toEqual({ favourable: 1, unfavourable: 0, abstain: 1, waiting: 0 });
    expect(d.comments).toHaveLength(1);
    expect((await mails('council_staff')).length).toBe(4); // 3 opinions + 1 message
    expect((await owners.A4!.put(`/api/r/council/${prop}/topics/${t.body.id}/opinion`, { opinion: 'favourable' })).status).toBe(403);
    expect((await x.admin.post(`${base()}/council/topics/${t.body.id}/close`, { outcome: 'Works ordered after the council\'s opinion.' })).status).toBe(200);
    expect((await owners.A1!.put(`/api/r/council/${prop}/topics/${t.body.id}/opinion`, { opinion: 'unfavourable' })).body.error).toBe('topic_closed');
  });

  it('a member raises a discussion; the staff are emailed', async () => {
    const r = await owners.A2!.post(`/api/r/council/${prop}/topics`, { title: 'Garden contract', body: 'The gardener has not come for 3 weeks.' });
    expect(r.status).toBe(200);
    expect((await mails('council_staff')).pop()!.subject).toContain('raised a new topic');
    expect((await mails('council_topic')).filter((m) => m.to_email === 'chair.a1@test.local').length).toBeGreaterThanOrEqual(2);
  });

  it('a member who sells loses access and is flagged', async () => {
    expect((await x.admin.post(`${base()}/residents/${R.A2}/end`)).status).toBe(200);
    const a = (await alerts()).find((y) => y.code === 'council_member_left');
    expect(a?.params.unit).toBe('A2');
    const members = (await owners.A1!.get(`/api/r/council/${prop}`)).body.members;
    expect(members).toHaveLength(2); // still on the register until the staff end the seat
    const cid = (await x.admin.get(`${base()}/governance`)).body.members.find((m: any) => m.ref === 'A2').id;
    expect((await x.admin.post(`${base()}/council/${cid}/end`, { endedOn: today, reason: 'Unit sold' })).status).toBe(200);
    expect((await alerts()).map((y) => y.code)).not.toContain('council_member_left');
  });
});

describe('legal alerts dashboard', () => {
  it('lists the alerts of all properties, most serious first', async () => {
    const r = await x.admin.get('/api/t/alerts');
    expect(r.status).toBe(200);
    const codes = r.body.alerts.map((a: any) => a.code);
    expect(codes).toContain('agm_overdue');
    expect(codes).toContain('insurance_expiring');
    const sev = r.body.alerts.map((a: any) => a.severity);
    expect([...sev].sort((p: string, q: string) => ['critical', 'warning', 'info'].indexOf(p) - ['critical', 'warning', 'info'].indexOf(q))).toEqual(sev);
    expect(r.body.counts.warning).toBeGreaterThan(0);
  });

  it('a resident cannot read the staff alerts', async () => {
    expect((await owners.A1!.get('/api/t/alerts')).status).toBe(403);
  });

  it('the operator purge removes the council, mandates and policies', async () => {
    const operatorId = (await withScope({ operator: true }, (trx) => trx.selectFrom('users').select('id').where('is_operator', '=', true).executeTakeFirstOrThrow())).id;
    await withScope({ operator: true, userId: operatorId }, (trx) => sql`select operator_purge_tenant(${x.tenantId}::uuid, true)`.execute(trx));
    const left = await withScope({ operator: true, userId: operatorId }, async (trx) => {
      const n = async (t: 'council_members' | 'council_topics' | 'syndic_mandates' | 'insurance_policies' | 'alert_notices') => (await trx.selectFrom(t).select('tenant_id').where('tenant_id', '=', x.tenantId).execute()).length;
      return [await n('council_members'), await n('council_topics'), await n('syndic_mandates'), await n('insurance_policies'), await n('alert_notices')];
    });
    expect(left).toEqual([0, 0, 0, 0, 0]);
  });
});
