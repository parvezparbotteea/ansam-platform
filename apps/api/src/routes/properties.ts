import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { Tx } from '../db/pool.js';
import type { MembershipRole } from '../db/types.js';
import { clientIp, HttpError, parse, requireTenant, tenantTx, type AuthMembership } from '../http.js';
import { applyImport, buildTemplate, planImport } from '../import/units-import.js';

const EDITORS: MembershipRole[] = ['manager_admin', 'property_officer'];
export const UNIT_TYPES = ['apartment', 'villa', 'shop', 'office', 'parking', 'storage', 'plot', 'other'] as const;

const id = z.string().uuid();
const pParams = z.object({ id });
const optText = (max: number) => z.string().trim().max(max).nullable().optional();
export const unitRef = z.string().trim().min(1).max(20).regex(/^[A-Za-z0-9][A-Za-z0-9 ._/-]*$/, 'unit_ref_format');
const keyCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,12}$/, 'key_code_format');

const propertyFields = z.object({
  name: z.string().trim().min(2).max(160),
  kind: z.enum(['copropriete', 'association_fonciere', 'single_owner']).optional(),
  address: optText(400),
  district: optText(80),
  yearStartMonth: z.coerce.number().int().min(1).max(12).optional(),
  bankName: optText(120),
  bankAccountName: optText(160),
  bankAccountNumber: optText(60),
  juiceNumber: optText(40),
  reglementReference: optText(400),
  insuranceDetails: optText(1000),
  emergencyContacts: optText(1000),
  notes: optText(2000),
});

function propertyColumns(b: Partial<z.infer<typeof propertyFields>>) {
  const map: Record<string, unknown> = {};
  const set = (col: string, v: unknown) => { if (v !== undefined) map[col] = v === '' ? null : v; };
  set('name', b.name); set('kind', b.kind); set('address', b.address); set('district', b.district);
  set('year_start_month', b.yearStartMonth); set('bank_name', b.bankName); set('bank_account_name', b.bankAccountName);
  set('bank_account_number', b.bankAccountNumber); set('juice_number', b.juiceNumber);
  set('reglement_reference', b.reglementReference); set('insurance_details', b.insuranceDetails);
  set('emergency_contacts', b.emergencyContacts); set('notes', b.notes);
  return map;
}

/** Property must exist in the tenant (RLS) and be within the staff member's assigned properties. */
export async function loadProperty(trx: Tx, membership: AuthMembership, propertyId: string) {
  const p = await trx.selectFrom('properties').selectAll().where('id', '=', propertyId).executeTakeFirst();
  if (!p) throw new HttpError(404, 'not_found');
  if (!membership.allProperties) {
    const ok = await trx.selectFrom('membership_properties').select('property_id')
      .where('membership_id', '=', membership.id).where('property_id', '=', propertyId).executeTakeFirst();
    if (!ok) throw new HttpError(404, 'not_found');
  }
  return p;
}

/** Sum of tantièmes of active units per key, compared with the declared total (PRO-03). */
export async function keyTotals(trx: Tx, propertyId: string) {
  const rows = await trx.selectFrom('apportionment_keys as k')
    .leftJoin('unit_shares as s', 's.key_id', 'k.id')
    .leftJoin('units as u', (j) => j.onRef('u.id', '=', 's.unit_id').on('u.status', '=', 'active'))
    .select([
      'k.id', 'k.code', 'k.name', 'k.declared_total', 'k.is_general', 'k.status',
      sql<number>`coalesce(sum(case when u.id is not null then s.shares end), 0)::int`.as('allocated'),
      sql<number>`count(u.id)::int`.as('units_count'),
    ])
    .where('k.property_id', '=', propertyId)
    .groupBy('k.id')
    .orderBy('k.is_general', 'desc').orderBy('k.code')
    .execute();
  return rows.map((r) => ({
    id: r.id, code: r.code, name: r.name, declaredTotal: r.declared_total, isGeneral: r.is_general,
    status: r.status, allocated: r.allocated, unitsCount: r.units_count, balanced: r.allocated === r.declared_total,
  }));
}

export async function propertyRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- properties
  app.get('/api/t/properties', async (req) => {
    const a = requireTenant(req);
    return tenantTx(a, (trx) => {
      let q = trx.selectFrom('properties as p')
        .select([
          'p.id', 'p.name', 'p.code', 'p.kind', 'p.address', 'p.district', 'p.status', 'p.created_at',
          (eb) => eb.selectFrom('units as u').select(sql<number>`count(*)::int`.as('n'))
            .whereRef('u.property_id', '=', 'p.id').where('u.status', '=', 'active').as('units_count'),
          (eb) => eb.selectFrom('buildings as b').select(sql<number>`count(*)::int`.as('n'))
            .whereRef('b.property_id', '=', 'p.id').as('buildings_count'),
        ])
        .orderBy('p.status').orderBy('p.name');
      if (!a.membership.allProperties) {
        q = q.where('p.id', 'in', trx.selectFrom('membership_properties').select('property_id').where('membership_id', '=', a.membership.id));
      }
      return q.execute();
    });
  });

  app.post('/api/t/properties', async (req) => {
    const a = requireTenant(req, EDITORS);
    const body = parse(propertyFields.extend({
      code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,12}$/, 'code_format'),
      generalKeyTotal: z.coerce.number().int().min(1).max(10_000_000).optional(),
    }), req.body);
    return tenantTx(a, async (trx) => {
      const dup = await trx.selectFrom('properties').select('id').where('code', '=', body.code).executeTakeFirst();
      if (dup) throw new HttpError(409, 'code_taken');
      const p = await trx.insertInto('properties')
        .values({ tenant_id: a.tenantId, code: body.code, ...(propertyColumns(body) as { name: string }) })
        .returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('apportionment_keys').values({
        tenant_id: a.tenantId, property_id: p.id, code: 'GEN', name: 'Charges générales',
        declared_total: body.generalKeyTotal ?? 10000, is_general: true,
      }).execute();
      // A staff member limited to some properties keeps access to the property they create.
      if (!a.membership.allProperties) {
        await trx.insertInto('membership_properties').values({ tenant_id: a.tenantId, membership_id: a.membership.id, property_id: p.id }).execute();
      }
      await audit(trx, { action: 'property.created', tenantId: a.tenantId, userId: a.user.id, entityType: 'property', entityId: p.id, ip: clientIp(req), details: { name: body.name, code: body.code } });
      return p;
    });
  });

  app.get('/api/t/properties/:id', async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(pParams, req.params);
    return tenantTx(a, async (trx) => {
      const p = await loadProperty(trx, a.membership, pid);
      const keys = await keyTotals(trx, pid);
      const counts = await trx.selectFrom('units').select([
        sql<number>`count(*) filter (where status = 'active')::int`.as('units'),
        sql<number>`count(*) filter (where status = 'active' and attached_to_unit_id is null)::int`.as('main_units'),
      ]).where('property_id', '=', pid).executeTakeFirstOrThrow();
      const buildings = await trx.selectFrom('buildings').select(sql<number>`count(*)::int`.as('n')).where('property_id', '=', pid).executeTakeFirstOrThrow();
      return {
        property: {
          id: p.id, code: p.code, name: p.name, kind: p.kind, address: p.address, district: p.district, status: p.status,
          yearStartMonth: p.year_start_month, bankName: p.bank_name, bankAccountName: p.bank_account_name,
          bankAccountNumber: p.bank_account_number, juiceNumber: p.juice_number, reglementReference: p.reglement_reference,
          insuranceDetails: p.insurance_details, emergencyContacts: p.emergency_contacts, notes: p.notes,
        },
        stats: { units: counts.units, mainUnits: counts.main_units, buildings: buildings.n, keysBalanced: keys.filter((k) => k.status === 'active').every((k) => k.balanced) },
        keys,
      };
    });
  });

  app.patch('/api/t/properties/:id', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid } = parse(pParams, req.params);
    const body = parse(propertyFields.partial().extend({ status: z.enum(['active', 'archived']).optional() }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const cols = propertyColumns(body);
      if (body.status) cols.status = body.status;
      if (Object.keys(cols).length) await trx.updateTable('properties').set(cols).where('id', '=', pid).execute();
      await audit(trx, { action: 'property.updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'property', entityId: pid, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- buildings
  app.get('/api/t/properties/:id/buildings', async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(pParams, req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      return trx.selectFrom('buildings as b').select([
        'b.id', 'b.name', 'b.floors', 'b.notes',
        (eb) => eb.selectFrom('units as u').select(sql<number>`count(*)::int`.as('n')).whereRef('u.building_id', '=', 'b.id').where('u.status', '=', 'active').as('units_count'),
      ]).where('b.property_id', '=', pid).orderBy('b.name').execute();
    });
  });

  const buildingBody = z.object({ name: z.string().trim().min(1).max(80), floors: z.coerce.number().int().min(0).max(200).nullable().optional(), notes: optText(500) });

  app.post('/api/t/properties/:id/buildings', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid } = parse(pParams, req.params);
    const body = parse(buildingBody, req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const dup = await trx.selectFrom('buildings').select('id').where('property_id', '=', pid).where('name', '=', body.name).executeTakeFirst();
      if (dup) throw new HttpError(409, 'building_name_taken');
      const b = await trx.insertInto('buildings').values({ tenant_id: a.tenantId, property_id: pid, name: body.name, floors: body.floors ?? null, notes: body.notes || null })
        .returning('id').executeTakeFirstOrThrow();
      await audit(trx, { action: 'building.created', tenantId: a.tenantId, userId: a.user.id, entityType: 'building', entityId: b.id, ip: clientIp(req), details: body });
      return b;
    });
  });

  app.patch('/api/t/properties/:id/buildings/:bid', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, bid } = parse(z.object({ id, bid: id }), req.params);
    const body = parse(buildingBody.partial(), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      if (body.name) {
        const dup = await trx.selectFrom('buildings').select('id').where('property_id', '=', pid).where('name', '=', body.name).where('id', '<>', bid).executeTakeFirst();
        if (dup) throw new HttpError(409, 'building_name_taken');
      }
      const r = await trx.updateTable('buildings').set({
        ...(body.name ? { name: body.name } : {}),
        ...(body.floors !== undefined ? { floors: body.floors } : {}),
        ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
      }).where('id', '=', bid).where('property_id', '=', pid).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw new HttpError(404, 'not_found');
      await audit(trx, { action: 'building.updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'building', entityId: bid, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  app.delete('/api/t/properties/:id/buildings/:bid', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, bid } = parse(z.object({ id, bid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const used = await trx.selectFrom('units').select('id').where('building_id', '=', bid).executeTakeFirst();
      if (used) throw new HttpError(409, 'building_has_units');
      const r = await trx.deleteFrom('buildings').where('id', '=', bid).where('property_id', '=', pid).executeTakeFirst();
      if (Number(r.numDeletedRows) === 0) throw new HttpError(404, 'not_found');
      await audit(trx, { action: 'building.deleted', tenantId: a.tenantId, userId: a.user.id, entityType: 'building', entityId: bid, ip: clientIp(req) });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- units
  app.get('/api/t/properties/:id/units', async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(pParams, req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const units = await trx.selectFrom('units as u')
        .leftJoin('buildings as b', 'b.id', 'u.building_id')
        .leftJoin('units as parent', 'parent.id', 'u.attached_to_unit_id')
        .select(['u.id', 'u.ref', 'u.unit_type', 'u.floor', 'u.area_m2', 'u.built', 'u.status', 'u.notes',
          'u.building_id', 'b.name as building_name', 'u.attached_to_unit_id', 'parent.ref as attached_to_ref'])
        .where('u.property_id', '=', pid)
        .orderBy('u.status').orderBy(sql`b.name nulls first`).orderBy(sql`u.ref collate "C"`)
        .execute();
      const shares = await trx.selectFrom('unit_shares as s').innerJoin('units as u', 'u.id', 's.unit_id')
        .select(['s.unit_id', 's.key_id', 's.shares']).where('u.property_id', '=', pid).execute();
      const byUnit = new Map<string, Record<string, number>>();
      for (const s of shares) {
        const m = byUnit.get(s.unit_id) ?? {};
        m[s.key_id] = s.shares;
        byUnit.set(s.unit_id, m);
      }
      return units.map((u) => ({ ...u, area_m2: u.area_m2 === null ? null : Number(u.area_m2), shares: byUnit.get(u.id) ?? {} }));
    });
  });

  const unitBody = z.object({
    ref: unitRef,
    unitType: z.enum(UNIT_TYPES),
    buildingId: id.nullable().optional(),
    floor: optText(20),
    areaM2: z.coerce.number().min(0).max(1_000_000).nullable().optional(),
    built: z.boolean().optional(),
    attachedToUnitId: id.nullable().optional(),
    notes: optText(1000),
    shares: z.record(id, z.coerce.number().int().min(0).max(10_000_000).nullable()).optional(),
  });

  async function checkUnitRefs(trx: Tx, pid: string, unitId: string | null, body: Partial<z.infer<typeof unitBody>>) {
    if (body.ref) {
      const q = trx.selectFrom('units').select('id').where('property_id', '=', pid).where(sql`lower(ref)`, '=', body.ref.toLowerCase());
      const dup = await (unitId ? q.where('id', '<>', unitId) : q).executeTakeFirst();
      if (dup) throw new HttpError(409, 'unit_ref_taken');
    }
    if (body.buildingId) {
      const b = await trx.selectFrom('buildings').select('id').where('id', '=', body.buildingId).where('property_id', '=', pid).executeTakeFirst();
      if (!b) throw new HttpError(400, 'invalid_building');
    }
    if (body.attachedToUnitId) {
      if (body.attachedToUnitId === unitId) throw new HttpError(400, 'invalid_attached_unit');
      const parent = await trx.selectFrom('units').select(['id', 'attached_to_unit_id']).where('id', '=', body.attachedToUnitId).where('property_id', '=', pid).executeTakeFirst();
      if (!parent || parent.attached_to_unit_id) throw new HttpError(400, 'invalid_attached_unit');
    }
  }

  async function saveShares(trx: Tx, tenantId: string, pid: string, unitId: string, shares: Record<string, number | null>) {
    const keyIds = Object.keys(shares);
    if (!keyIds.length) return;
    const keys = await trx.selectFrom('apportionment_keys').select('id').where('property_id', '=', pid).where('id', 'in', keyIds).execute();
    if (keys.length !== keyIds.length) throw new HttpError(400, 'invalid_key');
    for (const [keyId, value] of Object.entries(shares)) {
      if (value === null) {
        await trx.deleteFrom('unit_shares').where('key_id', '=', keyId).where('unit_id', '=', unitId).execute();
      } else {
        await trx.insertInto('unit_shares').values({ tenant_id: tenantId, key_id: keyId, unit_id: unitId, shares: value })
          .onConflict((oc) => oc.columns(['key_id', 'unit_id']).doUpdateSet({ shares: value })).execute();
      }
    }
  }

  app.post('/api/t/properties/:id/units', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid } = parse(pParams, req.params);
    const body = parse(unitBody, req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await checkUnitRefs(trx, pid, null, body);
      const u = await trx.insertInto('units').values({
        tenant_id: a.tenantId, property_id: pid, ref: body.ref, unit_type: body.unitType, building_id: body.buildingId ?? null,
        floor: body.floor || null, area_m2: body.areaM2 ?? null, built: body.built ?? body.unitType !== 'plot',
        attached_to_unit_id: body.attachedToUnitId ?? null, notes: body.notes || null,
      }).returning('id').executeTakeFirstOrThrow();
      if (body.shares) await saveShares(trx, a.tenantId, pid, u.id, body.shares);
      await audit(trx, { action: 'unit.created', tenantId: a.tenantId, userId: a.user.id, entityType: 'unit', entityId: u.id, ip: clientIp(req), details: body });
      return u;
    });
  });

  app.patch('/api/t/properties/:id/units/:uid', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, uid } = parse(z.object({ id, uid: id }), req.params);
    const body = parse(unitBody.partial().extend({ status: z.enum(['active', 'archived']).optional() }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const before = await trx.selectFrom('units').selectAll().where('id', '=', uid).where('property_id', '=', pid).executeTakeFirst();
      if (!before) throw new HttpError(404, 'not_found');
      await checkUnitRefs(trx, pid, uid, body);
      if (body.attachedToUnitId) {
        const children = await trx.selectFrom('units').select('id').where('attached_to_unit_id', '=', uid).executeTakeFirst();
        if (children) throw new HttpError(400, 'unit_has_attached_units');
      }
      const changes = {
        ...(body.ref ? { ref: body.ref } : {}),
        ...(body.unitType ? { unit_type: body.unitType } : {}),
        ...(body.buildingId !== undefined ? { building_id: body.buildingId } : {}),
        ...(body.floor !== undefined ? { floor: body.floor || null } : {}),
        ...(body.areaM2 !== undefined ? { area_m2: body.areaM2 } : {}),
        ...(body.built !== undefined ? { built: body.built } : {}),
        ...(body.attachedToUnitId !== undefined ? { attached_to_unit_id: body.attachedToUnitId } : {}),
        ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
        ...(body.status ? { status: body.status } : {}),
      };
      if (Object.keys(changes).length) await trx.updateTable('units').set(changes).where('id', '=', uid).execute();
      if (body.shares) await saveShares(trx, a.tenantId, pid, uid, body.shares);
      await audit(trx, {
        action: 'unit.updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'unit', entityId: uid, ip: clientIp(req),
        details: { before: { ref: before.ref, unit_type: before.unit_type, status: before.status }, changes: body },
      });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- apportionment keys
  app.get('/api/t/properties/:id/keys', async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(pParams, req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      return keyTotals(trx, pid);
    });
  });

  const keyBody = z.object({ code: keyCode, name: z.string().trim().min(2).max(120), declaredTotal: z.coerce.number().int().min(1).max(10_000_000) });

  app.post('/api/t/properties/:id/keys', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid } = parse(pParams, req.params);
    const body = parse(keyBody, req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const dup = await trx.selectFrom('apportionment_keys').select('id').where('property_id', '=', pid).where('code', '=', body.code).executeTakeFirst();
      if (dup) throw new HttpError(409, 'key_code_taken');
      const k = await trx.insertInto('apportionment_keys').values({ tenant_id: a.tenantId, property_id: pid, code: body.code, name: body.name, declared_total: body.declaredTotal })
        .returning('id').executeTakeFirstOrThrow();
      await audit(trx, { action: 'key.created', tenantId: a.tenantId, userId: a.user.id, entityType: 'apportionment_key', entityId: k.id, ip: clientIp(req), details: body });
      return k;
    });
  });

  app.patch('/api/t/properties/:id/keys/:kid', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, kid } = parse(z.object({ id, kid: id }), req.params);
    const body = parse(keyBody.omit({ code: true }).partial().extend({ status: z.enum(['active', 'archived']).optional() }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const k = await trx.selectFrom('apportionment_keys').selectAll().where('id', '=', kid).where('property_id', '=', pid).executeTakeFirst();
      if (!k) throw new HttpError(404, 'not_found');
      if (k.is_general && body.status === 'archived') throw new HttpError(400, 'cannot_archive_general_key');
      await trx.updateTable('apportionment_keys').set({
        ...(body.name ? { name: body.name } : {}),
        ...(body.declaredTotal ? { declared_total: body.declaredTotal } : {}),
        ...(body.status ? { status: body.status } : {}),
      }).where('id', '=', kid).execute();
      await audit(trx, { action: 'key.updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'apportionment_key', entityId: kid, ip: clientIp(req), details: { before: { name: k.name, declared_total: k.declared_total }, changes: body } });
      return { ok: true };
    });
  });

  // all the shares of one key at once (a special key: lifts of one building, parking, ...)
  app.get('/api/t/properties/:id/keys/:kid/shares', async (req) => {
    const a = requireTenant(req);
    const { id: pid, kid } = parse(z.object({ id, kid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const k = await trx.selectFrom('apportionment_keys').select('id').where('id', '=', kid).where('property_id', '=', pid).executeTakeFirst();
      if (!k) throw new HttpError(404, 'not_found');
      const rows = await trx.selectFrom('unit_shares').select(['unit_id', 'shares']).where('key_id', '=', kid).execute();
      return Object.fromEntries(rows.map((r) => [r.unit_id, r.shares]));
    });
  });

  app.put('/api/t/properties/:id/keys/:kid/shares', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, kid } = parse(z.object({ id, kid: id }), req.params);
    const body = parse(z.object({
      shares: z.record(id, z.coerce.number().int().min(0).max(10_000_000)),
      declaredTotal: z.coerce.number().int().min(1).max(10_000_000).optional(),
    }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const k = await trx.selectFrom('apportionment_keys').selectAll().where('id', '=', kid).where('property_id', '=', pid).executeTakeFirst();
      if (!k) throw new HttpError(404, 'not_found');
      const unitIds = Object.keys(body.shares);
      if (unitIds.length) {
        const found = await trx.selectFrom('units').select('id').where('property_id', '=', pid).where('id', 'in', unitIds).execute();
        if (found.length !== unitIds.length) throw new HttpError(400, 'invalid_unit');
      }
      // a unit left out (or at 0) does not take part in this key
      await trx.deleteFrom('unit_shares').where('key_id', '=', kid).execute();
      const values = Object.entries(body.shares).filter(([, s]) => s > 0)
        .map(([unitId, shares]) => ({ tenant_id: a.tenantId, key_id: kid, unit_id: unitId, shares }));
      if (values.length) await trx.insertInto('unit_shares').values(values).execute();
      if (body.declaredTotal) await trx.updateTable('apportionment_keys').set({ declared_total: body.declaredTotal }).where('id', '=', kid).execute();
      await audit(trx, {
        action: 'key.shares_set', tenantId: a.tenantId, userId: a.user.id, entityType: 'apportionment_key', entityId: kid, ip: clientIp(req),
        details: { code: k.code, units: values.length, total: values.reduce((s, v) => s + v.shares, 0), declaredTotal: body.declaredTotal ?? k.declared_total },
      });
      return { units: values.length, total: values.reduce((s, v) => s + v.shares, 0) };
    });
  });

  // ---------------------------------------------------------------- Excel import (PRO-12)
  app.get('/api/t/import-template', async (req, reply) => {
    requireTenant(req);
    const buffer = await buildTemplate();
    reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('content-disposition', 'attachment; filename="units-import-template.xlsx"');
    return reply.send(buffer);
  });

  app.post('/api/t/properties/:id/import', { bodyLimit: 8_000_000 }, async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid } = parse(pParams, req.params);
    const body = parse(z.object({ fileBase64: z.string().min(10), commit: z.boolean().default(false), openingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), req.body);
    const buffer = Buffer.from(body.fileBase64, 'base64');
    if (buffer.length > 5_000_000) throw new HttpError(413, 'file_too_large');
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const plan = await planImport(trx, pid, buffer);
      if (!body.commit || plan.errors.length > 0) return { committed: false, ...plan.report };
      await applyImport(trx, a.tenantId, pid, plan, { openingDate: body.openingDate ?? new Date().toISOString().slice(0, 10), userId: a.user.id });
      await audit(trx, { action: 'units.imported', tenantId: a.tenantId, userId: a.user.id, entityType: 'property', entityId: pid, ip: clientIp(req), details: plan.report.summary });
      return { committed: true, ...plan.report };
    });
  });
}
