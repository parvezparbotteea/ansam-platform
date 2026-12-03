import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../audit.js';
import { config } from '../config.js';
import type { Tx } from '../db/pool.js';
import type { MembershipRole } from '../db/types.js';
import { queueEmail } from '../email.js';
import { clientIp, HttpError, parse, requireTenant, tenantTx } from '../http.js';
import { invitationEmail } from '../messages.js';
import { randomToken, sha256 } from '../security/crypto.js';
import { loadProperty } from './properties.js';

const EDITORS: MembershipRole[] = ['manager_admin', 'property_officer'];
export const INVITE_DAYS = 14;
const id = z.string().uuid();
const optText = (max: number) => z.string().trim().max(max).nullable().optional();

export const residentFields = z.object({
  fullName: z.string().trim().min(2).max(160),
  email: z.string().trim().toLowerCase().email().nullable().optional().or(z.literal('').transform(() => null)),
  phone: optText(40),
  relation: z.enum(['owner', 'tenant']).optional(),
  ownerKind: z.enum(['individual', 'company']).optional(),
  country: optText(80),
  language: z.enum(['en', 'fr']).optional(),
  postalAddress: optText(400),
});

export type ResidentStatus = 'no_email' | 'not_invited' | 'invited' | 'expired' | 'registered';

export function residentStatus(r: { email: string | null; user_id: string | null; invite_sent_at: Date | null; invite_expires_at: Date | null }): ResidentStatus {
  if (r.user_id) return 'registered';
  if (!r.email) return 'no_email';
  if (!r.invite_sent_at) return 'not_invited';
  if (!r.invite_expires_at || r.invite_expires_at < new Date()) return 'expired';
  return 'invited';
}

/** Remove a resident's login link; disable the resident membership when no unit is left. */
export async function unlinkLogin(trx: Tx, tenantId: string, residentId: string, userId: string) {
  await trx.updateTable('unit_residents').set({ user_id: null, registered_at: null, invite_token_hash: null })
    .where('id', '=', residentId).execute();
  const left = await trx.selectFrom('unit_residents').select('id')
    .where('user_id', '=', userId).where('status', '=', 'active').executeTakeFirst();
  if (!left) {
    await trx.updateTable('memberships').set({ status: 'disabled' })
      .where('tenant_id', '=', tenantId).where('user_id', '=', userId).where('role', '=', 'resident').execute();
    await trx.updateTable('sessions').set({ tenant_id: null }).where('user_id', '=', userId).where('tenant_id', '=', tenantId).execute();
  }
}

export async function residentRoutes(app: FastifyInstance) {
  app.get('/api/t/properties/:id/residents', async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const rows = await trx.selectFrom('units as u')
        .leftJoin('buildings as b', 'b.id', 'u.building_id')
        .leftJoin('unit_residents as r', (j) => j.onRef('r.unit_id', '=', 'u.id').on('r.status', '=', 'active'))
        .select([
          'u.id as unit_id', 'u.ref', 'u.unit_type', 'b.name as building_name', 'u.attached_to_unit_id',
          'r.id as resident_id', 'r.full_name', 'r.email', 'r.phone', 'r.relation', 'r.owner_kind', 'r.country', 'r.language',
          'r.postal_address', 'r.user_id', 'r.invite_sent_at', 'r.invite_expires_at', 'r.registered_at',
        ])
        .where('u.property_id', '=', pid).where('u.status', '=', 'active')
        .orderBy(sql`b.name nulls first`).orderBy(sql`u.ref collate "C"`)
        .execute();
      return rows.map((r) => ({
        unitId: r.unit_id, ref: r.ref, unitType: r.unit_type, buildingName: r.building_name, attached: !!r.attached_to_unit_id,
        resident: r.resident_id ? {
          id: r.resident_id, fullName: r.full_name, email: r.email, phone: r.phone, relation: r.relation, ownerKind: r.owner_kind,
          country: r.country, language: r.language, postalAddress: r.postal_address,
          inviteSentAt: r.invite_sent_at, registeredAt: r.registered_at,
          status: residentStatus({ email: r.email, user_id: r.user_id, invite_sent_at: r.invite_sent_at, invite_expires_at: r.invite_expires_at }),
        } : null,
      }));
    });
  });

  // create or update the active resident of a unit
  app.put('/api/t/properties/:id/units/:uid/resident', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, uid } = parse(z.object({ id, uid: id }), req.params);
    const body = parse(residentFields, req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const unit = await trx.selectFrom('units').select(['id']).where('id', '=', uid).where('property_id', '=', pid).where('status', '=', 'active').executeTakeFirst();
      if (!unit) throw new HttpError(404, 'not_found');
      const current = await trx.selectFrom('unit_residents').selectAll().where('unit_id', '=', uid).where('status', '=', 'active').executeTakeFirst();
      const values = {
        full_name: body.fullName, phone: body.phone || null, country: body.country || null, postal_address: body.postalAddress || null,
        ...(body.relation ? { relation: body.relation } : {}), ...(body.ownerKind ? { owner_kind: body.ownerKind } : {}),
        ...(body.language ? { language: body.language } : {}),
      };
      if (current) {
        const newEmail = body.email ?? null;
        if (current.user_id && (newEmail ?? '').toLowerCase() !== (current.email ?? '').toLowerCase()) {
          throw new HttpError(409, 'registered_email_locked');
        }
        const emailChanged = (newEmail ?? '') !== (current.email ?? '');
        await trx.updateTable('unit_residents').set({
          ...values, email: newEmail,
          // a pending invitation sent to the old address is cancelled
          ...(emailChanged ? { invite_token_hash: null, invite_sent_at: null, invite_expires_at: null } : {}),
        }).where('id', '=', current.id).execute();
        await audit(trx, { action: 'resident.updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'resident', entityId: current.id, ip: clientIp(req), details: body });
        return { id: current.id };
      }
      const r = await trx.insertInto('unit_residents').values({ tenant_id: a.tenantId, property_id: pid, unit_id: uid, email: body.email ?? null, ...values })
        .returning('id').executeTakeFirstOrThrow();
      await audit(trx, { action: 'resident.created', tenantId: a.tenantId, userId: a.user.id, entityType: 'resident', entityId: r.id, ip: clientIp(req), details: body });
      return { id: r.id };
    });
  });

  // unit sold / tenant left: end the current resident (history kept, login access removed)
  app.post('/api/t/properties/:id/residents/:rid/end', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, rid } = parse(z.object({ id, rid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const r = await trx.selectFrom('unit_residents').selectAll().where('id', '=', rid).where('property_id', '=', pid).where('status', '=', 'active').executeTakeFirst();
      if (!r) throw new HttpError(404, 'not_found');
      if (r.user_id) await unlinkLogin(trx, a.tenantId, r.id, r.user_id);
      await trx.updateTable('unit_residents').set({ status: 'former', ended_at: new Date(), invite_token_hash: null }).where('id', '=', rid).execute();
      await audit(trx, { action: 'resident.ended', tenantId: a.tenantId, userId: a.user.id, entityType: 'resident', entityId: rid, ip: clientIp(req), details: { name: r.full_name } });
      return { ok: true };
    });
  });

  app.post('/api/t/properties/:id/residents/:rid/revoke-access', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, rid } = parse(z.object({ id, rid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const r = await trx.selectFrom('unit_residents').selectAll().where('id', '=', rid).where('property_id', '=', pid).executeTakeFirst();
      if (!r) throw new HttpError(404, 'not_found');
      if (r.user_id) await unlinkLogin(trx, a.tenantId, r.id, r.user_id);
      await trx.updateTable('unit_residents').set({ invite_token_hash: null, invite_sent_at: null, invite_expires_at: null }).where('id', '=', rid).execute();
      await audit(trx, { action: 'resident.access_revoked', tenantId: a.tenantId, userId: a.user.id, entityType: 'resident', entityId: rid, ip: clientIp(req) });
      return { ok: true };
    });
  });

  // send (or re-send) invitations: selected residents, or everyone not yet registered
  app.post('/api/t/properties/:id/residents/invite', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid } = parse(z.object({ id }), req.params);
    const body = parse(z.object({ residentIds: z.array(id).max(1000).optional(), allPending: z.boolean().optional() }), req.body);
    if (!body.residentIds?.length && !body.allPending) throw new HttpError(400, 'nothing_selected');
    return tenantTx(a, async (trx) => {
      const property = await loadProperty(trx, a.membership, pid);
      const tenant = await trx.selectFrom('tenants').select('name').where('id', '=', a.tenantId).executeTakeFirstOrThrow();
      let q = trx.selectFrom('unit_residents as r').innerJoin('units as u', 'u.id', 'r.unit_id')
        .select(['r.id', 'r.full_name', 'r.email', 'r.language', 'r.user_id', 'r.invite_sent_at', 'r.invite_expires_at', 'u.ref'])
        .where('r.property_id', '=', pid).where('r.status', '=', 'active').where('u.status', '=', 'active');
      if (body.residentIds?.length) q = q.where('r.id', 'in', body.residentIds);
      const rows = await q.execute();
      const now = Date.now();
      let sent = 0;
      const skipped: { residentId: string; reason: string }[] = [];
      for (const r of rows) {
        if (r.user_id) { skipped.push({ residentId: r.id, reason: 'already_registered' }); continue; }
        if (!r.email) { skipped.push({ residentId: r.id, reason: 'no_email' }); continue; }
        // "all pending" does not re-send a still-valid invitation sent in the last 24 hours
        if (body.allPending && r.invite_sent_at && r.invite_expires_at && r.invite_expires_at.getTime() > now && now - r.invite_sent_at.getTime() < 86_400_000) {
          skipped.push({ residentId: r.id, reason: 'recently_invited' }); continue;
        }
        const token = randomToken(24);
        await trx.updateTable('unit_residents').set({
          invite_token_hash: sha256(token), invite_sent_at: new Date(now), invite_expires_at: new Date(now + INVITE_DAYS * 86_400_000),
        }).where('id', '=', r.id).execute();
        const mail = invitationEmail(r.language, {
          name: r.full_name, managerName: tenant.name, propertyName: property.name, unitRef: r.ref,
          url: `${config.APP_ORIGIN}/register?token=${token}`, days: INVITE_DAYS,
        });
        await queueEmail(trx, { tenantId: a.tenantId, to: r.email, kind: 'resident_invitation', entityType: 'resident', entityId: r.id, ...mail });
        sent++;
      }
      await audit(trx, { action: 'resident.invitations_sent', tenantId: a.tenantId, userId: a.user.id, entityType: 'property', entityId: pid, ip: clientIp(req), details: { sent, skipped: skipped.length } });
      return { sent, skipped };
    });
  });
}
