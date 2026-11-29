import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { MembershipRole } from '../db/types.js';
import { clientIp, HttpError, parse, requireTenant, tenantStaffCount, tenantTx } from '../http.js';
import { addMembership, emailStaffAccess, findOrCreateUser, resetAccess } from './users.js';

const STAFF_ROLES = ['manager_admin', 'property_officer', 'accountant', 'read_only'] as const satisfies readonly MembershipRole[];
const ADMIN: MembershipRole[] = ['manager_admin'];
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
    return tenantTx(a, async (trx) => {
      const staff = await trx.selectFrom('memberships as m').innerJoin('users as u', 'u.id', 'm.user_id')
        .select(['m.id', 'm.role', 'm.status', 'm.all_properties', 'u.email', 'u.full_name', 'u.last_login_at', 'u.totp_enabled'])
        .where('m.tenant_id', '=', a.tenantId).where('m.role', '<>', 'resident')
        .orderBy('u.full_name').execute();
      const scopes = await trx.selectFrom('membership_properties').select(['membership_id', 'property_id']).execute();
      return staff.map((s) => ({ ...s, property_ids: scopes.filter((x) => x.membership_id === s.id).map((x) => x.property_id) }));
    });
  });

  // Limit a staff member to some properties (manager admins always see all).
  app.put('/api/t/staff/:id/properties', async (req) => {
    const a = requireTenant(req, ADMIN);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ allProperties: z.boolean(), propertyIds: z.array(z.string().uuid()).max(500).default([]) }), req.body);
    return tenantTx(a, async (trx) => {
      const m = await trx.selectFrom('memberships').select(['id', 'role']).where('id', '=', id)
        .where('tenant_id', '=', a.tenantId).where('role', '<>', 'resident').executeTakeFirst();
      if (!m) throw new HttpError(404, 'not_found');
      if (m.role === 'manager_admin' && !body.allProperties) throw new HttpError(400, 'admin_sees_all_properties');
      const ids = [...new Set(body.propertyIds)];
      if (ids.length) {
        const found = await trx.selectFrom('properties').select('id').where('id', 'in', ids).execute();
        if (found.length !== ids.length) throw new HttpError(400, 'invalid_property');
      }
      await trx.updateTable('memberships').set({ all_properties: body.allProperties }).where('id', '=', id).execute();
      await trx.deleteFrom('membership_properties').where('membership_id', '=', id).execute();
      if (!body.allProperties && ids.length) {
        await trx.insertInto('membership_properties').values(ids.map((pid) => ({ tenant_id: a.tenantId, membership_id: id, property_id: pid }))).execute();
      }
      await audit(trx, { action: 'staff.properties_updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'membership', entityId: id, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  app.post('/api/t/staff', async (req) => {
    const a = requireTenant(req, ADMIN);
    const body = parse(z.object({
      email: z.string().trim().toLowerCase().email(),
      fullName: z.string().trim().min(2).max(120),
      role: z.enum(STAFF_ROLES),
    }), req.body);
    return tenantTx(a, async (trx) => {
      const t = await trx.selectFrom('tenants').select(['staff_limit', 'name']).where('id', '=', a.tenantId).executeTakeFirstOrThrow();
      if ((await tenantStaffCount(trx, a.tenantId)) >= t.staff_limit) throw new HttpError(409, 'staff_limit_reached', { limit: t.staff_limit });
      const user = await findOrCreateUser(trx, body.email, body.fullName);
      if (user.isOperator) throw new HttpError(400, 'email_not_allowed');
      const m = await addMembership(trx, a.tenantId, user.userId, body.role);
      await emailStaffAccess(trx, { tenantId: a.tenantId, tenantName: t.name, email: body.email, name: body.fullName, role: body.role, setupLink: user.setupLink });
      await audit(trx, { action: 'staff.added', tenantId: a.tenantId, userId: a.user.id, entityType: 'membership', entityId: m.id, ip: clientIp(req), details: { email: body.email, role: body.role } });
      return { membershipId: m.id, invited: true, existingUser: !user.isNew, setupLink: user.setupLink };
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
        ...(body.role === 'manager_admin' ? { all_properties: true } : {}),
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
      const m = await trx.selectFrom('memberships as m').innerJoin('users as u', 'u.id', 'm.user_id').innerJoin('tenants as t', 't.id', 'm.tenant_id')
        .select(['m.user_id', 'm.role', 'u.email', 'u.full_name', 't.name as tenant_name']).where('m.id', '=', id).where('m.tenant_id', '=', a.tenantId).executeTakeFirst();
      if (!m) throw new HttpError(404, 'not_found');
      if (m.user_id === a.user.id) throw new HttpError(400, 'use_change_password');
      // A login shared with another property manager can only be reset by Digital Breez.
      const shared = await sql<{ shared: boolean }>`select user_is_shared(${m.user_id}::uuid, ${a.tenantId}::uuid) as shared`.execute(trx);
      if (shared.rows[0]?.shared) throw new HttpError(409, 'shared_login_contact_support');
      const setupLink = await resetAccess(trx, m.user_id);
      await emailStaffAccess(trx, { tenantId: a.tenantId, tenantName: m.tenant_name, email: m.email, name: m.full_name, role: m.role, setupLink, reset: true });
      await audit(trx, { action: 'staff.access_reset', tenantId: a.tenantId, userId: a.user.id, entityType: 'membership', entityId: id, ip: clientIp(req) });
      return { invited: true, setupLink };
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
