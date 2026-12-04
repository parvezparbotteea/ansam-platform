import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import { withScope } from '../src/db/pool.js';
import { dateIn } from '../src/meetings/engine.js';
import { tally } from '../src/meetings/engine.js';
import { Client, getApp, newTenant } from './helpers.js';

type T = Awaited<ReturnType<typeof newTenant>>;
let x: T;
let prop = '';
let meeting = '';
const U: Record<string, string> = {};
const V: Record<string, string> = {}; // voter id per unit
const I: Record<string, string> = {}; // items
const owners: Record<string, Client> = {};
const base = () => `/api/t/properties/${prop}`;
const mbase = () => `${base()}/meetings/${meeting}`;
const inDays = (n: number) => `${dateIn(new Date(Date.now() + n * 86_400_000))}T18:00`;
const twoYearsAgo = `${new Date().getFullYear() - 2}-01-01`;

async function mails(kind: string) {
  return withScope({ tenantId: x.tenantId }, (trx) => trx.selectFrom('email_outbox').select(['to_email', 'subject', 'text_body']).where('kind', '=', kind).orderBy('created_at').execute());
}
async function lastCode(to: string) {
  const m = (await mails('meeting_code')).filter((e) => e.to_email === to).pop()!;
  return /\n(\d{6})\n/.exec(m.text_body)![1]!;
}
async function register(unit: string, email: string) {
  await x.admin.call('PUT', `${base()}/units/${U[unit]}/resident`, { fullName: `Owner ${unit}`, email, relation: 'owner', language: 'en' });
  const rid = (await x.admin.get(`${base()}/residents`)).body.find((r: any) => r.unitId === U[unit]).resident.id;
  await x.admin.post(`${base()}/residents/invite`, { residentIds: [rid] });
  const mail = (await mails('resident_invitation')).filter((e) => e.to_email === email).pop()!;
  const token = /token=([A-Za-z0-9_-]+)/.exec(mail.text_body)![1]!;
  const c = new Client(await getApp());
  expect((await c.post(`/api/public/invitations/${token}/accept`, { fullName: `Owner ${unit}`, password: 'Owner-Pass-123', language: 'en', acceptTerms: true })).status).toBe(200);
  owners[unit] = c;
}

beforeAll(async () => {
  x = await newTenant('Sprint7 Manager');
  prop = (await x.admin.post('/api/t/properties', { name: 'Ocean View', code: 'OCEAN', generalKeyTotal: 1000 })).body.id;
  const gen = (await x.admin.get(`${base()}/keys`)).body[0].id;
  const weights: Record<string, number> = { U1: 200, U2: 150, U3: 100, U4: 50, U5: 30, U6: 30, U7: 30, U8: 30, U9: 30, U10: 350 };
  for (const [ref, w] of Object.entries(weights)) U[ref] = (await x.admin.post(`${base()}/units`, { ref, unitType: 'apartment', shares: { [gen]: w } })).body.id;
  for (const ref of ['U4', 'U5', 'U6', 'U7', 'U8', 'U9']) await x.admin.call('PUT', `${base()}/units/${U[ref]}/resident`, { fullName: `Owner ${ref}`, relation: 'owner', language: 'en' });
  await x.admin.call('PUT', `${base()}/units/${U.U1}/resident`, { fullName: 'Owner U1', email: 'owner.u1@test.local', relation: 'owner', language: 'fr' });
  // U1 owes a sum due two years ago: votes suspended (arrears of more than a year)
  expect((await x.admin.post(`${base()}/accounts/${U.U1}/opening`, { amountCents: 12_000_00, date: twoYearsAgo })).status).toBe(200);
  await register('U2', 'owner.u2@test.local');
  await register('U3', 'owner.u3@test.local');
});

describe('majority engine (art. 664-34…38)', () => {
  const v = (id: string, weight: number, choice: 'for' | 'against' | 'abstain' | null, extra: Partial<{ suspended: boolean; attendance: 'absent' | 'present' }> = {}) =>
    ({ id, name: id, weight, choice, suspended: false, attendance: choice ? 'present' as const : 'absent' as const, ...extra });
  it('simple: more for than against, abstentions ignored', () => {
    expect(tally('simple', 1, [v('a', 100, 'for'), v('b', 90, 'against'), v('c', 500, 'abstain')]).adopted).toBe(true);
    expect(tally('simple', 1, [v('a', 100, 'for'), v('b', 100, 'against')]).adopted).toBe(false);
  });
  it('absolute: more than half of all votes, else second vote from one third', () => {
    const t = tally('absolute', 1, [v('a', 400, 'for'), v('b', 100, 'against'), v('c', 500, null)]);
    expect(t).toMatchObject({ totalVotes: 1000, required: 501, adopted: false, secondVote: true });
    expect(tally('absolute', 1, [v('a', 300, 'for'), v('c', 700, null)]).secondVote).toBe(false);
    expect(tally('absolute', 2, [v('a', 400, 'for'), v('b', 100, 'against'), v('c', 500, null)]).adopted).toBe(true);
  });
  it('suspended votes are left out and the majority recalculated', () => {
    const t = tally('absolute', 1, [v('a', 450, 'for'), v('b', 200, null, { suspended: true }), v('c', 350, null)]);
    expect(t).toMatchObject({ totalVotes: 800, adopted: true });
  });
  it('double: majority in number and two thirds of the votes; unanimity: every vote', () => {
    expect(tally('double', 1, [v('a', 700, 'for'), v('b', 150, 'against'), v('c', 150, 'against')]).adopted).toBe(false);
    expect(tally('double', 1, [v('a', 340, 'for'), v('b', 330, 'for'), v('c', 330, 'against')]).adopted).toBe(true);
    expect(tally('unanimity', 1, [v('a', 999, 'for'), v('b', 1, 'abstain')]).adopted).toBe(false);
  });
});

describe('meeting rules of the property', () => {
  it('remote voting needs its legal basis', async () => {
    const s = { noticeDays: 15, proxyMax: 3, proxyFreePct: 20, voteSuspensionDays: 365 };
    expect((await x.admin.put(`${base()}/meeting-settings`, { ...s, remoteVotingEnabled: true })).body.error).toBe('remote_voting_basis_required');
    expect((await x.admin.post(`${base()}/meetings`, { kind: 'ordinary', title: 'Too early', startsAt: inDays(30), remoteVoting: true })).body.error).toBe('remote_voting_off');
    expect((await x.admin.put(`${base()}/meeting-settings`, { ...s, remoteVotingEnabled: true, remoteVotingBasis: 'Règlement art. 18 (AGM of 12/03/2026, res. 7)', remoteVotingBasisOn: '2026-03-12' })).status).toBe(200);
  });
});

describe('notice (art. 664-26)', () => {
  it('a notice sent less than 15 days before the meeting is blocked', async () => {
    meeting = (await x.admin.post(`${base()}/meetings`, { kind: 'ordinary', title: 'AGM 2026', startsAt: inDays(14), location: 'Club house', remoteVoting: true })).body.id;
    await x.admin.post(`${mbase()}/items`, { title: 'Syndic report', majority: 'none' });
    I.R1 = (await x.admin.post(`${mbase()}/items`, { title: 'Approve the 2026 accounts', majority: 'absolute' })).body.id;
    I.R2 = (await x.admin.post(`${mbase()}/items`, { title: 'Lift renovation', majority: 'absolute' })).body.id;
    I.R3 = (await x.admin.post(`${mbase()}/items`, { title: 'Garden contract', body: 'Rs 120,000 a year', majority: 'simple' })).body.id;
    const r = await x.admin.post(`${mbase()}/convene`);
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ error: 'notice_too_late', days: 14, required: 15 });
  });

  it('convenes 20 days ahead: notice emailed, owners without email to post, old debtor suspended', async () => {
    expect((await x.admin.patch(mbase(), { startsAt: inDays(20) })).status).toBe(200);
    const r = await x.admin.post(`${mbase()}/convene`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ voters: 10, emailed: 3, toPost: 7, suspended: 1 });
    const d = (await x.admin.get(mbase())).body;
    for (const v of d.voters) V[v.ref] = v.id;
    expect(d.voters.find((v: any) => v.ref === 'U1')).toMatchObject({ suspended: true, weight: 200 });
    const notice = (await mails('meeting_notice')).find((m) => m.to_email === 'owner.u1@test.local')!;
    expect(notice.text_body).toContain('droits de vote sont suspendus');
    expect(notice.text_body).toContain('Lift renovation');
    // the agenda is fixed once the notice is sent
    expect((await x.admin.post(`${mbase()}/items`, { title: 'Late item', majority: 'simple' })).body.error).toBe('already_convened');
    const pdf = await (await getApp()).inject({ method: 'GET', url: `${mbase()}/notice.pdf`, headers: { cookie: x.admin.cookie } });
    expect(pdf.statusCode).toBe(200);
  });

  it('proof of receipt: owner confirms in the portal, posted letters recorded by staff', async () => {
    expect((await owners.U2!.post(`/api/r/meetings/${meeting}/ack`, { voterId: V.U2 })).status).toBe(200);
    expect((await owners.U2!.post(`/api/r/meetings/${meeting}/ack`, { voterId: V.U3 })).status).toBe(404); // not their unit
    expect((await x.admin.patch(`${mbase()}/voters/${V.U10}`, { noticeChannel: 'post', noticeSentOn: dateIn(new Date()), noticeRef: 'RR123456MU' })).status).toBe(200);
    const d = (await x.admin.get(mbase())).body;
    expect(d.voters.find((v: any) => v.ref === 'U2').notice_ack_at).toBeTruthy();
    expect(d.voters.find((v: any) => v.ref === 'U10')).toMatchObject({ notice_channel: 'post', notice_ref: 'RR123456MU' });
  });
});

describe('proxies (art. 664-32)', () => {
  it('refuses a proxy given to the syndic or its staff', async () => {
    expect((await x.admin.post(`${mbase()}/proxies`, { grantorId: V.U9, holderName: 'Admin Sprint7 Manager' })).body.error).toBe('proxy_holder_excluded');
    expect((await x.admin.post(`${mbase()}/proxies`, { grantorId: V.U9, holderName: 'Mr Clerk', holderIsStaff: true })).body.error).toBe('proxy_holder_excluded');
  });

  it('more than 3 proxies only while the holder stays within 20 % of the votes', async () => {
    for (const g of ['U5', 'U6', 'U7', 'U8']) expect((await x.admin.post(`${mbase()}/proxies`, { grantorId: V[g], holderVoterId: V.U4 })).status).toBe(200); // 50 + 4 × 30 = 17 %
    const r = await x.admin.post(`${mbase()}/proxies`, { grantorId: V.U3, holderVoterId: V.U4 }); // + 100 = 27 %
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ error: 'proxy_cap_exceeded', held: 4, max: 3, pct: 27, freePct: 20 });
  });

  it('electronic proxy with voting instructions, confirmed by a one-time code', async () => {
    const o = owners.U3!;
    const list = (await o.get('/api/r/meetings')).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ voter_id: V.U3, proxyOpen: true, remoteOpen: true });
    expect((await o.post(`/api/r/meetings/${meeting}/code`, { voterId: V.U3, purpose: 'proxy' })).status).toBe(200);
    const instructions = { [I.R1!]: 'for', [I.R2!]: 'for', [I.R3!]: 'for' };
    expect((await o.post(`/api/r/meetings/${meeting}/proxy`, { voterId: V.U3, code: '000000', holderName: 'Jane Outsider', instructions })).body.error).toMatch(/invalid_code|code_expired/);
    const ok = await o.post(`/api/r/meetings/${meeting}/proxy`, { voterId: V.U3, code: await lastCode('owner.u3@test.local'), holderName: 'Jane Outsider', instructions });
    expect(ok.status).toBe(200);
    expect((await mails('meeting_proxy'))[0]!.text_body).toContain('Jane Outsider');
  });
});

describe('remote voting before the meeting', () => {
  it('owner abroad votes in their time zone, receives a receipt, can change the vote', async () => {
    const o = owners.U2!;
    expect((await o.post(`/api/r/meetings/${meeting}/code`, { voterId: V.U2, purpose: 'ballot' })).status).toBe(200);
    const incomplete = await o.post(`/api/r/meetings/${meeting}/ballot`, { voterId: V.U2, code: await lastCode('owner.u2@test.local'), timeZone: 'Australia/Perth', choices: { [I.R1!]: 'for' } });
    expect(incomplete.body.error).toBe('ballot_incomplete');
    const choices = { [I.R1!]: 'for', [I.R2!]: 'for', [I.R3!]: 'for' };
    let r = await o.post(`/api/r/meetings/${meeting}/ballot`, { voterId: V.U2, code: await lastCode('owner.u2@test.local'), timeZone: 'Australia/Perth', choices });
    expect(r.status).toBe(200);
    expect(r.body.receipt).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    const receipt = (await mails('meeting_ballot_receipt'))[0]!;
    expect(receipt.text_body).toContain('Australia/Perth');
    expect(receipt.text_body).toContain(r.body.receipt);
    // changes R2 to against and R3 to against before the cut-off
    await o.post(`/api/r/meetings/${meeting}/code`, { voterId: V.U2, purpose: 'ballot' });
    r = await o.post(`/api/r/meetings/${meeting}/ballot`, { voterId: V.U2, code: await lastCode('owner.u2@test.local'), timeZone: 'Australia/Perth', choices: { ...choices, [I.R2!]: 'against', [I.R3!]: 'against' } });
    expect(r.status).toBe(200);
    // a remote voter cannot also give a proxy
    expect((await x.admin.post(`${mbase()}/proxies`, { grantorId: V.U2, holderName: 'Someone' })).body.error).toBe('already_voted_remotely');
  });
});

describe('the meeting: attendance, votes, second vote, amended resolution', () => {
  it('opens: remote voters and represented owners marked, others present', async () => {
    expect((await x.admin.post(`${mbase()}/open`, { chairName: 'Owner U4', secretaryName: 'Syndic', scrutineers: 'Owner U9' })).status).toBe(200);
    for (const r of ['U4', 'U9']) expect((await x.admin.patch(`${mbase()}/voters/${V[r]}`, { attendance: 'present' })).status).toBe(200);
    const d = (await x.admin.get(mbase())).body;
    const att = Object.fromEntries(d.voters.map((v: any) => [v.ref, v.attendance]));
    expect(att).toMatchObject({ U1: 'absent', U2: 'remote', U3: 'represented', U4: 'present', U5: 'represented', U9: 'present', U10: 'absent' });
  });

  it('R1 absolute majority: adopted without the suspended votes', async () => {
    // eligible votes 800 (U1 suspended): U2 remote 150 + U3 instruction 100 + U4 50 + U5–U8 120 = 420 for, U9 30 against
    const r = await x.admin.post(`${mbase()}/items/${I.R1}/votes`, { round: 1, against: [V.U9] });
    expect(r.body).toMatchObject({ status: 'adopted', tally: { totalVotes: 800, forVotes: 420, againstVotes: 30, required: 401 } });
    expect(r.body.tally.suspended.map((s: any) => s.name)).toEqual(['U1 — Owner U1']);
  });

  it('R2 under 664-35 with at least a third: second vote in the same meeting', async () => {
    // U2 voted against remotely: for = 100 + 50 + 120 = 270 ≥ 800 / 3
    const r1 = await x.admin.post(`${mbase()}/items/${I.R2}/votes`, { round: 1, against: [V.U9] });
    expect(r1.body).toMatchObject({ status: 'second_vote', tally: { forVotes: 270, againstVotes: 180, secondVote: true } });
    // second vote at the simple majority; the remote voter is not in the room
    const r2 = await x.admin.post(`${mbase()}/items/${I.R2}/votes`, { round: 2, against: [V.U9] });
    expect(r2.body).toMatchObject({ status: 'adopted', tally: { round: 2, forVotes: 270, againstVotes: 30 } });
  });

  it('R3 amended in the meeting: the remote ballot and the proxy instruction no longer count', async () => {
    expect((await x.admin.post(`${mbase()}/items/${I.R3}/amend`, { text: 'Rs 100,000 a year, 2-year contract' })).status).toBe(200);
    const t = (await x.admin.get(`${mbase()}/items/${I.R3}/tally`)).body;
    expect(t.voters.find((v: any) => v.ref === 'U2')).toMatchObject({ attendance: 'absent', choice: null });
    expect(t.voters.find((v: any) => v.ref === 'U3').fixed).toBeNull();
    const r = await x.admin.post(`${mbase()}/items/${I.R3}/votes`, { round: 1, abstain: [V.U9], notVoting: [V.U3] });
    expect(r.body).toMatchObject({ status: 'adopted', tally: { forVotes: 170, abstainVotes: 30 } });
  });
});

describe('minutes and notification (art. 664-42 / 664-114)', () => {
  it('closes: minutes shared with residents, opposing and absent owners notified', async () => {
    const r = await x.admin.post(`${mbase()}/close`, { language: 'fr', notes: 'Séance levée à 20h.' });
    expect(r.status).toBe(200);
    // U9 voted against adopted resolutions; U1, U10 absent (U10 has no email: to post)
    expect(r.body).toMatchObject({ toNotify: 3, emailed: 1, toPost: 2 });
    const mail = (await mails('meeting_decisions'))[0]!;
    expect(mail.to_email).toBe('owner.u1@test.local');
    expect(mail.text_body).toContain('664-114');
    const docs = (await owners.U2!.get('/api/r/documents')).body;
    expect(docs.some((d: any) => d.category === 'minutes')).toBe(true);
    const pdf = await (await getApp()).inject({ method: 'GET', url: `${mbase()}/minutes.pdf?lang=en`, headers: { cookie: x.admin.cookie } });
    expect(pdf.statusCode).toBe(200);
    const list = (await owners.U2!.get('/api/r/meetings')).body;
    expect(list[0].items.find((i: any) => i.id === I.R2).status).toBe('adopted');
  });

  it('the operator purge removes meetings, votes and proxies', async () => {
    const operatorId = (await withScope({ operator: true }, (trx) => trx.selectFrom('users').select('id').where('is_operator', '=', true).executeTakeFirstOrThrow())).id;
    await withScope({ operator: true, userId: operatorId }, (trx) => sql`select operator_purge_tenant(${x.tenantId}::uuid, true)`.execute(trx));
    const left = await withScope({ operator: true, userId: operatorId }, async (trx) => {
      const n = async (t: 'meetings' | 'meeting_voters' | 'meeting_votes' | 'meeting_proxies' | 'meeting_codes') => (await trx.selectFrom(t).select('tenant_id').where('tenant_id', '=', x.tenantId).execute()).length;
      return [await n('meetings'), await n('meeting_voters'), await n('meeting_votes'), await n('meeting_proxies'), await n('meeting_codes')];
    });
    expect(left).toEqual([0, 0, 0, 0, 0]);
  });
});
