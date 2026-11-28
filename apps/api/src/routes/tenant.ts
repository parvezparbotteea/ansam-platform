import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { MembershipRole } from '../db/types.js';
import { clientIp, HttpError, parse, requireTenant, tenantStaffCount, tenantTx } from '../http.js';
import { addMembership, findOrCreateUser, resetAccess } from './users.js';

const STAFF_ROLES = ['manager_admin', 'property_officer', 'accountant', 'read_only'] as const satisfies readonly MembershipRole[];
const ADMIN: MembershipRole[] = ['manager_admin'];
const EDITORS: MembershipRole[] = ['manager_admin', 'property_officer'];
const idParam = z.object({ id: z.string().uuid() });

export async function tenantRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- account & modules
  app.get('/api/t/account', async (req) => {
    const a = requireTenant(req);
    return tenantTx(a, async (trx) => {
      const t = await trx.selectFrom('tenants').selectAll().where('id', '=', a.tenantId).executeTakeFirstOrThrow();
      const modules = await trx.selectFrom('tenant_modules').select(['module_code', 'enabled']).where('tenant_id', '=', a.tenantId).execute();
      return {
        id: t.id, name: t.name, brn: t.brn, vatNumber: t.vat_number, email: t.email, phone: t.phone, address: t.address,
        staffLimit: t.staff_limit, staffCount: await tenantStaffCount(trx, a.tenantId),
        modules: modules.filter((m) => m.enabled).map((m) => m.module_code),
      };
    });
  });

  app.patch('/api/t/account', async (req) => {
    const a = requireTenant(req, ADMIN);
    const body = parse(z.object({
      name: z.string().trim().min(2).max(160).optional(),
      brn: z.string().trim().max(40).nullable().optional(),
      vatNumber: z.string().trim().max(40).nullable().optional(),
      email: z.string().trim().email().nullable().optional().or(z.literal('')),
      phone: z.string().trim().max(40).nullable().optional(),
      address: z.string().trim().max(400).nullable().optional(),
    }), req.body);
    return tenantTx(a, async (trx) => {
      await trx.updateTable('tenants').set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.brn !== undefined ? { brn: body.brn || null } : {}),
        ...(body.vatNumber !== undefined ? { vat_number: body.vatNumber || null } : {}),
        ...(body.email !== undefined ? { email: body.email || null } : {}),
        ...(body.phone !== undefined ? { phone: body.phone || null } : {}),
        ...(body.address !== undefined ? { address: body.address || null } : {}),
      }).where('id', '=', a.tenantId).execute();
      await audit(trx, { action: 'account.updated', tenantId: a.tenantId, userId: a.user.id, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- staff (10-15 per manager)
  app.get('/api/t/staff', async (req) => {
    const a = requireTenant(req, ADMIN);
    return tenantTx(a, (trx) => trx.selectFrom('memberships as m').innerJoin('users as u', 'u.id', 'm.user_id')
      .select(['m.id', 'm.role', 'm.status', 'm.all_properties', 'u.email', 'u.full_name', 'u.last_login_at', 'u.totp_enabled'])
      .where('m.tenant_id', '=', a.tenantId).where('m.role', '<>', 'resident')
      .orderBy('u.full_name').execute());
  });

  app.post('/api/t/staff', async (req) => {
    const a = requireTenant(req, ADMIN);
    const body = parse(z.object({
      email: z.string().trim().toLowerCase().email(),
      fullName: z.string().trim().min(2).max(120),
      role: z.enum(STAFF_ROLES),
    }), req.body);
    return tenantTx(a, async (trx) => {
      const t = await trx.selectFrom('tenants').select('staff_limit').where('id', '=', a.tenantId).executeTakeFirstOrThrow();
      if ((await tenantStaffCount(trx, a.tenantId)) >= t.staff_limit) throw new HttpError(409, 'staff_limit_reached', { limit: t.staff_limit });
      const user = await findOrCreateUser(trx, body.email, body.fullName);
      if (user.isOperator) throw new HttpError(400, 'email_not_allowed');
      const m = await addMembership(trx, a.tenantId, user.userId, body.role);
      await audit(trx, { action: 'staff.added', tenantId: a.tenantId, userId: a.user.id, entityType: 'membership', entityId: m.id, ip: clientIp(req), details: { email: body.email, role: body.role } });
      return { membershipId: m.id, temporaryPassword: user.temporaryPassword };
    });
  });

  app.patch('/api/t/staff/:id', async (req) => {
    const a = requireTenant(req, ADMIN);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ role: z.enum(STAFF_ROLES).optional(), status: z.enum(['active', 'disabled']).optional() }), req.body);
    return tenantTx(a, async (trx) => {
      const m = await trx.selectFrom('memberships').select(['id', 'user_id', 'role', 'status']).where('id', '=', id)
        .where('tenant_id', '=', a.tenantId).where('role', '<>', 'resident').executeTakeFirst();
      if (!m) throw new HttpError(404, 'not_found');
      if (m.user_id === a.user.id && (body.status === 'disabled' || (body.role && body.role !== 'manager_admin'))) {
        throw new HttpError(400, 'cannot_demote_yourself');
      }
      if (body.status === 'active' && m.status !== 'active') {
        const t = await trx.selectFrom('tenants').select('staff_limit').where('id', '=', a.tenantId).executeTakeFirstOrThrow();
        if ((await tenantStaffCount(trx, a.tenantId)) >= t.staff_limit) throw new HttpError(409, 'staff_limit_reached', { limit: t.staff_limit });
      }
      await trx.updateTable('memberships').set({
        ...(body.role ? { role: body.role } : {}), ...(body.status ? { status: body.status } : {}),
      }).where('id', '=', id).execute();
      if (body.status === 'disabled') {
        await trx.updateTable('sessions').set({ tenant_id: null }).where('user_id', '=', m.user_id).where('tenant_id', '=', a.tenantId).execute();
      }
      await audit(trx, { action: 'staff.updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'membership', entityId: id, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  app.post('/api/t/staff/:id/reset-access', async (req) => {
    const a = requireTenant(req, ADMIN);
    const { id } = parse(idParam, req.params);
    return tenantTx(a, async (trx) => {
      const m = await trx.selectFrom('memberships').select(['user_id']).where('id', '=', id).where('tenant_id', '=', a.tenantId).executeTakeFirst();
      if (!m) throw new HttpError(404, 'not_found');
      if (m.user_id === a.user.id) throw new HttpError(400, 'use_change_password');
      // A login shared with another property manager can only be reset by Digital Breez.
      const others = await trx.selectFrom('memberships').select('id').where('user_id', '=', m.user_id)
        .where('tenant_id', '<>', a.tenantId).executeTakeFirst();
      const u = await trx.selectFrom('users').select('is_operator').where('id', '=', m.user_id).executeTakeFirstOrThrow();
      if (others || u.is_operator) throw new HttpError(409, 'shared_login_contact_support');
      const temp = await resetAccess(trx, m.user_id);
      await audit(trx, { action: 'staff.access_reset', tenantId: a.tenantId, userId: a.user.id, entityType: 'membership', entityId: id, ip: clientIp(req) });
      return { temporaryPassword: temp };
    });
  });

  // ---------------------------------------------------------------- properties (basic; units etc. in S1)
  app.get('/api/t/properties', async (req) => {
    const a = requireTenant(req);
    return tenantTx(a, (trx) => {
      let q = trx.selectFrom('properties').select(['id', 'name', 'code', 'address', 'status', 'created_at']).orderBy('name');
      if (!a.membership.allProperties) {
        q = q.where('id', 'in', trx.selectFrom('membership_properties').select('property_id').where('membership_id', '=', a.membership.id));
      }
      return q.execute();
    });
  });

  app.post('/api/t/properties', async (req) => {
    const a = requireTenant(req, EDITORS);
    const body = parse(z.object({
      name: z.string().trim().min(2).max(160),
      code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,12}$/, 'code_format'),
      address: z.string().trim().max(400).optional().nullable(),
    }), req.body);
    return tenantTx(a, async (trx) => {
      const dup = await trx.selectFrom('properties').select('id').where('code', '=', body.code).executeTakeFirst();
      if (dup) throw new HttpError(409, 'code_taken');
      const p = await trx.insertInto('properties').values({ tenant_id: a.tenantId, name: body.name, code: body.code, address: body.address || null })
        .returning('id').executeTakeFirstOrThrow();
      await audit(trx, { action: 'property.created', tenantId: a.tenantId, userId: a.user.id, entityType: 'property', entityId: p.id, ip: clientIp(req), details: body });
      return p;
    });
  });

  app.get('/api/t/properties/:id', async (req) => {
    const a = requireTenant(req);
    const { id } = parse(idParam, req.params);
    return tenantTx(a, async (trx) => {
      const p = await trx.selectFrom('properties').selectAll().where('id', '=', id).executeTakeFirst();
      if (!p) throw new HttpError(404, 'not_found');
      if (!a.membership.allProperties) {
        const allowed = await trx.selectFrom('membership_properties').select('property_id')
          .where('membership_id', '=', a.membership.id).where('property_id', '=', id).executeTakeFirst();
        if (!allowed) throw new HttpError(404, 'not_found');
      }
      return p;
    });
  });

  app.patch('/api/t/properties/:id', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({
      name: z.string().trim().min(2).max(160).optional(),
      address: z.string().trim().max(400).nullable().optional(),
      status: z.enum(['active', 'archived']).optional(),
    }), req.body);
    return tenantTx(a, async (trx) => {
      const r = await trx.updateTable('properties').set({
        ...(body.name ? { name: body.name } : {}),
        ...(body.address !== undefined ? { address: body.address || null } : {}),
        ...(body.status ? { status: body.status } : {}),
      }).where('id', '=', id).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw new HttpError(404, 'not_found');
      await audit(trx, { action: 'property.updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'property', entityId: id, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- audit log (ADM-03)
  app.get('/api/t/audit', async (req) => {
    const a = requireTenant(req, ADMIN);
    return tenantTx(a, (trx) => trx.selectFrom('audit_events as e').leftJoin('users as u', 'u.id', 'e.user_id')
      .select(['e.id', 'e.action', 'e.entity_type', 'e.entity_id', 'e.ip', 'e.details', 'e.created_at', 'u.email'])
      .where('e.tenant_id', '=', a.tenantId).orderBy('e.id', 'desc').limit(300).execute());
  });
}
