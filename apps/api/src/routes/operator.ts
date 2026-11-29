import { graduatedFee } from '@ansam/domain';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../audit.js';
import { config } from '../config.js';
import { createDemo } from '../demo/seed.js';
import { clientIp, HttpError, operatorTx, parse, requireOperator } from '../http.js';
import { MODULE_CODES, MODULES } from '../modules.js';
import { addMembership, emailStaffAccess, findOrCreateUser, resetAccess } from './users.js';

const tenantFields = z.object({
  name: z.string().trim().min(2).max(160),
  brn: z.string().trim().max(40).optional().nullable(),
  vatNumber: z.string().trim().max(40).optional().nullable(),
  email: z.string().trim().email().optional().nullable().or(z.literal('')),
  phone: z.string().trim().max(40).optional().nullable(),
  address: z.string().trim().max(400).optional().nullable(),
  staffLimit: z.coerce.number().int().min(1).max(200).optional(),
});

const idParam = z.object({ id: z.string().uuid() });

export async function operatorRoutes(app: FastifyInstance) {
  app.get('/api/operator/tenants', async (req) => {
    const a = requireOperator(req);
    return operatorTx(a, async (trx) => {
      const tenants = await trx.selectFrom('tenants').selectAll().orderBy('name').execute();
      const usage = await sql<{ tenant_id: string; properties_count: number; staff_count: number; units_count: number }>`
        select * from operator_tenant_usage()`.execute(trx);
      const byId = new Map(usage.rows.map((u) => [u.tenant_id, u]));
      return tenants.map((t) => {
        const u = byId.get(t.id);
        const units = u?.units_count ?? 0;
        return {
          id: t.id, name: t.name, brn: t.brn, email: t.email, status: t.status, staffLimit: t.staff_limit,
          createdAt: t.created_at, propertiesCount: u?.properties_count ?? 0, staffCount: u?.staff_count ?? 0,
          unitsCount: units, monthlyFeeCents: graduatedFee(units).total,
        };
      });
    });
  });

  app.post('/api/operator/tenants', async (req) => {
    const a = requireOperator(req);
    const body = parse(tenantFields.extend({
      adminEmail: z.string().trim().toLowerCase().email(),
      adminName: z.string().trim().min(2).max(120),
    }), req.body);
    return operatorTx(a, async (trx) => {
      const tenant = await trx.insertInto('tenants').values({
        name: body.name, brn: body.brn || null, vat_number: body.vatNumber || null, email: body.email || null,
        phone: body.phone || null, address: body.address || null, staff_limit: body.staffLimit ?? 15,
      }).returning(['id', 'name']).executeTakeFirstOrThrow();
      await trx.insertInto('tenant_modules')
        .values(MODULES.map((m) => ({ tenant_id: tenant.id, module_code: m.code, enabled: m.defaultOn })))
        .execute();
      const admin = await findOrCreateUser(trx, body.adminEmail, body.adminName);
      if (admin.isOperator) throw new HttpError(400, 'operator_cannot_be_customer_admin');
      await addMembership(trx, tenant.id, admin.userId, 'manager_admin');
      await emailStaffAccess(trx, { tenantId: tenant.id, tenantName: tenant.name, email: body.adminEmail, name: body.adminName, role: 'manager_admin', setupLink: admin.setupLink });
      await audit(trx, {
        action: 'operator.tenant_created', userId: a.user.id, tenantId: tenant.id, entityType: 'tenant',
        entityId: tenant.id, ip: clientIp(req), details: { name: tenant.name, adminEmail: body.adminEmail },
      });
      return { id: tenant.id, adminEmail: body.adminEmail, invited: true, existingUser: !admin.isNew, setupLink: admin.setupLink };
    });
  });

  app.get('/api/operator/tenants/:id', async (req) => {
    const a = requireOperator(req);
    const { id } = parse(idParam, req.params);
    return operatorTx(a, async (trx) => {
      const t = await trx.selectFrom('tenants').selectAll().where('id', '=', id).executeTakeFirst();
      if (!t) throw new HttpError(404, 'not_found');
      const modules = await trx.selectFrom('tenant_modules').select(['module_code', 'enabled']).where('tenant_id', '=', id).execute();
      const staff = await trx.selectFrom('memberships as m').innerJoin('users as u', 'u.id', 'm.user_id')
        .select(['m.id', 'm.role', 'm.status', 'u.id as user_id', 'u.email', 'u.full_name', 'u.last_login_at', 'u.totp_enabled'])
        .where('m.tenant_id', '=', id).where('m.role', '<>', 'resident').orderBy('u.full_name').execute();
      const usage = await sql<{ properties_count: number; staff_count: number; units_count: number }>`
        select properties_count, staff_count, units_count from operator_tenant_usage() where tenant_id = ${id}::uuid`.execute(trx);
      const units = usage.rows[0]?.units_count ?? 0;
      const fee = graduatedFee(units);
      return {
        tenant: {
          id: t.id, name: t.name, brn: t.brn, vatNumber: t.vat_number, email: t.email, phone: t.phone,
          address: t.address, status: t.status, staffLimit: t.staff_limit, createdAt: t.created_at,
        },
        modules: MODULE_CODES.map((code) => {
          const meta = MODULES.find((m) => m.code === code)!;
          return { code, phase: meta.phase, enabled: modules.find((m) => m.module_code === code)?.enabled ?? false };
        }),
        staff: staff.map((s) => ({
          membershipId: s.id, userId: s.user_id, email: s.email, fullName: s.full_name, role: s.role,
          status: s.status, lastLoginAt: s.last_login_at, twoFactor: s.totp_enabled,
        })),
        usage: {
          properties: usage.rows[0]?.properties_count ?? 0, staff: usage.rows[0]?.staff_count ?? 0,
          units, fee,
        },
      };
    });
  });

  app.patch('/api/operator/tenants/:id', async (req) => {
    const a = requireOperator(req);
    const { id } = parse(idParam, req.params);
    const body = parse(tenantFields.partial().extend({ status: z.enum(['active', 'suspended', 'closed']).optional() }), req.body);
    return operatorTx(a, async (trx) => {
      const res = await trx.updateTable('tenants').set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.brn !== undefined ? { brn: body.brn || null } : {}),
        ...(body.vatNumber !== undefined ? { vat_number: body.vatNumber || null } : {}),
        ...(body.email !== undefined ? { email: body.email || null } : {}),
        ...(body.phone !== undefined ? { phone: body.phone || null } : {}),
        ...(body.address !== undefined ? { address: body.address || null } : {}),
        ...(body.staffLimit !== undefined ? { staff_limit: body.staffLimit } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
      }).where('id', '=', id).executeTakeFirst();
      if (Number(res.numUpdatedRows) === 0) throw new HttpError(404, 'not_found');
      await audit(trx, { action: 'operator.tenant_updated', userId: a.user.id, tenantId: id, entityType: 'tenant', entityId: id, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  app.put('/api/operator/tenants/:id/modules', async (req) => {
    const a = requireOperator(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ modules: z.record(z.enum(MODULE_CODES as [string, ...string[]]), z.boolean()) }), req.body);
    return operatorTx(a, async (trx) => {
      for (const [code, enabled] of Object.entries(body.modules)) {
        await trx.insertInto('tenant_modules').values({ tenant_id: id, module_code: code, enabled })
          .onConflict((oc) => oc.columns(['tenant_id', 'module_code']).doUpdateSet({ enabled, updated_at: new Date() }))
          .execute();
      }
      await audit(trx, { action: 'operator.modules_updated', userId: a.user.id, tenantId: id, entityType: 'tenant', entityId: id, ip: clientIp(req), details: body.modules });
      return { ok: true };
    });
  });

  app.post('/api/operator/tenants/:id/admins', async (req) => {
    const a = requireOperator(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ email: z.string().trim().toLowerCase().email(), fullName: z.string().trim().min(2).max(120) }), req.body);
    return operatorTx(a, async (trx) => {
      const t = await trx.selectFrom('tenants').select(['id', 'name']).where('id', '=', id).executeTakeFirst();
      if (!t) throw new HttpError(404, 'not_found');
      const user = await findOrCreateUser(trx, body.email, body.fullName);
      if (user.isOperator) throw new HttpError(400, 'operator_cannot_be_customer_admin');
      await addMembership(trx, id, user.userId, 'manager_admin');
      await emailStaffAccess(trx, { tenantId: id, tenantName: t.name, email: body.email, name: body.fullName, role: 'manager_admin', setupLink: user.setupLink });
      await audit(trx, { action: 'operator.admin_added', userId: a.user.id, tenantId: id, entityType: 'user', entityId: user.userId, ip: clientIp(req), details: { email: body.email } });
      return { userId: user.userId, invited: true, existingUser: !user.isNew, setupLink: user.setupLink };
    });
  });

  app.post('/api/operator/users/:id/reset-access', async (req) => {
    const a = requireOperator(req);
    const { id } = parse(idParam, req.params);
    return operatorTx(a, async (trx) => {
      const u = await trx.selectFrom('users').select(['id', 'is_operator', 'email', 'full_name']).where('id', '=', id).executeTakeFirst();
      if (!u) throw new HttpError(404, 'not_found');
      if (u.is_operator && u.id !== a.user.id) throw new HttpError(403, 'cannot_reset_operator');
      const setupLink = await resetAccess(trx, id);
      await emailStaffAccess(trx, { tenantId: null, tenantName: 'Digital Breez', email: u.email, name: u.full_name, role: 'manager_admin', setupLink, reset: true });
      await audit(trx, { action: 'operator.user_access_reset', userId: a.user.id, entityType: 'user', entityId: id, ip: clientIp(req), details: { email: u.email } });
      return { invited: true, setupLink };
    });
  });

  // ---------------------------------------------------------------- delete a property manager and all its data
  // Allowed on test/demo environments (DEMO_TOOLS=true); elsewhere only while it has no financial records.
  app.delete('/api/operator/tenants/:id', async (req) => {
    const a = requireOperator(req);
    const { id } = parse(idParam, req.params);
    const { confirmName } = parse(z.object({ confirmName: z.string().trim() }), req.body ?? {});
    return operatorTx(a, async (trx) => {
      const t = await trx.selectFrom('tenants').select(['id', 'name']).where('id', '=', id).executeTakeFirst();
      if (!t) throw new HttpError(404, 'not_found');
      if (confirmName.toLowerCase() !== t.name.trim().toLowerCase()) throw new HttpError(400, 'confirm_name_mismatch');
      let removedLogins: number;
      try {
        const r = await sql<{ removed: number }>`select operator_purge_tenant(${id}::uuid, ${config.DEMO_TOOLS === 'true'}) as removed`.execute(trx);
        removedLogins = Number(r.rows[0]?.removed ?? 0);
      } catch (e) {
        if (String((e as Error).message).includes('has_financial_records')) throw new HttpError(409, 'has_financial_records');
        throw e;
      }
      await audit(trx, { action: 'operator.tenant_deleted', userId: a.user.id, tenantId: id, entityType: 'tenant', entityId: id, ip: clientIp(req), details: { name: t.name, removedLogins } });
      return { ok: true, removedLogins };
    });
  });

  // ---------------------------------------------------------------- demo account (staging only, DEMO_TOOLS=true)
  app.get('/api/operator/demo', async (req) => {
    requireOperator(req);
    return { enabled: config.DEMO_TOOLS === 'true' };
  });

  app.post('/api/operator/demo', async (req) => {
    const a = requireOperator(req);
    if (config.DEMO_TOOLS !== 'true') throw new HttpError(404, 'not_found');
    const body = parse(z.object({ adminEmail: z.string().trim().toLowerCase().email(), adminName: z.string().trim().min(2).max(120).default('Demo Manager') }), req.body);
    const r = await createDemo(a.user.id, body.adminEmail, body.adminName);
    await operatorTx(a, (trx) => audit(trx, { action: 'operator.demo_created', userId: a.user.id, tenantId: r.tenantId, entityType: 'tenant', entityId: r.tenantId, ip: clientIp(req), details: { adminEmail: body.adminEmail } }));
    return r;
  });

  app.get('/api/operator/audit', async (req) => {
    const a = requireOperator(req);
    return operatorTx(a, (trx) => trx.selectFrom('audit_events as e').leftJoin('users as u', 'u.id', 'e.user_id')
      .leftJoin('tenants as t', 't.id', 'e.tenant_id')
      .select(['e.id', 'e.action', 'e.entity_type', 'e.entity_id', 'e.ip', 'e.details', 'e.created_at', 'u.email', 't.name as tenant_name'])
      .where((eb) => eb.or([eb('e.action', 'like', 'operator.%'), eb('e.action', 'like', 'auth.%')]))
      .orderBy('e.id', 'desc').limit(200).execute());
  });
}
