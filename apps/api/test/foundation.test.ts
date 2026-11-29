import { sql } from 'kysely';
import { authenticator } from 'otplib';
import { beforeAll, describe, expect, it } from 'vitest';
import { withScope } from '../src/db/pool.js';
import { Client, getApp } from './helpers.js';

let sa: Client;
const tenants: Record<'A' | 'B', { id: string; admin: Client; propertyId: string }> = {} as never;

beforeAll(async () => {
  const app = await getApp();
  sa = new Client(app);
  await sa.firstSignIn('sa@test.local', 'SuperAdmin-Test-1', 'SuperAdmin-Perm-22');

  for (const key of ['A', 'B'] as const) {
    const created = await sa.post('/api/operator/tenants', {
      name: `Manager ${key}`, adminEmail: `admin${key.toLowerCase()}@test.local`, adminName: `Admin ${key}`,
    });
    expect(created.status).toBe(200);
    expect(created.body.invited).toBe(true);
    expect(created.body.setupLink).toMatch(/\/setup\?token=/);
    const admin = new Client(app);
    await admin.setupFromLink(created.body.setupLink);
    const p = await admin.post('/api/t/properties', { name: `Residence ${key}`, code: `RES-${key}` });
    expect(p.status).toBe(200);
    tenants[key] = { id: created.body.id, admin, propertyId: p.body.id };
  }
});

describe('sign-in journey', () => {
  it('requires a session', async () => {
    const anon = new Client(await getApp());
    expect((await anon.get('/api/t/properties')).status).toBe(401);
    expect((await anon.get('/api/operator/tenants')).status).toBe(401);
  });

  it('rejects a wrong password and does not reveal whether the email exists', async () => {
    const c = new Client(await getApp());
    const wrong = await c.post('/api/auth/login', { email: 'admina@test.local', password: 'nope-nope-1' });
    const unknown = await c.post('/api/auth/login', { email: 'nobody@test.local', password: 'nope-nope-1' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error).toBe(unknown.body.error);
  });

  it('blocks staff routes until the 2FA code is entered', async () => {
    const c = new Client(await getApp());
    await c.post('/api/auth/login', { email: 'admina@test.local', password: 'Permanent-Pass-99' });
    expect((await c.get('/api/auth/me')).body.stage).toBe('mfa_verify');
    expect((await c.get('/api/t/properties')).status).toBe(401);
    expect((await c.post('/api/auth/mfa/verify', { code: '000000' })).status).toBe(400);
    const ok = await c.post('/api/auth/mfa/verify', { code: authenticator.generate(tenants.A.admin.totpSecret) });
    expect(ok.status).toBe(200);
    expect((await c.get('/api/auth/me')).body.stage).toBe('ready');
    expect((await c.get('/api/t/properties')).status).toBe(200);
  });

  it('rejects requests from another web origin', async () => {
    const r = await tenants.A.admin.call('POST', '/api/t/properties', { name: 'X', code: 'XX' }, { origin: 'https://evil.example' });
    expect(r.status).toBe(403);
  });
});

describe('isolation between property managers (SAS-02)', () => {
  it('lists only the manager’s own properties', async () => {
    const list = await tenants.B.admin.get('/api/t/properties');
    expect(list.body.map((p: any) => p.id)).toEqual([tenants.B.propertyId]);
  });

  it('refuses another manager’s property by id (read and write)', async () => {
    expect((await tenants.B.admin.get(`/api/t/properties/${tenants.A.propertyId}`)).status).toBe(404);
    expect((await tenants.B.admin.patch(`/api/t/properties/${tenants.A.propertyId}`, { name: 'Hacked' })).status).toBe(404);
    const a = await tenants.A.admin.get(`/api/t/properties/${tenants.A.propertyId}`);
    expect(a.body.property.name).toBe('Residence A');
  });

  it('cannot switch into a manager it does not belong to', async () => {
    expect((await tenants.B.admin.post('/api/auth/tenant', { tenantId: tenants.A.id })).status).toBe(403);
  });

  it('is enforced by the database itself, not only by the API', async () => {
    const asB = await withScope({ tenantId: tenants.B.id }, (trx) => trx.selectFrom('properties').select('id').execute());
    expect(asB.map((r) => r.id)).toEqual([tenants.B.propertyId]);
    const noScope = await withScope({}, (trx) => trx.selectFrom('properties').select('id').execute());
    expect(noScope).toHaveLength(0);
    // Digital Breez operators manage accounts but cannot read property data
    const operator = await withScope({ operator: true }, (trx) => trx.selectFrom('properties').select('id').execute());
    expect(operator).toHaveLength(0);
    await expect(withScope({ tenantId: tenants.B.id }, (trx) => trx.insertInto('properties')
      .values({ tenant_id: tenants.A.id, name: 'Sneaky', code: 'SNEAK' }).execute())).rejects.toThrow(/row-level security/);
    const touched = await withScope({ tenantId: tenants.B.id }, (trx) => trx.updateTable('properties')
      .set({ name: 'Hacked' }).where('id', '=', tenants.A.propertyId).executeTakeFirst());
    expect(Number(touched.numUpdatedRows)).toBe(0);
  });

  it('keeps audit logs separate', async () => {
    const logB = await tenants.B.admin.get('/api/t/audit');
    expect(logB.status).toBe(200);
    expect(logB.body.every((e: any) => JSON.stringify(e).includes('Residence A') === false)).toBe(true);
  });
});

describe('audit log (ADM-03)', () => {
  it('is append-only with a hash chain', async () => {
    await expect(withScope({ operator: true }, (trx) => sql`update audit_events set action = 'x'`.execute(trx))).rejects.toThrow();
    await expect(withScope({ operator: true }, (trx) => sql`delete from audit_events`.execute(trx))).rejects.toThrow();
    const rows = await withScope({ operator: true }, (trx) => trx.selectFrom('audit_events')
      .select(['id', 'hash', 'prev_hash']).orderBy('id').execute());
    expect(rows.length).toBeGreaterThan(5);
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.prev_hash).toBe(rows[i - 1]!.hash);
  });
});

describe('staff and roles', () => {
  it('enforces the staff limit set by Digital Breez', async () => {
    expect((await sa.patch(`/api/operator/tenants/${tenants.B.id}`, { staffLimit: 2 })).status).toBe(200);
    const first = await tenants.B.admin.post('/api/t/staff', { email: 'officer.b@test.local', fullName: 'Officer B', role: 'property_officer' });
    expect(first.status).toBe(200);
    const second = await tenants.B.admin.post('/api/t/staff', { email: 'acc.b@test.local', fullName: 'Accountant B', role: 'accountant' });
    expect(second.status).toBe(409);
    expect(second.body.error).toBe('staff_limit_reached');
  });

  it('only a manager admin can manage staff', async () => {
    const officer = new Client(await getApp());
    const reset = await tenants.B.admin.get('/api/t/staff');
    const m = reset.body.find((s: any) => s.email === 'officer.b@test.local');
    const temp = await tenants.B.admin.post(`/api/t/staff/${m.id}/reset-access`);
    await officer.setupFromLink(temp.body.setupLink);
    expect((await officer.get('/api/t/staff')).status).toBe(403);
    expect((await officer.get('/api/t/properties')).status).toBe(200);
  });

  it('operator can switch modules off for a customer', async () => {
    const r = await sa.put(`/api/operator/tenants/${tenants.A.id}/modules`, { modules: { rental: true, meetings: false } });
    expect(r.status).toBe(200);
    const acc = await tenants.A.admin.get('/api/t/account');
    expect(acc.body.modules).toContain('rental');
    expect(acc.body.modules).not.toContain('meetings');
  });

  it('a suspended manager loses access', async () => {
    await sa.patch(`/api/operator/tenants/${tenants.A.id}`, { status: 'suspended' });
    expect((await tenants.A.admin.get('/api/t/properties')).status).toBe(403);
    await sa.patch(`/api/operator/tenants/${tenants.A.id}`, { status: 'active' });
    expect((await tenants.A.admin.get('/api/t/properties')).status).toBe(200);
  });
});

describe('staff invitations by email', () => {
  it('a new manager admin gets an email with a link to choose a password', async () => {
    const created = await sa.post('/api/operator/tenants', { name: 'Invite Co', adminEmail: 'invite.admin@test.local', adminName: 'Invite Admin' });
    expect(created.status).toBe(200);
    const mails = await withScope({ tenantId: created.body.id }, (trx) => trx.selectFrom('email_outbox').selectAll().where('to_email', '=', 'invite.admin@test.local').execute());
    expect(mails).toHaveLength(1);
    expect(mails[0]!.kind).toBe('staff_invitation');
    expect(mails[0]!.html_body).toContain(created.body.setupLink.replace(/&/g, '&amp;'));

    const token = new URL(created.body.setupLink).searchParams.get('token');
    const info = await new Client(await getApp()).get(`/api/public/setup/${token}`);
    expect(info.body).toEqual({ email: 'invite.admin@test.local', fullName: 'Invite Admin' });

    const admin = new Client(await getApp());
    expect((await admin.post(`/api/public/setup/${token}`, { password: 'short' })).status).toBe(400);
    await admin.setupFromLink(created.body.setupLink);
    expect((await admin.get('/api/t/properties')).status).toBe(200);
    // the link works once
    expect((await new Client(await getApp()).get(`/api/public/setup/${token}`)).status).toBe(404);
    // and the chosen password signs in
    const again = new Client(await getApp());
    expect((await again.post('/api/auth/login', { email: 'invite.admin@test.local', password: 'Permanent-Pass-99' })).status).toBe(200);
  });

  it('rejects unknown and expired links', async () => {
    const c = new Client(await getApp());
    expect((await c.get('/api/public/setup/not-a-real-token-at-all-xx')).status).toBe(404);
    const add = await tenants.A.admin.post('/api/t/staff', { email: 'late.staff@test.local', fullName: 'Late Staff', role: 'accountant' });
    expect(add.body.invited).toBe(true);
    await withScope({ operator: true }, (trx) => trx.updateTable('users').set({ setup_expires_at: new Date(Date.now() - 1000) }).where('email', '=', 'late.staff@test.local').execute());
    const token = new URL(add.body.setupLink).searchParams.get('token');
    expect((await c.get(`/api/public/setup/${token}`)).status).toBe(410);
  });
});

describe('deleting a property manager', () => {
  it('needs the exact name, then removes the manager, its data and its logins', async () => {
    const created = await sa.post('/api/operator/tenants', { name: 'Delete Me Ltd', adminEmail: 'delete.me@test.local', adminName: 'Delete Me' });
    const id = created.body.id;
    const admin = new Client(await getApp());
    await admin.setupFromLink(created.body.setupLink);
    expect((await admin.post('/api/t/properties', { name: 'Doomed Residence', code: 'DOOM' })).status).toBe(200);

    expect((await sa.call('DELETE', `/api/operator/tenants/${id}`, { confirmName: 'Wrong name' })).body.error).toBe('confirm_name_mismatch');
    expect((await admin.call('DELETE', `/api/operator/tenants/${id}`, { confirmName: 'Delete Me Ltd' })).status).toBe(403);

    const del = await sa.call('DELETE', `/api/operator/tenants/${id}`, { confirmName: 'delete me ltd' });
    expect(del.status).toBe(200);
    expect(del.body.removedLogins).toBe(1);
    expect((await sa.get(`/api/operator/tenants/${id}`)).status).toBe(404);
    expect((await admin.get('/api/t/properties')).status).toBe(401);

    // the same email can be invited again
    const again = await sa.post('/api/operator/tenants', { name: 'Delete Me Ltd', adminEmail: 'delete.me@test.local', adminName: 'Delete Me' });
    expect(again.status).toBe(200);
    expect(again.body.existingUser).toBe(false);
    // the audit trail keeps the deletion
    const log = (await sa.get('/api/operator/audit')).body;
    expect(log.some((e: any) => e.action === 'operator.tenant_deleted' && e.details.name === 'Delete Me Ltd')).toBe(true);
  });

  it('keeps logins shared with another manager', async () => {
    const created = await sa.post('/api/operator/tenants', { name: 'Shared Del', adminEmail: 'shared.del@test.local', adminName: 'Shared Del' });
    expect((await sa.post(`/api/operator/tenants/${tenants.B.id}/admins`, { email: 'shared.del@test.local', fullName: 'Shared Del' })).status).toBe(200);
    const del = await sa.call('DELETE', `/api/operator/tenants/${created.body.id}`, { confirmName: 'Shared Del' });
    expect(del.body.removedLogins).toBe(0);
  });

  it('refuses a manager with financial records outside test environments', async () => {
    const { newTenant } = await import('./helpers.js');
    const t = await newTenant('Fin Guard');
    const operatorId = (await withScope({ operator: true }, (trx) => trx.selectFrom('users').select('id').where('is_operator', '=', true).executeTakeFirstOrThrow())).id;
    // simulate one ledger row
    const p = await t.admin.post('/api/t/properties', { name: 'Fin Res', code: 'FIN' });
    await withScope({ tenantId: t.tenantId }, async (trx) => {
      const u = await trx.insertInto('units').values({ tenant_id: t.tenantId, property_id: p.body.id, ref: 'A1' }).returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('ledger_entries').values({
        tenant_id: t.tenantId, property_id: p.body.id, unit_id: u.id, entry_date: '2026-01-01', kind: 'opening', amount_cents: 1000, description: 'test',
      }).execute();
    });
    await expect(withScope({ operator: true, userId: operatorId }, (trx) => sql`select operator_purge_tenant(${t.tenantId}::uuid, false)`.execute(trx)))
      .rejects.toThrow(/has_financial_records/);
    // allowed on a test environment, and the immutable rows go with it
    await withScope({ operator: true, userId: operatorId }, (trx) => sql`select operator_purge_tenant(${t.tenantId}::uuid, true)`.execute(trx));
    const left = await withScope({ tenantId: t.tenantId }, (trx) => trx.selectFrom('ledger_entries').select('id').execute());
    expect(left).toHaveLength(0);
  });
});
