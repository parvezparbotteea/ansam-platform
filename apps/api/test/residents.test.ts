import ExcelJS from 'exceljs';
import { beforeAll, describe, expect, it } from 'vitest';
import { withScope } from '../src/db/pool.js';
import { processOutbox } from '../src/email.js';
import { Client, getApp, newTenant } from './helpers.js';

type T = Awaited<ReturnType<typeof newTenant>>;
let x: T;
let y: T;
const P = {} as { P1: string; P2: string };
const U = {} as { A1: string; A2: string; B1: string };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');

async function residentsOf(propertyId: string) {
  return (await x.admin.get(`/api/t/properties/${propertyId}/residents`)).body as any[];
}
async function residentIdOf(propertyId: string, unitId: string) {
  return (await residentsOf(propertyId)).find((r) => r.unitId === unitId).resident.id as string;
}
/** Invite and return the token taken from the queued email (as the resident would click it). */
async function inviteAndGetToken(propertyId: string, residentId: string, email: string) {
  const r = await x.admin.post(`/api/t/properties/${propertyId}/residents/invite`, { residentIds: [residentId] });
  expect(r.body.sent).toBe(1);
  const mail = await withScope({ tenantId: x.tenantId }, (trx) => trx.selectFrom('email_outbox').select(['text_body', 'to_email'])
    .where('to_email', '=', email).where('kind', '=', 'resident_invitation').orderBy('created_at', 'desc').executeTakeFirstOrThrow());
  const token = /register\?token=([A-Za-z0-9_-]+)/.exec(mail.text_body)![1]!;
  return token;
}

beforeAll(async () => {
  x = await newTenant('Residents Manager X');
  y = await newTenant('Residents Manager Y');
  for (const [key, code] of [['P1', 'PONE'], ['P2', 'PTWO']] as const) {
    P[key] = (await x.admin.post('/api/t/properties', { name: `Residence ${key}`, code })).body.id;
  }
  U.A1 = (await x.admin.post(`/api/t/properties/${P.P1}/units`, { ref: 'A1', unitType: 'apartment' })).body.id;
  U.A2 = (await x.admin.post(`/api/t/properties/${P.P1}/units`, { ref: 'A2', unitType: 'apartment' })).body.id;
  U.B1 = (await x.admin.post(`/api/t/properties/${P.P2}/units`, { ref: 'B1', unitType: 'villa' })).body.id;
  await x.admin.call('PUT', `/api/t/properties/${P.P1}/units/${U.A1}/resident`, { fullName: 'Alice Owner', email: 'alice@test.local', language: 'fr' });
  await x.admin.call('PUT', `/api/t/properties/${P.P1}/units/${U.A2}/resident`, { fullName: 'Bob Abroad', email: 'bob@test.local', country: 'Australia' });
  // documents: one for P1 residents, one staff-only in P1, one for P2 residents
  for (const [p, title, visibility] of [[P.P1, 'Règlement P1', 'residents'], [P.P1, 'Staff notes P1', 'staff'], [P.P2, 'Minutes P2', 'residents']] as const) {
    const d = await x.admin.post(`/api/t/properties/${p}/documents`, { title, category: 'other', visibility, fileName: `${title}.pdf`, fileBase64: PDF });
    expect(d.status).toBe(200);
  }
});

describe('residents register and invitations', () => {
  it('lists each unit with its resident and invitation status', async () => {
    const rows = await residentsOf(P.P1);
    expect(rows.map((r) => [r.ref, r.resident?.status])).toEqual([['A1', 'not_invited'], ['A2', 'not_invited']]);
  });

  it('one active resident per unit; email of a registered resident is locked', async () => {
    // updating the same unit edits the existing resident rather than adding a second one
    await x.admin.call('PUT', `/api/t/properties/${P.P1}/units/${U.A2}/resident`, { fullName: 'Bob Abroad', email: 'bob@test.local', phone: '+61 400 000 000' });
    expect((await residentsOf(P.P1)).filter((r) => r.resident).length).toBe(2);
  });

  it('a resident self-registers from the emailed link, without 2FA', async () => {
    const token = await inviteAndGetToken(P.P1, await residentIdOf(P.P1, U.A1), 'alice@test.local');
    const app = await getApp();
    const alice = new Client(app);
    const info = await alice.get(`/api/public/invitations/${token}`);
    expect(info.body).toMatchObject({ fullName: 'Alice Owner', propertyName: 'Residence P1', unitRef: 'A1', language: 'fr', existingAccount: false });
    expect((await alice.post(`/api/public/invitations/${token}/accept`, { fullName: 'Alice Owner', password: 'short', acceptTerms: true })).status).toBe(400);
    expect((await alice.post(`/api/public/invitations/${token}/accept`, { fullName: 'Alice Owner', password: 'Resident-Pass-1', acceptTerms: false })).status).toBe(400);
    const ok = await alice.post(`/api/public/invitations/${token}/accept`, { fullName: 'Alice Owner', password: 'Resident-Pass-1', language: 'fr', acceptTerms: true });
    expect(ok.status).toBe(200);
    const me = (await alice.get('/api/auth/me')).body;
    expect(me).toMatchObject({ stage: 'ready', role: 'resident' });
    // the link works once only
    expect((await new Client(app).get(`/api/public/invitations/${token}`)).status).toBe(404);
    expect((await residentsOf(P.P1)).find((r) => r.unitId === U.A1).resident.status).toBe('registered');
  });

  it('an expired invitation is refused', async () => {
    const rid = await residentIdOf(P.P1, U.A2);
    const token = await inviteAndGetToken(P.P1, rid, 'bob@test.local');
    await withScope({ tenantId: x.tenantId }, (trx) => trx.updateTable('unit_residents').set({ invite_expires_at: new Date(Date.now() - 1000) }).where('id', '=', rid).execute());
    expect((await new Client(await getApp()).get(`/api/public/invitations/${token}`)).status).toBe(410);
  });

  it('a person already registered links a second unit with their existing password', async () => {
    await x.admin.call('PUT', `/api/t/properties/${P.P2}/units/${U.B1}/resident`, { fullName: 'Alice Owner', email: 'alice@test.local' });
    const token = await inviteAndGetToken(P.P2, await residentIdOf(P.P2, U.B1), 'alice@test.local');
    const c = new Client(await getApp());
    expect((await c.get(`/api/public/invitations/${token}`)).body.existingAccount).toBe(true);
    expect((await c.post(`/api/public/invitations/${token}/accept`, { fullName: 'Alice Owner', password: 'Wrong-Pass-123', acceptTerms: true })).status).toBe(401);
    expect((await c.post(`/api/public/invitations/${token}/accept`, { fullName: 'Alice Owner', password: 'Resident-Pass-1', acceptTerms: true })).status).toBe(200);
    const home = (await c.get('/api/r/home')).body;
    expect(home.units.map((u: any) => u.ref).sort()).toEqual(['A1', 'B1']);
    // and now unlink B1 again to keep the following tests about a single-property resident
    await x.admin.post(`/api/t/properties/${P.P2}/residents/${await residentIdOf(P.P2, U.B1)}/revoke-access`);
  });

  it('cannot change the email of a resident who registered', async () => {
    const r = await x.admin.call('PUT', `/api/t/properties/${P.P1}/units/${U.A1}/resident`, { fullName: 'Alice Owner', email: 'other@test.local' });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('registered_email_locked');
  });
});

describe('what a resident can see', () => {
  let alice: Client;
  beforeAll(async () => {
    alice = new Client(await getApp());
    expect((await alice.post('/api/auth/login', { email: 'alice@test.local', password: 'Resident-Pass-1' })).status).toBe(200);
  });

  it('only their own unit and property', async () => {
    const home = (await alice.get('/api/r/home')).body;
    expect(home.units.map((u: any) => u.ref)).toEqual(['A1']);
    expect(home.manager.name).toBe('Residents Manager X');
  });

  it('only residents documents of their own property', async () => {
    const docs = (await alice.get('/api/r/documents')).body;
    expect(docs.map((d: any) => d.title)).toEqual(['Règlement P1']);
    const staffDocs = (await x.admin.get(`/api/t/properties/${P.P1}/documents`)).body;
    const staffOnly = staffDocs.find((d: any) => d.title === 'Staff notes P1');
    const p2Doc = (await x.admin.get(`/api/t/properties/${P.P2}/documents`)).body[0];
    expect((await alice.get(`/api/r/documents/${staffOnly.id}/download`)).status).toBe(404);
    expect((await alice.get(`/api/r/documents/${p2Doc.id}/download`)).status).toBe(404);
    const ok = await (await getApp()).inject({ method: 'GET', url: `/api/r/documents/${docs[0].id}/download`, headers: { cookie: alice.cookie } });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toBe('application/pdf');
    expect(ok.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('never reaches the staff area', async () => {
    for (const url of ['/api/t/properties', `/api/t/properties/${P.P1}`, `/api/t/properties/${P.P1}/residents`, `/api/t/properties/${P.P1}/units`, '/api/t/account', '/api/t/staff']) {
      expect((await alice.get(url)).status).toBe(403);
    }
  });

  it('sees announcements of their property only; emails go to that property only', async () => {
    const n1 = await x.admin.post(`/api/t/properties/${P.P1}/announcements`, { title: 'Water cut', body: 'Water cut on Tuesday 9-12.', sendEmail: true });
    expect(n1.body.emailed).toBe(2); // Alice and Bob in P1
    await x.admin.post(`/api/t/properties/${P.P2}/announcements`, { title: 'Pool closed', body: 'P2 pool closed.', sendEmail: false });
    const list = (await alice.get('/api/r/announcements')).body;
    expect(list.map((a: any) => a.title)).toEqual(['Water cut']);
    const mails = await withScope({ tenantId: x.tenantId }, (trx) => trx.selectFrom('email_outbox').select(['to_email', 'subject'])
      .where('kind', '=', 'announcement').execute());
    expect(mails.map((m) => m.to_email).sort()).toEqual(['alice@test.local', 'bob@test.local']);
    expect(mails.find((m) => m.to_email === 'alice@test.local')!.subject).toBe('Residence P1 : Water cut'); // French for Alice
  });

  it('loses access when the manager revokes it', async () => {
    await x.admin.post(`/api/t/properties/${P.P1}/residents/${await residentIdOf(P.P1, U.A1)}/revoke-access`);
    expect((await alice.get('/api/r/home')).status).toBe(403);
  });
});

describe('isolation and files', () => {
  it('another manager cannot see these residents or documents', async () => {
    expect((await y.admin.get(`/api/t/properties/${P.P1}/residents`)).status).toBe(404);
    expect((await y.admin.get(`/api/t/properties/${P.P1}/documents`)).status).toBe(404);
    const rows = await withScope({ tenantId: y.tenantId }, async (trx) => ({
      residents: await trx.selectFrom('unit_residents').select('id').execute(),
      docs: await trx.selectFrom('documents').select('id').execute(),
      blobs: await trx.selectFrom('document_blobs').select('document_id').execute(),
      mails: await trx.selectFrom('email_outbox').select('id').execute(),
    }));
    expect(rows).toEqual({ residents: [], docs: [], blobs: [], mails: [] });
  });

  it('refuses disallowed or disguised files', async () => {
    const exe = await x.admin.post(`/api/t/properties/${P.P1}/documents`, { title: 'Virus', category: 'other', visibility: 'residents', fileName: 'run.exe', fileBase64: PDF });
    expect(exe.body.error).toBe('file_type_not_allowed');
    const fake = await x.admin.post(`/api/t/properties/${P.P1}/documents`, { title: 'Fake', category: 'other', visibility: 'residents', fileName: 'x.pdf', fileBase64: Buffer.from('<html>hi</html>').toString('base64') });
    expect(fake.body.error).toBe('file_content_mismatch');
  });

  it('without an email provider, queued emails are marked skipped (not lost silently)', async () => {
    while ((await processOutbox(50, () => undefined)) > 0) { /* drain */ }
    const statuses = await withScope({ tenantId: x.tenantId }, (trx) => trx.selectFrom('email_outbox').select('status').execute());
    expect(statuses.length).toBeGreaterThan(0);
    expect(new Set(statuses.map((s) => s.status))).toEqual(new Set(['skipped']));
  });

  it('the Excel import can create the residents of the units', async () => {
    const p = (await x.admin.post('/api/t/properties', { name: 'Imported', code: 'IMP' })).body.id;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Units');
    ws.addRow(['Unit', 'Resident', 'Email', 'Language', 'GEN']);
    ws.addRow(['I-1', 'Carla Imported', 'carla@test.local', 'FR', 6000]);
    ws.addRow(['I-2', '', '', '', 4000]);
    ws.addRow(['I-3', 'No Mail', 'not-an-email', 'DE', '']);
    const bad = await x.admin.post(`/api/t/properties/${p}/import`, { fileBase64: Buffer.from(await wb.xlsx.writeBuffer()).toString('base64') });
    expect(bad.body.errors.map((e: any) => e.code).sort()).toEqual(['invalid_email', 'invalid_language']);
    ws.spliceRows(4, 1);
    const fileBase64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
    const done = await x.admin.post(`/api/t/properties/${p}/import`, { fileBase64, commit: true });
    expect(done.body.committed).toBe(true);
    const rows = (await x.admin.get(`/api/t/properties/${p}/residents`)).body;
    expect(rows.map((r: any) => [r.ref, r.resident?.fullName ?? null, r.resident?.language ?? null])).toEqual([['I-1', 'Carla Imported', 'fr'], ['I-2', null, null]]);
  });
});
