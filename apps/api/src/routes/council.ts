import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import { config } from '../config.js';
import type { Tx } from '../db/pool.js';
import type { MembershipRole } from '../db/types.js';
import { queueEmail } from '../email.js';
import { addYears, MAX_MANDATE_YEARS, propertyAlerts, sortAlerts, todayMu, type LegalAlert } from '../council/alerts.js';
import { councilAccounts, councilMembers, coverSummary, mySeats, nextTopicNumber, requireSeat, topicDetail, topicList } from '../council/service.js';
import { clientIp, HttpError, parse, requireReady, requireTenant, tenantTx } from '../http.js';
import { councilStaffEmail, councilTopicEmail, councilWelcomeEmail } from '../messages.js';
import { sendDocument } from './documents.js';
import { loadProperty } from './properties.js';

/**
 * S9: council space (CNL-01/03/05), syndic mandate and insurance register with expiry alerts (GOV-17/18),
 * legal alerts dashboard (RPT-03).
 */

const EDITORS: MembershipRole[] = ['manager_admin', 'property_officer'];
const id = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = (max: number) => z.string().trim().max(max);
const COVERS = ['multirisk', 'building', 'liability', 'lift', 'other'] as const;
const portalUrl = (pid: string, tid?: string) => `${config.APP_ORIGIN}/r/council?property=${pid}${tid ? `&topic=${tid}` : ''}`;
const staffUrl = (pid: string) => `${config.APP_ORIGIN}/app/properties/${pid}?tab=governance`;

function requireResident(req: FastifyRequest) {
  const a = requireReady(req);
  if (!a.tenantId || !a.membership) throw new HttpError(403, 'no_tenant_selected');
  return a as typeof a & { tenantId: string };
}

async function checkDocument(trx: Tx, propertyId: string, documentId: string | null | undefined) {
  if (!documentId) return;
  const d = await trx.selectFrom('documents').select('id').where('id', '=', documentId).where('property_id', '=', propertyId).executeTakeFirst();
  if (!d) throw new HttpError(400, 'invalid_document');
}
async function checkMeeting(trx: Tx, propertyId: string, meetingId: string | null | undefined) {
  if (!meetingId) return;
  const m = await trx.selectFrom('meetings').select('id').where('id', '=', meetingId).where('property_id', '=', propertyId).executeTakeFirst();
  if (!m) throw new HttpError(400, 'invalid_meeting');
}

/** Art. 664-46: a mandate lasts three years at most; mandates of one property cannot overlap. */
async function checkMandate(trx: Tx, propertyId: string, startOn: string, endOn: string, exceptId?: string) {
  if (endOn <= startOn) throw new HttpError(400, 'end_before_start');
  const max = addYears(startOn, MAX_MANDATE_YEARS);
  if (endOn > max) throw new HttpError(400, 'mandate_too_long', { max, years: MAX_MANDATE_YEARS });
  let q = trx.selectFrom('syndic_mandates').select(['id', 'start_on', 'end_on']).where('property_id', '=', propertyId).where('status', '=', 'active')
    .where('start_on', '<=', endOn).where('end_on', '>=', startOn);
  if (exceptId) q = q.where('id', '!=', exceptId);
  const clash = await q.executeTakeFirst();
  if (clash) throw new HttpError(400, 'mandate_overlap', { start: clash.start_on, end: clash.end_on });
}

async function propertyStaff(trx: Tx, tenantId: string, propertyId: string) {
  return trx.selectFrom('memberships as m').innerJoin('users as u', 'u.id', 'm.user_id').select(['u.email'])
    .where('m.tenant_id', '=', tenantId).where('m.status', '=', 'active').where('m.role', 'in', EDITORS)
    .where((eb) => eb.or([eb('m.all_properties', '=', true), eb.exists(eb.selectFrom('membership_properties as mp').select('mp.property_id').whereRef('mp.membership_id', '=', 'm.id').where('mp.property_id', '=', propertyId))]))
    .execute();
}

/** Email every active council member (except the author) about a new topic or message. */
async function mailCouncil(trx: Tx, tenantId: string, propertyId: string, t: { id: string; number: number; title: string; kind: string; opinion_due_on: string | null }, body: string, author: string, reply: boolean, exceptMemberId?: string) {
  const p = await trx.selectFrom('properties').select('name').where('id', '=', propertyId).executeTakeFirstOrThrow();
  const members = (await councilMembers(trx, propertyId)).filter((m) => m.status === 'active' && m.resident_status === 'active' && m.email && m.id !== exceptMemberId);
  for (const m of members) {
    const mail = councilTopicEmail(m.language, { name: m.full_name, propertyName: p.name, number: t.number, title: t.title, body, author, opinion: t.kind === 'opinion', due: t.opinion_due_on, reply, url: portalUrl(propertyId, t.id) });
    await queueEmail(trx, { tenantId, to: m.email!, kind: 'council_topic', entityType: 'council_topic', entityId: t.id, ...mail });
  }
  return members.length;
}

async function mailStaff(trx: Tx, tenantId: string, propertyId: string, t: { id: string; number: number; title: string }, body: string, author: string, kind: 'topic' | 'comment' | 'opinion') {
  const p = await trx.selectFrom('properties').select('name').where('id', '=', propertyId).executeTakeFirstOrThrow();
  const mail = councilStaffEmail({ propertyName: p.name, number: t.number, title: t.title, author, body, kind, url: `${staffUrl(propertyId)}&topic=${t.id}` });
  for (const s of await propertyStaff(trx, tenantId, propertyId)) await queueEmail(trx, { tenantId, to: s.email, kind: 'council_staff', entityType: 'council_topic', entityId: t.id, ...mail });
}

async function loadTopic(trx: Tx, propertyId: string, topicId: string) {
  const t = await trx.selectFrom('council_topics').selectAll().where('id', '=', topicId).where('property_id', '=', propertyId).executeTakeFirst();
  if (!t) throw new HttpError(404, 'not_found');
  return t;
}

export async function councilRoutes(app: FastifyInstance) {
  // ================================================================ staff: governance tab of a property
  app.get('/api/t/properties/:id/governance', async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    return tenantTx(a, async (trx) => {
      const p = await loadProperty(trx, a.membership, pid);
      const today = todayMu();
      const members = await councilMembers(trx, pid);
      const owners = await trx.selectFrom('unit_residents as r').innerJoin('units as u', 'u.id', 'r.unit_id')
        .select(['r.id', 'r.full_name', 'r.email', 'r.user_id', 'u.ref'])
        .where('r.property_id', '=', pid).where('r.status', '=', 'active').where('r.relation', '=', 'owner').orderBy('u.ref').execute();
      const mandates = await trx.selectFrom('syndic_mandates as s').leftJoin('meetings as m', 'm.id', 's.meeting_id').leftJoin('documents as d', 'd.id', 's.document_id')
        .select(['s.id', 's.syndic_name', 's.start_on', 's.end_on', 's.appointed_on', 's.meeting_id', 'm.number as meeting_number', 's.fee_cents', 's.notes', 's.document_id', 'd.title as document_title', 's.status', 's.cancel_reason'])
        .where('s.property_id', '=', pid).orderBy('s.start_on', 'desc').execute();
      const policies = await trx.selectFrom('insurance_policies as i').leftJoin('documents as d', 'd.id', 'i.document_id')
        .select(['i.id', 'i.cover', 'i.insurer', 'i.policy_number', 'i.broker', 'i.start_on', 'i.end_on', 'i.sum_insured_cents', 'i.premium_cents', 'i.notes', 'i.document_id', 'd.title as document_title', 'i.status', 'i.cancel_reason'])
        .where('i.property_id', '=', pid).orderBy('i.end_on', 'desc').execute();
      const meetings = await trx.selectFrom('meetings').select(['id', 'number', 'title', 'starts_at', 'status']).where('property_id', '=', pid).orderBy('number', 'desc').execute();
      const documents = await trx.selectFrom('documents').select(['id', 'title', 'category', 'visibility']).where('property_id', '=', pid).where('status', '=', 'active').orderBy('created_at', 'desc').execute();
      return {
        today, alertLeadDays: p.alert_lead_days, maxMandateYears: MAX_MANDATE_YEARS, defaultSyndic: (await trx.selectFrom('tenants').select('name').where('id', '=', a.tenantId).executeTakeFirstOrThrow()).name,
        members, owners: owners.filter((o) => !members.some((m) => m.status === 'active' && m.resident_id === o.id)),
        mandates, policies, meetings, documents, topics: await topicList(trx, pid), alerts: await propertyAlerts(trx, a.tenantId, { id: pid, name: p.name }, today),
      };
    });
  });

  app.put('/api/t/properties/:id/governance/settings', async (req) => {
    const a = requireTenant(req, ['manager_admin']);
    const { id: pid } = parse(z.object({ id }), req.params);
    const body = parse(z.object({ alertLeadDays: z.number().int().min(7).max(365) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await trx.updateTable('properties').set({ alert_lead_days: body.alertLeadDays }).where('id', '=', pid).execute();
      await audit(trx, { action: 'governance.settings', tenantId: a.tenantId, userId: a.user.id, entityType: 'property', entityId: pid, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- council members
  app.post('/api/t/properties/:id/council', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid } = parse(z.object({ id }), req.params);
    const body = parse(z.object({
      residentId: id, role: z.enum(['chair', 'member']).default('member'), electedOn: date, termEndsOn: date.nullable().optional(), meetingId: id.nullable().optional(),
    }), req.body);
    return tenantTx(a, async (trx) => {
      const p = await loadProperty(trx, a.membership, pid);
      const r = await trx.selectFrom('unit_residents').select(['id', 'full_name', 'email', 'language', 'relation', 'status', 'user_id'])
        .where('id', '=', body.residentId).where('property_id', '=', pid).executeTakeFirst();
      if (!r || r.status !== 'active') throw new HttpError(400, 'invalid_resident');
      if (r.relation !== 'owner') throw new HttpError(400, 'council_owner_only');
      if (body.termEndsOn && body.termEndsOn <= body.electedOn) throw new HttpError(400, 'end_before_start');
      await checkMeeting(trx, pid, body.meetingId);
      const already = await trx.selectFrom('council_members').select('id').where('resident_id', '=', r.id).where('status', '=', 'active').executeTakeFirst();
      if (already) throw new HttpError(409, 'already_member');
      if (body.role === 'chair') {
        const chair = await trx.selectFrom('council_members').select('id').where('property_id', '=', pid).where('status', '=', 'active').where('role', '=', 'chair').executeTakeFirst();
        if (chair) throw new HttpError(409, 'chair_exists');
      }
      const m = await trx.insertInto('council_members').values({
        tenant_id: a.tenantId, property_id: pid, resident_id: r.id, role: body.role, elected_on: body.electedOn, term_ends_on: body.termEndsOn ?? null,
        meeting_id: body.meetingId ?? null, created_by: a.user.id,
      }).returning('id').executeTakeFirstOrThrow();
      if (r.email) {
        const mail = councilWelcomeEmail(r.language, { name: r.full_name, propertyName: p.name, role: body.role, url: portalUrl(pid) });
        await queueEmail(trx, { tenantId: a.tenantId, to: r.email, kind: 'council_welcome', entityType: 'council_member', entityId: m.id, ...mail });
      }
      await audit(trx, { action: 'council.member_added', tenantId: a.tenantId, userId: a.user.id, entityType: 'council_member', entityId: m.id, ip: clientIp(req), details: { name: r.full_name, role: body.role } });
      return { id: m.id, registered: !!r.user_id };
    });
  });

  app.patch('/api/t/properties/:id/council/:cid', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, cid } = parse(z.object({ id, cid: id }), req.params);
    const body = parse(z.object({ role: z.enum(['chair', 'member']).optional(), termEndsOn: date.nullable().optional(), electedOn: date.optional() }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await trx.selectFrom('council_members').selectAll().where('id', '=', cid).where('property_id', '=', pid).where('status', '=', 'active').executeTakeFirst();
      if (!m) throw new HttpError(404, 'not_found');
      if (body.role === 'chair' && m.role !== 'chair') {
        const chair = await trx.selectFrom('council_members').select('id').where('property_id', '=', pid).where('status', '=', 'active').where('role', '=', 'chair').executeTakeFirst();
        if (chair) throw new HttpError(409, 'chair_exists');
      }
      const elected = body.electedOn ?? m.elected_on;
      const ends = body.termEndsOn === undefined ? m.term_ends_on : body.termEndsOn;
      if (ends && ends <= elected) throw new HttpError(400, 'end_before_start');
      await trx.updateTable('council_members').set({
        ...(body.role ? { role: body.role } : {}), ...(body.electedOn ? { elected_on: body.electedOn } : {}), ...(body.termEndsOn !== undefined ? { term_ends_on: body.termEndsOn } : {}),
      }).where('id', '=', cid).execute();
      await audit(trx, { action: 'council.member_updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'council_member', entityId: cid, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  app.post('/api/t/properties/:id/council/:cid/end', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, cid } = parse(z.object({ id, cid: id }), req.params);
    const body = parse(z.object({ endedOn: date, reason: text(300).min(2) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const r = await trx.updateTable('council_members').set({ status: 'ended', ended_on: body.endedOn, end_reason: body.reason })
        .where('id', '=', cid).where('property_id', '=', pid).where('status', '=', 'active').executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw new HttpError(404, 'not_found');
      await audit(trx, { action: 'council.member_ended', tenantId: a.tenantId, userId: a.user.id, entityType: 'council_member', entityId: cid, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- syndic mandates (GOV-17)
  const mandateBody = z.object({
    syndicName: text(200).min(2), startOn: date, endOn: date, appointedOn: date.nullable().optional(), meetingId: id.nullable().optional(),
    feeCents: z.number().int().min(0).nullable().optional(), notes: text(2000).nullable().optional(), documentId: id.nullable().optional(),
  });

  app.post('/api/t/properties/:id/mandates', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid } = parse(z.object({ id }), req.params);
    const body = parse(mandateBody, req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await checkMandate(trx, pid, body.startOn, body.endOn);
      await checkMeeting(trx, pid, body.meetingId);
      await checkDocument(trx, pid, body.documentId);
      const m = await trx.insertInto('syndic_mandates').values({
        tenant_id: a.tenantId, property_id: pid, syndic_name: body.syndicName, start_on: body.startOn, end_on: body.endOn, appointed_on: body.appointedOn ?? null,
        meeting_id: body.meetingId ?? null, fee_cents: body.feeCents ?? null, notes: body.notes || null, document_id: body.documentId ?? null, created_by: a.user.id,
      }).returning('id').executeTakeFirstOrThrow();
      await audit(trx, { action: 'mandate.created', tenantId: a.tenantId, userId: a.user.id, entityType: 'syndic_mandate', entityId: m.id, ip: clientIp(req), details: { syndic: body.syndicName, start: body.startOn, end: body.endOn } });
      return m;
    });
  });

  app.patch('/api/t/properties/:id/mandates/:mid', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, mid } = parse(z.object({ id, mid: id }), req.params);
    const body = parse(mandateBody.partial(), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await trx.selectFrom('syndic_mandates').selectAll().where('id', '=', mid).where('property_id', '=', pid).where('status', '=', 'active').executeTakeFirst();
      if (!m) throw new HttpError(404, 'not_found');
      await checkMandate(trx, pid, body.startOn ?? m.start_on, body.endOn ?? m.end_on, mid);
      await checkMeeting(trx, pid, body.meetingId);
      await checkDocument(trx, pid, body.documentId);
      await trx.updateTable('syndic_mandates').set({
        ...(body.syndicName ? { syndic_name: body.syndicName } : {}), ...(body.startOn ? { start_on: body.startOn } : {}), ...(body.endOn ? { end_on: body.endOn } : {}),
        ...(body.appointedOn !== undefined ? { appointed_on: body.appointedOn } : {}), ...(body.meetingId !== undefined ? { meeting_id: body.meetingId } : {}),
        ...(body.feeCents !== undefined ? { fee_cents: body.feeCents } : {}), ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
        ...(body.documentId !== undefined ? { document_id: body.documentId } : {}),
      }).where('id', '=', mid).execute();
      await audit(trx, { action: 'mandate.updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'syndic_mandate', entityId: mid, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  app.post('/api/t/properties/:id/mandates/:mid/cancel', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, mid } = parse(z.object({ id, mid: id }), req.params);
    const body = parse(z.object({ reason: text(300).min(2) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const r = await trx.updateTable('syndic_mandates').set({ status: 'cancelled', cancel_reason: body.reason })
        .where('id', '=', mid).where('property_id', '=', pid).where('status', '=', 'active').executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw new HttpError(404, 'not_found');
      await audit(trx, { action: 'mandate.cancelled', tenantId: a.tenantId, userId: a.user.id, entityType: 'syndic_mandate', entityId: mid, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- insurance policies (GOV-18)
  const policyBody = z.object({
    cover: z.enum(COVERS), insurer: text(200).min(2), policyNumber: text(80).nullable().optional(), broker: text(200).nullable().optional(), startOn: date, endOn: date,
    sumInsuredCents: z.number().int().min(0).nullable().optional(), premiumCents: z.number().int().min(0).nullable().optional(), notes: text(2000).nullable().optional(), documentId: id.nullable().optional(),
  });

  app.post('/api/t/properties/:id/insurance', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid } = parse(z.object({ id }), req.params);
    const body = parse(policyBody, req.body);
    if (body.endOn <= body.startOn) throw new HttpError(400, 'end_before_start');
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await checkDocument(trx, pid, body.documentId);
      const p = await trx.insertInto('insurance_policies').values({
        tenant_id: a.tenantId, property_id: pid, cover: body.cover, insurer: body.insurer, policy_number: body.policyNumber || null, broker: body.broker || null,
        start_on: body.startOn, end_on: body.endOn, sum_insured_cents: body.sumInsuredCents ?? null, premium_cents: body.premiumCents ?? null,
        notes: body.notes || null, document_id: body.documentId ?? null, created_by: a.user.id,
      }).returning('id').executeTakeFirstOrThrow();
      await audit(trx, { action: 'insurance.created', tenantId: a.tenantId, userId: a.user.id, entityType: 'insurance_policy', entityId: p.id, ip: clientIp(req), details: { cover: body.cover, insurer: body.insurer, end: body.endOn } });
      return p;
    });
  });

  app.patch('/api/t/properties/:id/insurance/:iid', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, iid } = parse(z.object({ id, iid: id }), req.params);
    const body = parse(policyBody.partial(), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const p = await trx.selectFrom('insurance_policies').selectAll().where('id', '=', iid).where('property_id', '=', pid).where('status', '=', 'active').executeTakeFirst();
      if (!p) throw new HttpError(404, 'not_found');
      if ((body.endOn ?? p.end_on) <= (body.startOn ?? p.start_on)) throw new HttpError(400, 'end_before_start');
      await checkDocument(trx, pid, body.documentId);
      await trx.updateTable('insurance_policies').set({
        ...(body.cover ? { cover: body.cover } : {}), ...(body.insurer ? { insurer: body.insurer } : {}),
        ...(body.policyNumber !== undefined ? { policy_number: body.policyNumber || null } : {}), ...(body.broker !== undefined ? { broker: body.broker || null } : {}),
        ...(body.startOn ? { start_on: body.startOn } : {}), ...(body.endOn ? { end_on: body.endOn } : {}),
        ...(body.sumInsuredCents !== undefined ? { sum_insured_cents: body.sumInsuredCents } : {}), ...(body.premiumCents !== undefined ? { premium_cents: body.premiumCents } : {}),
        ...(body.notes !== undefined ? { notes: body.notes || null } : {}), ...(body.documentId !== undefined ? { document_id: body.documentId } : {}),
      }).where('id', '=', iid).execute();
      await audit(trx, { action: 'insurance.updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'insurance_policy', entityId: iid, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  app.post('/api/t/properties/:id/insurance/:iid/cancel', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, iid } = parse(z.object({ id, iid: id }), req.params);
    const body = parse(z.object({ reason: text(300).min(2) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const r = await trx.updateTable('insurance_policies').set({ status: 'cancelled', cancel_reason: body.reason })
        .where('id', '=', iid).where('property_id', '=', pid).where('status', '=', 'active').executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw new HttpError(404, 'not_found');
      await audit(trx, { action: 'insurance.cancelled', tenantId: a.tenantId, userId: a.user.id, entityType: 'insurance_policy', entityId: iid, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- council topics, staff side
  app.get('/api/t/properties/:id/council/topics/:tid', async (req) => {
    const a = requireTenant(req);
    const { id: pid, tid } = parse(z.object({ id, tid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      return topicDetail(trx, pid, tid);
    });
  });

  app.post('/api/t/properties/:id/council/topics', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid } = parse(z.object({ id }), req.params);
    const body = parse(z.object({
      kind: z.enum(['discussion', 'opinion']), title: text(200).min(3), body: text(8000).min(3), opinionDueOn: date.nullable().optional(),
      meetingId: id.nullable().optional(), documentId: id.nullable().optional(),
    }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await checkMeeting(trx, pid, body.meetingId);
      await checkDocument(trx, pid, body.documentId);
      if (body.kind === 'opinion' && body.opinionDueOn && body.opinionDueOn < todayMu()) throw new HttpError(400, 'date_in_past');
      const t = await trx.insertInto('council_topics').values({
        tenant_id: a.tenantId, property_id: pid, number: await nextTopicNumber(trx, pid), kind: body.kind, title: body.title, body: body.body,
        opinion_due_on: body.kind === 'opinion' ? body.opinionDueOn ?? null : null, meeting_id: body.meetingId ?? null, document_id: body.documentId ?? null,
        author_kind: 'staff', author_name: a.user.fullName, created_by: a.user.id,
      }).returning(['id', 'number', 'title', 'kind', 'opinion_due_on']).executeTakeFirstOrThrow();
      const emailed = await mailCouncil(trx, a.tenantId, pid, t, body.body, a.user.fullName, false);
      await audit(trx, { action: 'council.topic_created', tenantId: a.tenantId, userId: a.user.id, entityType: 'council_topic', entityId: t.id, ip: clientIp(req), details: { kind: body.kind, title: body.title } });
      return { id: t.id, number: t.number, emailed };
    });
  });

  app.post('/api/t/properties/:id/council/topics/:tid/comments', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, tid } = parse(z.object({ id, tid: id }), req.params);
    const body = parse(z.object({ body: text(8000).min(1) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const t = await loadTopic(trx, pid, tid);
      if (t.status !== 'open') throw new HttpError(400, 'topic_closed');
      await trx.insertInto('council_comments').values({ tenant_id: a.tenantId, topic_id: tid, author_kind: 'staff', author_name: a.user.fullName, user_id: a.user.id, body: body.body }).execute();
      await trx.updateTable('council_topics').set({ updated_at: new Date() }).where('id', '=', tid).execute();
      await mailCouncil(trx, a.tenantId, pid, t, body.body, a.user.fullName, true);
      return { ok: true };
    });
  });

  app.post('/api/t/properties/:id/council/topics/:tid/close', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, tid } = parse(z.object({ id, tid: id }), req.params);
    const body = parse(z.object({ outcome: text(4000).min(2) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const t = await loadTopic(trx, pid, tid);
      if (t.status !== 'open') throw new HttpError(400, 'topic_closed');
      const d = await topicDetail(trx, pid, tid);
      await trx.updateTable('council_topics').set({ status: 'closed', outcome: body.outcome, closed_at: new Date() }).where('id', '=', tid).execute();
      await audit(trx, { action: 'council.topic_closed', tenantId: a.tenantId, userId: a.user.id, entityType: 'council_topic', entityId: tid, ip: clientIp(req), details: { outcome: body.outcome, opinions: d.summary } });
      return { ok: true };
    });
  });

  // ================================================================ legal alerts dashboard (RPT-03)
  app.get('/api/t/alerts', async (req) => {
    const a = requireTenant(req);
    return tenantTx(a, async (trx) => {
      let q = trx.selectFrom('properties').select(['id', 'name']).where('status', '=', 'active').orderBy('name');
      if (!a.membership.allProperties) {
        q = q.where('id', 'in', trx.selectFrom('membership_properties').select('property_id').where('membership_id', '=', a.membership.id));
      }
      const today = todayMu();
      const all: LegalAlert[] = [];
      for (const p of await q.execute()) all.push(...(await propertyAlerts(trx, a.tenantId, p, today)));
      sortAlerts(all);
      const count = (s: string) => all.filter((x) => x.severity === s).length;
      return { today, alerts: all, counts: { critical: count('critical'), warning: count('warning'), info: count('info') } };
    });
  });

  // ================================================================ council space in the residents' portal
  app.get('/api/r/council', async (req) => {
    const a = requireResident(req);
    return tenantTx(a, async (trx) => (await mySeats(trx, a.user.id)).map((s) => ({ propertyId: s.property_id, propertyName: s.property_name, role: s.role })));
  });

  app.get('/api/r/council/:pid', async (req) => {
    const a = requireResident(req);
    const { pid } = parse(z.object({ pid: id }), req.params);
    return tenantTx(a, async (trx) => {
      const seat = await requireSeat(trx, a.user.id, pid);
      const today = todayMu();
      const p = await trx.selectFrom('properties').select(['id', 'name']).where('id', '=', pid).executeTakeFirstOrThrow();
      const members = (await councilMembers(trx, pid)).filter((m) => m.status === 'active').map((m) => ({ id: m.id, name: m.full_name, role: m.role, ref: m.ref, termEndsOn: m.term_ends_on }));
      const meetings = await trx.selectFrom('meetings').select(['id', 'number', 'title', 'kind', 'starts_at', 'status', 'location'])
        .where('property_id', '=', pid).where('status', '!=', 'cancelled').orderBy('starts_at', 'desc').limit(6).execute();
      const items = meetings.length ? await trx.selectFrom('meeting_items').select(['meeting_id', 'position', 'title', 'majority', 'status'])
        .where('meeting_id', 'in', meetings.map((m) => m.id)).orderBy('position').execute() : [];
      // staff reminders about late council opinions are not shown to the council
      const alerts = (await propertyAlerts(trx, a.tenantId, p, today)).filter((x) => x.code !== 'opinion_overdue');
      await audit(trx, { action: 'council.viewed', tenantId: a.tenantId, userId: a.user.id, entityType: 'property', entityId: pid, ip: clientIp(req) });
      return {
        property: p, seat: { memberId: seat.member_id, role: seat.role }, today, members,
        accounts: await councilAccounts(trx, pid, today), cover: await coverSummary(trx, pid, today), alerts,
        meetings: meetings.map((m) => ({ ...m, items: items.filter((i) => i.meeting_id === m.id) })),
        topics: await topicList(trx, pid),
      };
    });
  });

  app.get('/api/r/council/:pid/documents', async (req) => {
    const a = requireResident(req);
    const { pid } = parse(z.object({ pid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await requireSeat(trx, a.user.id, pid);
      return trx.selectFrom('documents').select(['id', 'title', 'category', 'file_name', 'size_bytes', 'visibility', 'created_at'])
        .where('property_id', '=', pid).where('visibility', 'in', ['council', 'residents']).where('status', '=', 'active').orderBy('created_at', 'desc').execute();
    });
  });

  app.get('/api/r/council/:pid/documents/:did/download', async (req, reply) => {
    const a = requireResident(req);
    const { pid, did } = parse(z.object({ pid: id, did: id }), req.params);
    return tenantTx(a, async (trx) => {
      await requireSeat(trx, a.user.id, pid);
      const d = await trx.selectFrom('documents').select('id').where('id', '=', did).where('property_id', '=', pid)
        .where('visibility', 'in', ['council', 'residents']).where('status', '=', 'active').executeTakeFirst();
      if (!d) throw new HttpError(404, 'not_found');
      await audit(trx, { action: 'council.document_downloaded', tenantId: a.tenantId, userId: a.user.id, entityType: 'document', entityId: did, ip: clientIp(req) });
      return sendDocument(trx, reply, did);
    });
  });

  app.get('/api/r/council/:pid/topics/:tid', async (req) => {
    const a = requireResident(req);
    const { pid, tid } = parse(z.object({ pid: id, tid: id }), req.params);
    return tenantTx(a, async (trx) => {
      const seat = await requireSeat(trx, a.user.id, pid);
      return { ...(await topicDetail(trx, pid, tid)), memberId: seat.member_id };
    });
  });

  app.post('/api/r/council/:pid/topics', async (req) => {
    const a = requireResident(req);
    const { pid } = parse(z.object({ pid: id }), req.params);
    const body = parse(z.object({ title: text(200).min(3), body: text(8000).min(3) }), req.body);
    return tenantTx(a, async (trx) => {
      const seat = await requireSeat(trx, a.user.id, pid);
      const t = await trx.insertInto('council_topics').values({
        tenant_id: a.tenantId, property_id: pid, number: await nextTopicNumber(trx, pid), kind: 'discussion', title: body.title, body: body.body,
        author_kind: 'council', author_name: seat.full_name, created_by: a.user.id,
      }).returning(['id', 'number', 'title', 'kind', 'opinion_due_on']).executeTakeFirstOrThrow();
      await mailCouncil(trx, a.tenantId, pid, t, body.body, seat.full_name, false, seat.member_id);
      await mailStaff(trx, a.tenantId, pid, t, body.body, seat.full_name, 'topic');
      await audit(trx, { action: 'council.topic_created', tenantId: a.tenantId, userId: a.user.id, entityType: 'council_topic', entityId: t.id, ip: clientIp(req), details: { title: body.title } });
      return { id: t.id, number: t.number };
    });
  });

  app.post('/api/r/council/:pid/topics/:tid/comments', async (req) => {
    const a = requireResident(req);
    const { pid, tid } = parse(z.object({ pid: id, tid: id }), req.params);
    const body = parse(z.object({ body: text(8000).min(1) }), req.body);
    return tenantTx(a, async (trx) => {
      const seat = await requireSeat(trx, a.user.id, pid);
      const t = await loadTopic(trx, pid, tid);
      if (t.status !== 'open') throw new HttpError(400, 'topic_closed');
      await trx.insertInto('council_comments').values({ tenant_id: a.tenantId, topic_id: tid, author_kind: 'council', author_name: seat.full_name, user_id: a.user.id, body: body.body }).execute();
      await trx.updateTable('council_topics').set({ updated_at: new Date() }).where('id', '=', tid).execute();
      await mailCouncil(trx, a.tenantId, pid, t, body.body, seat.full_name, true, seat.member_id);
      await mailStaff(trx, a.tenantId, pid, t, body.body, seat.full_name, 'comment');
      return { ok: true };
    });
  });

  app.put('/api/r/council/:pid/topics/:tid/opinion', async (req) => {
    const a = requireResident(req);
    const { pid, tid } = parse(z.object({ pid: id, tid: id }), req.params);
    const body = parse(z.object({ opinion: z.enum(['favourable', 'unfavourable', 'abstain']), comment: text(4000).nullable().optional() }), req.body);
    return tenantTx(a, async (trx) => {
      const seat = await requireSeat(trx, a.user.id, pid);
      const t = await loadTopic(trx, pid, tid);
      if (t.kind !== 'opinion') throw new HttpError(400, 'no_opinion_requested');
      if (t.status !== 'open') throw new HttpError(400, 'topic_closed');
      await trx.insertInto('council_opinions').values({ tenant_id: a.tenantId, topic_id: tid, member_id: seat.member_id, opinion: body.opinion, comment: body.comment || null })
        .onConflict((oc) => oc.columns(['topic_id', 'member_id']).doUpdateSet({ opinion: body.opinion, comment: body.comment || null, given_at: new Date() })).execute();
      const label = { favourable: 'Favourable', unfavourable: 'Unfavourable', abstain: 'Abstains' }[body.opinion];
      await mailStaff(trx, a.tenantId, pid, t, `${label}${body.comment ? ` — ${body.comment}` : ''}`, seat.full_name, 'opinion');
      await audit(trx, { action: 'council.opinion_given', tenantId: a.tenantId, userId: a.user.id, entityType: 'council_topic', entityId: tid, ip: clientIp(req), details: { opinion: body.opinion } });
      return { ok: true };
    });
  });
}
