import ExcelJS from 'exceljs';
import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import { withScope } from '../src/db/pool.js';
import { Client, getApp, newTenant } from './helpers.js';

type T = Awaited<ReturnType<typeof newTenant>>;
let x: T; // main manager
let y: T; // another manager (isolation)
let propId = '';
let genKey = '';

async function workbook(units: (string | number | null)[][], keys?: (string | number)[][]) {
  const wb = new ExcelJS.Workbook();
  if (keys) {
    const k = wb.addWorksheet('Keys');
    k.addRow(['Code', 'Name', 'Declared total', 'General (Y/N)']);
    keys.forEach((r) => k.addRow(r));
  }
  const u = wb.addWorksheet('Units');
  units.forEach((r) => u.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
}

beforeAll(async () => {
  x = await newTenant('Props Manager X');
  y = await newTenant('Props Manager Y');
  const p = await x.admin.post('/api/t/properties', { name: 'Palm Plaza', code: 'PALM', generalKeyTotal: 1000, bankName: 'MCB', bankAccountNumber: '000123' });
  expect(p.status).toBe(200);
  propId = p.body.id;
  const detail = await x.admin.get(`/api/t/properties/${propId}`);
  genKey = detail.body.keys.find((k: any) => k.isGeneral).id;
});

describe('property file and units (PRO-01/02/03)', () => {
  it('creates the general key with the declared total', async () => {
    const d = await x.admin.get(`/api/t/properties/${propId}`);
    expect(d.body.property.bankName).toBe('MCB');
    expect(d.body.keys).toEqual([expect.objectContaining({ code: 'GEN', declaredTotal: 1000, allocated: 0, balanced: false })]);
  });

  it('tracks whether tantièmes add up to the declared total', async () => {
    const b = await x.admin.post(`/api/t/properties/${propId}/buildings`, { name: 'Tower', floors: 8 });
    expect(b.status).toBe(200);
    const u1 = await x.admin.post(`/api/t/properties/${propId}/units`, { ref: 'T-101', unitType: 'apartment', buildingId: b.body.id, floor: '1', areaM2: 80, shares: { [genKey]: 600 } });
    expect(u1.status).toBe(200);
    let keys = (await x.admin.get(`/api/t/properties/${propId}/keys`)).body;
    expect(keys[0]).toMatchObject({ allocated: 600, balanced: false });
    const u2 = await x.admin.post(`/api/t/properties/${propId}/units`, { ref: 'T-102', unitType: 'apartment', buildingId: b.body.id, shares: { [genKey]: 400 } });
    expect(u2.status).toBe(200);
    keys = (await x.admin.get(`/api/t/properties/${propId}/keys`)).body;
    expect(keys[0]).toMatchObject({ allocated: 1000, balanced: true, unitsCount: 2 });
    // archiving a unit takes its tantièmes out of the total
    await x.admin.patch(`/api/t/properties/${propId}/units/${u2.body.id}`, { status: 'archived' });
    keys = (await x.admin.get(`/api/t/properties/${propId}/keys`)).body;
    expect(keys[0]).toMatchObject({ allocated: 600, balanced: false });
    await x.admin.patch(`/api/t/properties/${propId}/units/${u2.body.id}`, { status: 'active' });
  });

  it('refuses duplicate references and bad attachments', async () => {
    expect((await x.admin.post(`/api/t/properties/${propId}/units`, { ref: 't-101', unitType: 'apartment' })).status).toBe(409);
    const units = (await x.admin.get(`/api/t/properties/${propId}/units`)).body;
    const t101 = units.find((u: any) => u.ref === 'T-101');
    const park = await x.admin.post(`/api/t/properties/${propId}/units`, { ref: 'P-1', unitType: 'parking', attachedToUnitId: t101.id });
    expect(park.status).toBe(200);
    // cannot attach to a unit that is itself attached
    expect((await x.admin.post(`/api/t/properties/${propId}/units`, { ref: 'P-2', unitType: 'parking', attachedToUnitId: park.body.id })).status).toBe(400);
    // a unit of another property cannot be used
    const other = await x.admin.post('/api/t/properties', { name: 'Other', code: 'OTH' });
    const ou = await x.admin.post(`/api/t/properties/${other.body.id}/units`, { ref: 'O-1', unitType: 'villa' });
    expect((await x.admin.post(`/api/t/properties/${propId}/units`, { ref: 'P-3', unitType: 'parking', attachedToUnitId: ou.body.id })).status).toBe(400);
  });

  it('cannot archive the general key', async () => {
    expect((await x.admin.patch(`/api/t/properties/${propId}/keys/${genKey}`, { status: 'archived' })).status).toBe(400);
  });
});

describe('Excel import (PRO-12)', () => {
  let importProp = '';
  beforeAll(async () => {
    const p = await x.admin.post('/api/t/properties', { name: 'Morning Sun', code: 'MSUN' });
    importProp = p.body.id;
  });

  it('the downloadable template imports cleanly', async () => {
    const app = await getApp();
    const res = await app.inject({ method: 'GET', url: '/api/t/import-template', headers: { cookie: x.admin.cookie } });
    expect(res.statusCode).toBe(200);
    const fileBase64 = Buffer.from(res.rawPayload).toString('base64');
    const preview = await x.admin.post(`/api/t/properties/${importProp}/import`, { fileBase64 });
    expect(preview.body.committed).toBe(false);
    expect(preview.body.errors).toEqual([]);
    expect(preview.body.summary).toMatchObject({ unitsCreated: 3, buildingsCreated: 1, keysCreated: 1, keysUpdated: 1, sharesSet: 5 });
    // preview wrote nothing
    expect((await x.admin.get(`/api/t/properties/${importProp}/units`)).body).toHaveLength(0);

    const done = await x.admin.post(`/api/t/properties/${importProp}/import`, { fileBase64, commit: true });
    expect(done.body.committed).toBe(true);
    const units = (await x.admin.get(`/api/t/properties/${importProp}/units`)).body;
    expect(units.map((u: any) => u.ref).sort()).toEqual(['A-101', 'A-102', 'P-01']);
    expect(units.find((u: any) => u.ref === 'P-01').attached_to_ref).toBe('A-101');
    const keys = (await x.admin.get(`/api/t/properties/${importProp}/keys`)).body;
    expect(keys.every((k: any) => k.balanced)).toBe(true);

    // importing again updates, never duplicates
    const again = await x.admin.post(`/api/t/properties/${importProp}/import`, { fileBase64 });
    expect(again.body.summary).toMatchObject({ unitsCreated: 0, unitsUpdated: 3, buildingsCreated: 0, keysCreated: 0 });
  });

  it('reports anomalies with row numbers and writes nothing', async () => {
    const p = await x.admin.post('/api/t/properties', { name: 'Bad File', code: 'BAD' });
    const fileBase64 = await workbook([
      ['Building', 'Unit', 'Type', 'Area m2', 'GEN', 'LIFT'],
      ['A', 'A1', 'apartment', 50, 500, ''],
      ['A', 'A1', 'apartment', 50, 500, ''],
      ['A', 'A2', 'castle', 'big', -5, ''],
    ]);
    const r = await x.admin.post(`/api/t/properties/${p.body.id}/import`, { fileBase64, commit: true });
    expect(r.body.committed).toBe(false);
    const codes = r.body.errors.map((e: any) => `${e.code}@${e.row}`);
    expect(codes).toEqual(expect.arrayContaining(['unknown_key@1', 'duplicate_ref@3', 'invalid_type@4', 'invalid_area@4', 'invalid_shares@4']));
    expect((await x.admin.get(`/api/t/properties/${p.body.id}/units`)).body).toHaveLength(0);
  });

  it('warns when a key does not balance', async () => {
    const p = await x.admin.post('/api/t/properties', { name: 'Unbalanced', code: 'UNB' });
    const fileBase64 = await workbook([['Unit', 'GEN'], ['U1', 3000], ['U2', 3000]], [['GEN', 'Générales', 10000, 'Y']]);
    const r = await x.admin.post(`/api/t/properties/${p.body.id}/import`, { fileBase64 });
    expect(r.body.errors).toEqual([]);
    expect(r.body.warnings.map((w: any) => w.code)).toContain('key_not_balanced');
    expect(r.body.keyTotals).toEqual([{ code: 'GEN', declaredTotal: 10000, allocated: 6000, balanced: false }]);
  });

  it('loads opening balances once, on main units only (pilot take-over)', async () => {
    const p = (await x.admin.post('/api/t/properties', { name: 'Opening', code: 'OPN' })).body.id;
    const bad = await workbook([['Unit', 'Attached to', 'GEN', 'Opening balance'], ['O-1', '', 600, '1,500.50'], ['O-2', '', 400, '-200'], ['OP-1', 'O-1', '', '50'], ['O-3', '', '', 'abc']]);
    const r1 = await x.admin.post(`/api/t/properties/${p}/import`, { fileBase64: bad });
    expect(r1.body.errors.map((e: any) => e.code).sort()).toEqual(['invalid_opening', 'opening_on_attached_unit']);
    const good = await workbook([['Unit', 'GEN', 'Opening balance'], ['O-1', 600, '1,500.50'], ['O-2', 400, '-200']]);
    const r2 = await x.admin.post(`/api/t/properties/${p}/import`, { fileBase64: good, commit: true, openingDate: '2026-12-31' });
    expect(r2.body.summary).toMatchObject({ openingBalances: 2, openingTotalCents: 1_300_50 });
    const acc = (await x.admin.get(`/api/t/properties/${p}/accounts`)).body;
    expect(acc.map((a: any) => [a.ref, a.balance_cents])).toEqual([['O-1', 1_500_50], ['O-2', -200_00]]);
    const again = await x.admin.post(`/api/t/properties/${p}/import`, { fileBase64: good, commit: true });
    expect(again.body.warnings.filter((w: any) => w.code === 'opening_exists')).toHaveLength(2);
    expect((await x.admin.get(`/api/t/properties/${p}/accounts`)).body[0].balance_cents).toBe(1_500_50);
  });

  it('rejects a file that is not Excel', async () => {
    const r = await x.admin.post(`/api/t/properties/${importProp}/import`, { fileBase64: Buffer.from('hello world, not excel').toString('base64') });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('invalid_excel_file');
  });
});

describe('staff limited to some properties', () => {
  it('only sees and edits the properties assigned to them', async () => {
    const app = await getApp();
    const add = await x.admin.post('/api/t/staff', { email: 'scoped.officer@test.local', fullName: 'Scoped Officer', role: 'property_officer' });
    const staff = (await x.admin.get('/api/t/staff')).body;
    const m = staff.find((s: any) => s.email === 'scoped.officer@test.local');
    expect((await x.admin.call('PUT', `/api/t/staff/${m.id}/properties`, { allProperties: false, propertyIds: [propId] })).status).toBe(200);
    const officer = new Client(app);
    await officer.setupFromLink(add.body.setupLink);

    const list = (await officer.get('/api/t/properties')).body;
    expect(list.map((p: any) => p.id)).toEqual([propId]);
    const others = (await x.admin.get('/api/t/properties')).body.filter((p: any) => p.id !== propId);
    expect(others.length).toBeGreaterThan(0);
    for (const p of others) {
      expect((await officer.get(`/api/t/properties/${p.id}`)).status).toBe(404);
      expect((await officer.get(`/api/t/properties/${p.id}/units`)).status).toBe(404);
      expect((await officer.post(`/api/t/properties/${p.id}/units`, { ref: 'Z-1', unitType: 'shop' })).status).toBe(404);
    }
    // a property they create stays visible to them
    const mine = await officer.post('/api/t/properties', { name: 'Officer Created', code: 'OFC' });
    expect((await officer.get(`/api/t/properties/${mine.body.id}`)).status).toBe(200);
    // an admin cannot be limited
    const adminRow = staff.find((s: any) => s.role === 'manager_admin');
    expect((await x.admin.call('PUT', `/api/t/staff/${adminRow.id}/properties`, { allProperties: false, propertyIds: [] })).status).toBe(400);
  });
});

describe('isolation of units and keys between managers', () => {
  it('another manager cannot read or change units, keys or buildings', async () => {
    expect((await y.admin.get(`/api/t/properties/${propId}/units`)).status).toBe(404);
    expect((await y.admin.get(`/api/t/properties/${propId}/keys`)).status).toBe(404);
    expect((await y.admin.post(`/api/t/properties/${propId}/units`, { ref: 'H-1', unitType: 'villa' })).status).toBe(404);
    expect((await y.admin.post(`/api/t/properties/${propId}/import`, { fileBase64: await workbook([['Unit'], ['H-1']]) })).status).toBe(404);
    const rows = await withScope({ tenantId: y.tenantId }, async (trx) => ({
      units: await trx.selectFrom('units').select('id').where('property_id', '=', propId).execute(),
      shares: await trx.selectFrom('unit_shares').select('unit_id').execute(),
      keys: await trx.selectFrom('apportionment_keys').select('id').where('property_id', '=', propId).execute(),
    }));
    expect(rows).toEqual({ units: [], shares: [], keys: [] });
  });
});

describe('billing and shared logins', () => {
  it('counts active units, not parking/store rooms attached to a unit', async () => {
    const usage = await withScope({ operator: true }, (trx) =>
      sql<{ units_count: number }>`select units_count from operator_tenant_usage() where tenant_id = ${x.tenantId}::uuid`.execute(trx));
    const counted = await withScope({ tenantId: x.tenantId }, (trx) => trx.selectFrom('units as u').innerJoin('properties as p', 'p.id', 'u.property_id')
      .select(sql<number>`count(*)::int`.as('n')).where('u.status', '=', 'active').where('u.attached_to_unit_id', 'is', null).where('p.status', '=', 'active').executeTakeFirstOrThrow());
    expect(usage.rows[0]!.units_count).toBe(counted.n);
    const all = await withScope({ tenantId: x.tenantId }, (trx) => trx.selectFrom('units').select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow());
    expect(all.n).toBeGreaterThan(counted.n); // P-1 and P-01 are attached parkings
  });

  it('a manager cannot reset a login shared with another manager', async () => {
    // Y adds X's admin as staff: the login is now shared
    const add = await y.admin.post('/api/t/staff', { email: x.email, fullName: 'Shared Person', role: 'read_only' });
    expect(add.status).toBe(200);
    expect(add.body.setupLink).toBeNull();
    expect(add.body.existingUser).toBe(true);
    const staff = (await y.admin.get('/api/t/staff')).body;
    const shared = staff.find((s: any) => s.email === x.email);
    const r = await y.admin.post(`/api/t/staff/${shared.id}/reset-access`);
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('shared_login_contact_support');
  });
});
