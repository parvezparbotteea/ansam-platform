import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { fileInput, saveAttachment, sendAttachment } from '../attachments.js';
import { audit } from '../audit.js';
import { config } from '../config.js';
import type { Tx } from '../db/pool.js';
import type { IncidentStatus, MembershipRole } from '../db/types.js';
import { queueEmail } from '../email.js';
import { clientIp, HttpError, parse, requireReady, requireTenant, tenantTx } from '../http.js';
import { incidentStaffEmail, incidentUpdateEmail } from '../messages.js';
import { loadProperty } from './properties.js';

const EDITORS: MembershipRole[] = ['manager_admin', 'property_officer'];
const id = z.string().uuid();
export const INCIDENT_CATEGORIES = ['plumbing', 'electricity', 'lift', 'security', 'cleaning', 'garden', 'common_areas', 'noise', 'other'] as const;
const STATUSES = ['new', 'acknowledged', 'in_progress', 'resolved', 'closed', 'rejected'] as const;

const newIncident = z.object({
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().min(3).max(4000),
  category: z.enum(INCIDENT_CATEGORIES).default('other'),
  urgency: z.enum(['low', 'normal', 'high', 'emergency']).default('normal'),
  location: z.string().trim().max(200).optional().nullable(),
  photo: fileInput.optional(),
});

async function createIncident(trx: Tx, opts: {
  tenantId: string; propertyId: string; unitId: string | null; userId: string; reporterName: string; body: z.infer<typeof newIncident>;
}) {
  await sql`select pg_advisory_xact_lock(hashtext(${`incident:${opts.propertyId}`}))`.execute(trx);
  const last = await trx.selectFrom('incidents').select(sql<number>`coalesce(max(number), 0)::int`.as('n')).where('property_id', '=', opts.propertyId).executeTakeFirstOrThrow();
  const inc = await trx.insertInto('incidents').values({
    tenant_id: opts.tenantId, property_id: opts.propertyId, unit_id: opts.unitId, number: last.n + 1, reported_by: opts.userId, reporter_name: opts.reporterName,
    title: opts.body.title, description: opts.body.description, category: opts.body.category, urgency: opts.body.urgency, location: opts.body.location || null,
  }).returning(['id', 'number']).executeTakeFirstOrThrow();
  if (opts.body.photo) {
    const attachmentId = await saveAttachment(trx, opts.tenantId, opts.userId, opts.body.photo);
    await trx.insertInto('incident_updates').values({ tenant_id: opts.tenantId, incident_id: inc.id, author_id: opts.userId, author_name: opts.reporterName, attachment_id: attachmentId }).execute();
  }
  return inc;
}

/** Tell the staff in charge of the property that an incident was reported (MNT-01). */
async function notifyStaff(trx: Tx, tenantId: string, propertyId: string, inc: { id: string; number: number }, body: z.infer<typeof newIncident>, reporter: string, unitRef: string | null) {
  const property = await trx.selectFrom('properties').select('name').where('id', '=', propertyId).executeTakeFirstOrThrow();
  const staff = await trx.selectFrom('memberships as m').innerJoin('users as u', 'u.id', 'm.user_id')
    .select(['u.email']).where('m.tenant_id', '=', tenantId).where('m.status', '=', 'active').where('m.role', 'in', ['manager_admin', 'property_officer'])
    .where((eb) => eb.or([eb('m.all_properties', '=', true), eb.exists(eb.selectFrom('membership_properties as mp').select('mp.property_id').whereRef('mp.membership_id', '=', 'm.id').where('mp.property_id', '=', propertyId))]))
    .execute();
  const mail = incidentStaffEmail({ propertyName: property.name, number: inc.number, title: body.title, description: body.description, urgency: body.urgency, reporter, unitRef, url: `${config.APP_ORIGIN}/app/properties/${propertyId}?tab=incidents` });
  for (const s of staff) await queueEmail(trx, { tenantId, to: s.email, kind: 'incident_new', entityType: 'incident', entityId: inc.id, ...mail });
}

export async function incidentRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- staff
  app.get('/api/t/properties/:id/incidents', async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    const { open } = parse(z.object({ open: z.enum(['1', '0']).optional() }), req.query);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      let q = trx.selectFrom('incidents as i').leftJoin('units as u', 'u.id', 'i.unit_id')
        .select(['i.id', 'i.number', 'i.title', 'i.category', 'i.urgency', 'i.status', 'i.assigned_to', 'i.reporter_name', 'i.location', 'i.created_at', 'i.updated_at', 'u.ref as unit_ref'])
        .where('i.property_id', '=', pid);
      if (open === '1') q = q.where('i.status', 'in', ['new', 'acknowledged', 'in_progress']);
      return q.orderBy(sql`case i.status when 'new' then 0 when 'acknowledged' then 1 when 'in_progress' then 2 else 3 end`)
        .orderBy(sql`case i.urgency when 'emergency' then 0 when 'high' then 1 when 'normal' then 2 else 3 end`).orderBy('i.created_at', 'desc').limit(300).execute();
    });
  });

  app.post('/api/t/properties/:id/incidents', { bodyLimit: 8_000_000 }, async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid } = parse(z.object({ id }), req.params);
    const body = parse(newIncident.extend({ unitId: id.optional().nullable(), reporterName: z.string().trim().max(160).optional() }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      if (body.unitId) {
        const u = await trx.selectFrom('units').select('id').where('id', '=', body.unitId).where('property_id', '=', pid).executeTakeFirst();
        if (!u) throw new HttpError(400, 'invalid_unit');
      }
      const inc = await createIncident(trx, { tenantId: a.tenantId, propertyId: pid, unitId: body.unitId ?? null, userId: a.user.id, reporterName: body.reporterName || a.user.fullName, body });
      await audit(trx, { action: 'incident.created', tenantId: a.tenantId, userId: a.user.id, entityType: 'incident', entityId: inc.id, ip: clientIp(req), details: { title: body.title } });
      return inc;
    });
  });

  app.get('/api/t/properties/:id/incidents/:iid', async (req) => {
    const a = requireTenant(req);
    const { id: pid, iid } = parse(z.object({ id, iid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const inc = await trx.selectFrom('incidents as i').leftJoin('units as u', 'u.id', 'i.unit_id').selectAll('i').select('u.ref as unit_ref')
        .where('i.id', '=', iid).where('i.property_id', '=', pid).executeTakeFirst();
      if (!inc) throw new HttpError(404, 'not_found');
      const updates = await trx.selectFrom('incident_updates').select(['id', 'author_name', 'from_staff', 'message', 'status_change', 'attachment_id', 'created_at'])
        .where('incident_id', '=', iid).orderBy('created_at').execute();
      return { incident: inc, updates };
    });
  });

  app.patch('/api/t/properties/:id/incidents/:iid', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, iid } = parse(z.object({ id, iid: id }), req.params);
    const body = parse(z.object({
      status: z.enum(STATUSES).optional(), urgency: z.enum(['low', 'normal', 'high', 'emergency']).optional(),
      category: z.enum(INCIDENT_CATEGORIES).optional(), assignedTo: z.string().trim().max(160).nullable().optional(),
      message: z.string().trim().max(4000).optional(),
    }), req.body);
    return tenantTx(a, async (trx) => {
      const property = await loadProperty(trx, a.membership, pid);
      const inc = await trx.selectFrom('incidents').selectAll().where('id', '=', iid).where('property_id', '=', pid).forUpdate().executeTakeFirst();
      if (!inc) throw new HttpError(404, 'not_found');
      const statusChanged = body.status && body.status !== inc.status ? body.status : null;
      const changes = {
        ...(statusChanged ? { status: statusChanged as IncidentStatus } : {}),
        ...(statusChanged === 'acknowledged' && !inc.acknowledged_at ? { acknowledged_at: new Date() } : {}),
        ...(statusChanged === 'resolved' ? { resolved_at: new Date() } : {}),
        ...(body.urgency ? { urgency: body.urgency } : {}),
        ...(body.category ? { category: body.category } : {}),
        ...(body.assignedTo !== undefined ? { assigned_to: body.assignedTo || null } : {}),
      };
      if (Object.keys(changes).length) await trx.updateTable('incidents').set(changes).where('id', '=', iid).execute();
      if (statusChanged || body.message) {
        await trx.insertInto('incident_updates').values({
          tenant_id: a.tenantId, incident_id: iid, author_id: a.user.id, author_name: a.user.fullName, from_staff: true,
          message: body.message || null, status_change: statusChanged,
        }).execute();
        // the reporter follows the incident (MNT-04)
        if (inc.reported_by && inc.reported_by !== a.user.id) {
          const reporter = await trx.selectFrom('users').select(['email', 'full_name', 'locale']).where('id', '=', inc.reported_by).executeTakeFirst();
          if (reporter) {
            const mail = incidentUpdateEmail(reporter.locale, { name: reporter.full_name, propertyName: property.name, number: inc.number, title: inc.title, status: statusChanged, message: body.message || null, url: `${config.APP_ORIGIN}/r/incidents` });
            await queueEmail(trx, { tenantId: a.tenantId, to: reporter.email, kind: 'incident_update', entityType: 'incident', entityId: iid, ...mail });
          }
        }
      }
      await audit(trx, { action: 'incident.updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'incident', entityId: iid, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  app.get('/api/t/properties/:id/incidents/:iid/attachments/:aid', async (req, reply) => {
    const a = requireTenant(req);
    const { id: pid, iid, aid } = parse(z.object({ id, iid: id, aid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const ok = await trx.selectFrom('incident_updates as u').innerJoin('incidents as i', 'i.id', 'u.incident_id').select('u.id')
        .where('u.attachment_id', '=', aid).where('i.id', '=', iid).where('i.property_id', '=', pid).executeTakeFirst();
      if (!ok) throw new HttpError(404, 'not_found');
      return sendAttachment(trx, reply, aid);
    });
  });

  // ---------------------------------------------------------------- resident (APP-06)
  function resident(req: Parameters<typeof requireReady>[0]) {
    const a = requireReady(req);
    if (!a.tenantId) throw new HttpError(403, 'no_tenant_selected');
    return { user: a.user, tenantId: a.tenantId };
  }

  app.post('/api/r/incidents', { bodyLimit: 8_000_000, config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req) => {
    const a = resident(req);
    const body = parse(newIncident.extend({ unitId: id }), req.body);
    return tenantTx(a, async (trx) => {
      const mine = await trx.selectFrom('unit_residents as r').innerJoin('units as u', 'u.id', 'r.unit_id').select(['r.property_id', 'u.ref'])
        .where('r.user_id', '=', a.user.id).where('r.unit_id', '=', body.unitId).where('r.status', '=', 'active').executeTakeFirst();
      if (!mine) throw new HttpError(404, 'not_found');
      const inc = await createIncident(trx, { tenantId: a.tenantId, propertyId: mine.property_id, unitId: body.unitId, userId: a.user.id, reporterName: a.user.fullName, body });
      await notifyStaff(trx, a.tenantId, mine.property_id, inc, body, a.user.fullName, mine.ref);
      await audit(trx, { action: 'incident.reported', tenantId: a.tenantId, userId: a.user.id, entityType: 'incident', entityId: inc.id, ip: clientIp(req), details: { title: body.title } });
      return inc;
    });
  });

  app.get('/api/r/incidents', async (req) => {
    const a = resident(req);
    return tenantTx(a, (trx) => trx.selectFrom('incidents as i').innerJoin('properties as p', 'p.id', 'i.property_id').leftJoin('units as u', 'u.id', 'i.unit_id')
      .select(['i.id', 'i.number', 'i.title', 'i.status', 'i.category', 'i.urgency', 'i.created_at', 'i.updated_at', 'p.name as property_name', 'u.ref as unit_ref'])
      .where('i.reported_by', '=', a.user.id).orderBy('i.created_at', 'desc').limit(100).execute());
  });

  app.get('/api/r/incidents/:iid', async (req) => {
    const a = resident(req);
    const { iid } = parse(z.object({ iid: id }), req.params);
    return tenantTx(a, async (trx) => {
      const inc = await trx.selectFrom('incidents').select(['id', 'number', 'title', 'description', 'status', 'category', 'urgency', 'location', 'created_at'])
        .where('id', '=', iid).where('reported_by', '=', a.user.id).executeTakeFirst();
      if (!inc) throw new HttpError(404, 'not_found');
      const updates = await trx.selectFrom('incident_updates').select(['id', 'author_name', 'from_staff', 'message', 'status_change', 'attachment_id', 'created_at'])
        .where('incident_id', '=', iid).orderBy('created_at').execute();
      return { incident: inc, updates };
    });
  });

  app.post('/api/r/incidents/:iid/comments', { bodyLimit: 8_000_000 }, async (req) => {
    const a = resident(req);
    const { iid } = parse(z.object({ iid: id }), req.params);
    const body = parse(z.object({ message: z.string().trim().min(1).max(4000), photo: fileInput.optional() }), req.body);
    return tenantTx(a, async (trx) => {
      const inc = await trx.selectFrom('incidents').select(['id', 'status']).where('id', '=', iid).where('reported_by', '=', a.user.id).executeTakeFirst();
      if (!inc) throw new HttpError(404, 'not_found');
      if (inc.status === 'closed') throw new HttpError(409, 'incident_closed');
      const attachmentId = body.photo ? await saveAttachment(trx, a.tenantId, a.user.id, body.photo) : null;
      await trx.insertInto('incident_updates').values({ tenant_id: a.tenantId, incident_id: iid, author_id: a.user.id, author_name: a.user.fullName, message: body.message, attachment_id: attachmentId }).execute();
      await trx.updateTable('incidents').set({ updated_at: new Date() }).where('id', '=', iid).execute();
      return { ok: true };
    });
  });

  app.get('/api/r/incidents/:iid/attachments/:aid', async (req, reply) => {
    const a = resident(req);
    const { iid, aid } = parse(z.object({ iid: id, aid: id }), req.params);
    return tenantTx(a, async (trx) => {
      const ok = await trx.selectFrom('incident_updates as u').innerJoin('incidents as i', 'i.id', 'u.incident_id').select('u.id')
        .where('u.attachment_id', '=', aid).where('i.id', '=', iid).where('i.reported_by', '=', a.user.id).executeTakeFirst();
      if (!ok) throw new HttpError(404, 'not_found');
      return sendAttachment(trx, reply, aid);
    });
  });
}
