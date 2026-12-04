import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../audit.js';
import { config } from '../config.js';
import type { Tx } from '../db/pool.js';
import type { MembershipRole, VoteChoice } from '../db/types.js';
import { queueEmail } from '../email.js';
import { clientIp, HttpError, parse, requireReady, requireTenant, tenantTx } from '../http.js';
import { daysBetween, dateIn, formatWhen, MU_TZ, tally, type Tally } from '../meetings/engine.js';
import {
  checkProxy, getMeeting, itemVoters, meetingRules, newCode, receiptCode, refreshSuspensions, snapshotVoters, useCode,
} from '../meetings/service.js';
import { ballotReceiptEmail, decisionsEmail, formatDateFr, meetingCodeEmail, meetingNoticeEmail, proxyConfirmEmail } from '../messages.js';
import { MAJORITY_LABEL, renderMinutesPdf, renderNoticePdf } from '../pdf/meetings.js';
import { sendPdf } from './finance.js';
import { loadProperty } from './properties.js';

const MEET: MembershipRole[] = ['manager_admin', 'property_officer'];
const id = z.string().uuid();
const text = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => v || null);
const majority = z.enum(['none', 'simple', 'absolute', 'double', 'unanimity']);
const choice = z.enum(['for', 'against', 'abstain']);
/** "2026-12-20T18:00" from a form is Mauritius time; a full ISO time with an offset is kept as is. */
const when = z.string().trim().min(16).max(40).transform((v, ctx) => {
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : `${v.length === 16 ? `${v}:00` : v}+04:00`);
  if (Number.isNaN(d.getTime())) { ctx.addIssue({ code: 'custom', message: 'invalid date' }); return z.NEVER; }
  return d;
});
const pm = z.object({ id, mid: id });
const pmi = z.object({ id, mid: id, iid: id });

const managerName = async (trx: Tx, tenantId: string) => (await trx.selectFrom('tenants').select('name').where('id', '=', tenantId).executeTakeFirstOrThrow()).name;
const portalUrl = () => `${config.APP_ORIGIN}/r/meetings`;

async function itemsOf(trx: Tx, meetingId: string) {
  return trx.selectFrom('meeting_items as i').leftJoin('apportionment_keys as k', 'k.id', 'i.key_id')
    .select(['i.id', 'i.position', 'i.title', 'i.body', 'i.majority', 'i.key_id', 'k.name as key_name', 'i.status', 'i.amended', 'i.amended_text', 'i.result1', 'i.result2'])
    .where('i.meeting_id', '=', meetingId).orderBy('i.position').execute();
}

function noticeCheck(startsAt: Date, required: number, now = new Date()) {
  const days = daysBetween(dateIn(now), dateIn(startsAt));
  return { days, required, ok: days >= required };
}

async function noticePdf(trx: Tx, tenantId: string, m: { id: string; property_id: string; number: number; kind: 'ordinary' | 'extraordinary'; starts_at: Date; location: string | null; video_url: string | null; remote_voting: boolean; remote_cutoff_at: Date | null; convened_at: Date | null }, lang: 'en' | 'fr') {
  const p = await trx.selectFrom('properties').select(['name', 'code', 'address', 'proxy_max', 'proxy_free_pct']).where('id', '=', m.property_id).executeTakeFirstOrThrow();
  const docs = await trx.selectFrom('meeting_documents as md').innerJoin('documents as d', 'd.id', 'md.document_id').select('d.title').where('md.meeting_id', '=', m.id).orderBy('d.title').execute();
  const pdf = await renderNoticePdf({
    lang, managerName: await managerName(trx, tenantId), propertyName: p.name, address: p.address, number: m.number, kind: m.kind,
    when: formatWhen(m.starts_at, lang), location: m.location, videoUrl: m.video_url,
    remoteUntil: m.remote_voting && m.remote_cutoff_at ? formatWhen(m.remote_cutoff_at, lang) : null,
    sentOn: formatDateFr(dateIn(m.convened_at ?? new Date())),
    items: (await itemsOf(trx, m.id)).map((i) => ({ position: i.position, title: i.title, body: i.body, majority: i.majority, keyName: i.key_name })),
    documents: docs.map((d) => d.title), proxyMax: p.proxy_max, proxyFreePct: p.proxy_free_pct,
  });
  return { pdf, name: `convocation-${p.code}-AG${m.number}.pdf` };
}

/** Everything the minutes need, from the stored results (the minutes do not change after closing). */
async function minutesPdf(trx: Tx, tenantId: string, meetingId: string, lang: 'en' | 'fr') {
  const m = await trx.selectFrom('meetings').selectAll().where('id', '=', meetingId).executeTakeFirstOrThrow();
  const p = await trx.selectFrom('properties').select(['name', 'code', 'address']).where('id', '=', m.property_id).executeTakeFirstOrThrow();
  const voters = await trx.selectFrom('meeting_voters as v').innerJoin('units as u', 'u.id', 'v.unit_id')
    .select(['v.name', 'u.ref', 'v.weight', 'v.suspended', 'v.attendance']).where('v.meeting_id', '=', m.id).orderBy('u.ref').execute();
  const label = (v: { ref: string; name: string; weight: number }) => `${v.ref} ${v.name} (${v.weight})`;
  const eligible = voters.filter((v) => !v.suspended);
  const pick = (a: string) => eligible.filter((v) => v.attendance === a).map(label);
  const pdf = await renderMinutesPdf({
    lang, managerName: await managerName(trx, tenantId), propertyName: p.name, address: p.address, number: m.number, kind: m.kind,
    when: formatWhen(m.starts_at, lang), location: m.location, chair: m.chair_name, secretary: m.secretary_name, scrutineers: m.scrutineers, notes: m.minutes_notes,
    totalVotes: eligible.reduce((s, v) => s + v.weight, 0), members: eligible.length,
    attendance: {
      present: pick('present'), represented: pick('represented'), remote: pick('remote'), absent: pick('absent'),
      suspended: voters.filter((v) => v.suspended).map(label),
      presentVotes: eligible.filter((v) => v.attendance !== 'absent').reduce((s, v) => s + v.weight, 0),
    },
    items: (await itemsOf(trx, m.id)).map((i) => ({
      position: i.position, title: i.title, body: i.body, amendedText: i.amended ? i.amended_text : null, majority: i.majority, status: i.status, keyName: i.key_name,
      r1: (i.result1 as Tally | null) ?? null, r2: (i.result2 as Tally | null) ?? null,
    })),
  });
  return { pdf, name: `${lang === 'fr' ? 'proces-verbal' : 'minutes'}-${p.code}-AG${m.number}.pdf` };
}

export async function meetingRoutes(app: FastifyInstance) {
  const base = '/api/t/properties/:id';

  // ---------------------------------------------------------------- meeting rules of the property
  app.get(`${base}/meeting-settings`, async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const r = await meetingRules(trx, pid);
      return {
        remoteVotingEnabled: r.remote_voting_enabled, remoteVotingBasis: r.remote_voting_basis, remoteVotingBasisOn: r.remote_voting_basis_on,
        noticeDays: r.notice_days, proxyMax: r.proxy_max, proxyFreePct: r.proxy_free_pct, voteSuspensionDays: r.vote_suspension_days,
      };
    });
  });

  app.put(`${base}/meeting-settings`, async (req) => {
    const a = requireTenant(req, ['manager_admin']);
    const { id: pid } = parse(z.object({ id }), req.params);
    const b = parse(z.object({
      remoteVotingEnabled: z.boolean(), remoteVotingBasis: text(500), remoteVotingBasisOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
      noticeDays: z.coerce.number().int().min(1).max(90), proxyMax: z.coerce.number().int().min(1).max(50), proxyFreePct: z.coerce.number().int().min(1).max(100),
      voteSuspensionDays: z.coerce.number().int().min(30).max(3650),
    }), req.body);
    // remote voting has no express provision in the Code Civil: it is only switched on once its legal basis is recorded
    if (b.remoteVotingEnabled && (!b.remoteVotingBasis || !b.remoteVotingBasisOn)) throw new HttpError(400, 'remote_voting_basis_required');
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await trx.updateTable('properties').set({
        remote_voting_enabled: b.remoteVotingEnabled, remote_voting_basis: b.remoteVotingBasis, remote_voting_basis_on: b.remoteVotingBasisOn ?? null,
        notice_days: b.noticeDays, proxy_max: b.proxyMax, proxy_free_pct: b.proxyFreePct, vote_suspension_days: b.voteSuspensionDays, updated_at: new Date(),
      }).where('id', '=', pid).execute();
      await audit(trx, { action: 'meeting.settings_updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'property', entityId: pid, ip: clientIp(req), details: b });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- meetings
  app.get(`${base}/meetings`, async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      return trx.selectFrom('meetings as m')
        .select(['m.id', 'm.number', 'm.kind', 'm.title', 'm.starts_at', 'm.location', 'm.status', 'm.remote_voting', 'm.remote_cutoff_at', 'm.convened_at', 'm.closed_at',
          sql<number>`(select count(*) from meeting_items i where i.meeting_id = m.id)::int`.as('items'),
          sql<number>`(select count(*) from meeting_voters v where v.meeting_id = m.id and v.notice_ack_at is not null)::int`.as('acknowledged'),
          sql<number>`(select count(*) from meeting_voters v where v.meeting_id = m.id)::int`.as('voters'),
          sql<number>`(select count(distinct v.voter_id) from meeting_votes v where v.meeting_id = m.id and v.source = 'remote')::int`.as('remote_ballots'),
          sql<number>`(select count(*) from meeting_proxies x where x.meeting_id = m.id and x.status = 'active')::int`.as('proxies')])
        .where('m.property_id', '=', pid).orderBy('m.starts_at', 'desc').execute();
    });
  });

  const meetingFields = z.object({
    kind: z.enum(['ordinary', 'extraordinary']), title: z.string().trim().min(2).max(200), startsAt: when, location: text(300), videoUrl: text(500),
    remoteVoting: z.boolean().default(false), remoteCutoffAt: when.optional().nullable(),
  });
  async function checkRemote(trx: Tx, pid: string, b: z.infer<typeof meetingFields>) {
    if (!b.remoteVoting) return null;
    if (!(await meetingRules(trx, pid)).remote_voting_enabled) throw new HttpError(400, 'remote_voting_off');
    const cutoff = b.remoteCutoffAt ?? new Date(b.startsAt.getTime() - 24 * 3600_000);
    if (cutoff >= b.startsAt) throw new HttpError(400, 'cutoff_after_meeting');
    return cutoff;
  }

  app.post(`${base}/meetings`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid } = parse(z.object({ id }), req.params);
    const b = parse(meetingFields, req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      if (b.startsAt.getTime() < Date.now()) throw new HttpError(400, 'date_in_past');
      const cutoff = await checkRemote(trx, pid, b);
      await sql`select pg_advisory_xact_lock(hashtext(${`meeting:${pid}`}))`.execute(trx);
      const n = await trx.selectFrom('meetings').select(sql<number>`coalesce(max(number), 0)::int`.as('n')).where('property_id', '=', pid).executeTakeFirstOrThrow();
      const m = await trx.insertInto('meetings').values({
        tenant_id: a.tenantId, property_id: pid, number: n.n + 1, kind: b.kind, title: b.title, starts_at: b.startsAt, location: b.location, video_url: b.videoUrl,
        remote_voting: b.remoteVoting, remote_cutoff_at: cutoff, created_by: a.user.id,
      }).returning(['id', 'number']).executeTakeFirstOrThrow();
      await audit(trx, { action: 'meeting.created', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: m.id, ip: clientIp(req), details: { ...b } });
      return m;
    });
  });

  app.get(`${base}/meetings/:mid`, async (req) => {
    const a = requireTenant(req);
    const { id: pid, mid } = parse(pm, req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await getMeeting(trx, pid, mid);
      const rules = await meetingRules(trx, pid);
      const items = await itemsOf(trx, mid);
      const documents = await trx.selectFrom('meeting_documents as md').innerJoin('documents as d', 'd.id', 'md.document_id')
        .select(['d.id', 'd.title', 'd.category', 'd.visibility']).where('md.meeting_id', '=', mid).orderBy('d.title').execute();
      const voters = await trx.selectFrom('meeting_voters as v').innerJoin('units as u', 'u.id', 'v.unit_id')
        .select(['v.id', 'v.unit_id', 'u.ref', 'v.name', 'v.email', 'v.weight', 'v.suspended', 'v.suspended_reason', 'v.suspension_override', 'v.notice_channel', 'v.notice_sent_at',
          'v.notice_ref', 'v.notice_ack_at', 'v.attendance', 'v.notified_at', 'v.notified_channel',
          sql<boolean>`exists(select 1 from meeting_votes x where x.voter_id = v.id and x.source = 'remote')`.as('remote_voted')])
        .where('v.meeting_id', '=', mid).orderBy('u.ref').execute();
      const proxies = await trx.selectFrom('meeting_proxies as x').innerJoin('meeting_voters as g', 'g.id', 'x.grantor_id').innerJoin('units as u', 'u.id', 'g.unit_id')
        .select(['x.id', 'x.grantor_id', 'u.ref as grantor_ref', 'g.name as grantor_name', 'g.weight as grantor_weight', 'x.holder_voter_id', 'x.holder_name', 'x.instructions', 'x.source', 'x.status', 'x.created_at', 'x.revoked_at'])
        .where('x.meeting_id', '=', mid).orderBy('x.created_at').execute();
      return { meeting: m, items, documents, voters, proxies, rules: { remoteVotingEnabled: rules.remote_voting_enabled, noticeDays: rules.notice_days, proxyMax: rules.proxy_max, proxyFreePct: rules.proxy_free_pct }, notice: noticeCheck(m.starts_at, rules.notice_days) };
    });
  });

  app.patch(`${base}/meetings/:mid`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid } = parse(pm, req.params);
    const b = parse(meetingFields.partial().extend({ videoUrl: text(500) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await getMeeting(trx, pid, mid);
      if (m.status === 'draft') {
        const merged = {
          kind: b.kind ?? m.kind, title: b.title ?? m.title, startsAt: b.startsAt ?? m.starts_at, location: b.location !== undefined ? b.location : m.location,
          videoUrl: b.videoUrl !== undefined ? b.videoUrl : m.video_url, remoteVoting: b.remoteVoting ?? m.remote_voting,
          remoteCutoffAt: b.remoteCutoffAt !== undefined ? b.remoteCutoffAt : (b.startsAt ? null : m.remote_cutoff_at),
        };
        const cutoff = await checkRemote(trx, pid, merged);
        await trx.updateTable('meetings').set({
          kind: merged.kind, title: merged.title, starts_at: merged.startsAt, location: merged.location, video_url: merged.videoUrl,
          remote_voting: merged.remoteVoting, remote_cutoff_at: cutoff, updated_at: new Date(),
        }).where('id', '=', mid).execute();
      } else if (m.status === 'convened' || m.status === 'in_progress') {
        // once the notice is sent, only the video link can still change (anything else needs a new notice)
        if (Object.keys(b).some((k) => k !== 'videoUrl')) throw new HttpError(409, 'already_convened');
        await trx.updateTable('meetings').set({ video_url: b.videoUrl ?? null, updated_at: new Date() }).where('id', '=', mid).execute();
      } else throw new HttpError(409, 'meeting_closed');
      await audit(trx, { action: 'meeting.updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: b });
      return { ok: true };
    });
  });

  app.post(`${base}/meetings/:mid/cancel`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid } = parse(pm, req.params);
    const b = parse(z.object({ reason: z.string().trim().min(3).max(500) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await getMeeting(trx, pid, mid);
      if (m.status !== 'draft' && m.status !== 'convened') throw new HttpError(409, 'cannot_cancel');
      await trx.updateTable('meetings').set({ status: 'cancelled', cancel_reason: b.reason, updated_at: new Date() }).where('id', '=', mid).execute();
      await audit(trx, { action: 'meeting.cancelled', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: b });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- agenda
  const itemFields = z.object({ title: z.string().trim().min(2).max(300), body: text(5000), majority, keyId: id.optional().nullable() });
  async function checkKey(trx: Tx, pid: string, keyId: string | null | undefined) {
    if (!keyId) return null;
    const k = await trx.selectFrom('apportionment_keys').select(['id', 'is_general']).where('id', '=', keyId).where('property_id', '=', pid).executeTakeFirst();
    if (!k) throw new HttpError(400, 'invalid_key');
    return k.is_general ? null : k.id;
  }
  async function draftOnly(trx: Tx, pid: string, mid: string) {
    const m = await getMeeting(trx, pid, mid);
    if (m.status !== 'draft') throw new HttpError(409, 'already_convened');
    return m;
  }

  app.post(`${base}/meetings/:mid/items`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid } = parse(pm, req.params);
    const b = parse(itemFields, req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await draftOnly(trx, pid, mid);
      const n = await trx.selectFrom('meeting_items').select(sql<number>`coalesce(max(position), 0)::int`.as('n')).where('meeting_id', '=', mid).executeTakeFirstOrThrow();
      const i = await trx.insertInto('meeting_items').values({ tenant_id: a.tenantId, meeting_id: mid, position: n.n + 1, title: b.title, body: b.body, majority: b.majority, key_id: await checkKey(trx, pid, b.keyId) })
        .returning('id').executeTakeFirstOrThrow();
      return i;
    });
  });

  app.patch(`${base}/meetings/:mid/items/:iid`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid, iid } = parse(pmi, req.params);
    const b = parse(itemFields.partial().extend({ position: z.coerce.number().int().min(1).optional() }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await draftOnly(trx, pid, mid);
      const items = await trx.selectFrom('meeting_items').select(['id', 'position']).where('meeting_id', '=', mid).orderBy('position').execute();
      if (!items.some((i) => i.id === iid)) throw new HttpError(404, 'not_found');
      const set: Record<string, unknown> = { updated_at: new Date() };
      if (b.title) set.title = b.title;
      if (b.body !== undefined) set.body = b.body;
      if (b.majority) set.majority = b.majority;
      if (b.keyId !== undefined) set.key_id = await checkKey(trx, pid, b.keyId);
      await trx.updateTable('meeting_items').set(set).where('id', '=', iid).execute();
      if (b.position) {
        const order = items.filter((i) => i.id !== iid).map((i) => i.id);
        order.splice(Math.min(b.position, order.length + 1) - 1, 0, iid);
        for (const [n, itemId] of order.entries()) await trx.updateTable('meeting_items').set({ position: n + 1 }).where('id', '=', itemId).execute();
      }
      return { ok: true };
    });
  });

  app.delete(`${base}/meetings/:mid/items/:iid`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid, iid } = parse(pmi, req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await draftOnly(trx, pid, mid);
      await trx.deleteFrom('meeting_items').where('id', '=', iid).where('meeting_id', '=', mid).execute();
      const rest = await trx.selectFrom('meeting_items').select('id').where('meeting_id', '=', mid).orderBy('position').execute();
      for (const [n, i] of rest.entries()) await trx.updateTable('meeting_items').set({ position: n + 1 }).where('id', '=', i.id).execute();
      return { ok: true };
    });
  });

  // meeting pack: documents shared with residents
  app.put(`${base}/meetings/:mid/documents`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid } = parse(pm, req.params);
    const b = parse(z.object({ documentIds: z.array(id).max(50) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await getMeeting(trx, pid, mid);
      if (m.status !== 'draft' && m.status !== 'convened') throw new HttpError(409, 'meeting_closed');
      const docs = b.documentIds.length
        ? await trx.selectFrom('documents').select(['id', 'visibility']).where('id', 'in', b.documentIds).where('property_id', '=', pid).where('status', '=', 'active').execute() : [];
      if (docs.length !== new Set(b.documentIds).size) throw new HttpError(400, 'invalid_document');
      if (docs.some((d) => d.visibility !== 'residents')) throw new HttpError(400, 'document_not_shared');
      await trx.deleteFrom('meeting_documents').where('meeting_id', '=', mid).execute();
      if (docs.length) await trx.insertInto('meeting_documents').values(docs.map((d) => ({ meeting_id: mid, document_id: d.id, tenant_id: a.tenantId }))).execute();
      await audit(trx, { action: 'meeting.documents_updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: b });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- notice (convocation), art. 664-26
  app.post(`${base}/meetings/:mid/convene`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid } = parse(pm, req.params);
    return tenantTx(a, async (trx) => {
      const property = await loadProperty(trx, a.membership, pid);
      const m = await draftOnly(trx, pid, mid);
      const rules = await meetingRules(trx, pid);
      const check = noticeCheck(m.starts_at, rules.notice_days);
      if (!check.ok) throw new HttpError(400, 'notice_too_late', check);
      const items = await itemsOf(trx, mid);
      if (!items.length) throw new HttpError(400, 'agenda_empty');
      if (m.remote_voting && !rules.remote_voting_enabled) throw new HttpError(400, 'remote_voting_off');
      await snapshotVoters(trx, a.tenantId, m);
      const now = new Date();
      await trx.updateTable('meetings').set({ status: 'convened', convened_at: now, updated_at: now }).where('id', '=', mid).execute();
      const manager = await managerName(trx, a.tenantId);
      const docs = await trx.selectFrom('meeting_documents').select(sql<number>`count(*)::int`.as('n')).where('meeting_id', '=', mid).executeTakeFirstOrThrow();
      const voters = await trx.selectFrom('meeting_voters').select(['id', 'name', 'email', 'language', 'suspended', 'suspended_reason']).where('meeting_id', '=', mid).execute();
      let emailed = 0;
      for (const v of voters) {
        if (!v.email) continue;
        const lang = v.language;
        const mail = meetingNoticeEmail(lang, {
          name: v.name, propertyName: property.name, managerName: manager, number: m.number, kind: m.kind, when: formatWhen(m.starts_at, lang), location: m.location, videoUrl: m.video_url,
          agenda: items.map((i) => ({ position: i.position, title: i.title, majority: i.majority === 'none' ? '' : MAJORITY_LABEL[i.majority][lang === 'fr' ? 1 : 0] })),
          remoteUntil: m.remote_voting && m.remote_cutoff_at ? formatWhen(m.remote_cutoff_at, lang) : null, documents: docs.n,
          suspended: v.suspended ? v.suspended_reason : null, url: portalUrl(),
        });
        await queueEmail(trx, { tenantId: a.tenantId, to: v.email, ...mail, kind: 'meeting_notice', entityType: 'meeting', entityId: mid });
        await trx.updateTable('meeting_voters').set({ notice_channel: 'email', notice_sent_at: now }).where('id', '=', v.id).execute();
        emailed++;
      }
      await audit(trx, { action: 'meeting.convened', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: { days: check.days, voters: voters.length, emailed } });
      return { voters: voters.length, emailed, toPost: voters.length - emailed, suspended: voters.filter((v) => v.suspended).length, days: check.days };
    });
  });

  app.get(`${base}/meetings/:mid/notice.pdf`, async (req, reply) => {
    const a = requireTenant(req);
    const { id: pid, mid } = parse(pm, req.params);
    const { lang } = parse(z.object({ lang: z.enum(['en', 'fr']).default('fr') }), req.query);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await getMeeting(trx, pid, mid);
      const r = await noticePdf(trx, a.tenantId, m, lang);
      return sendPdf(reply, r.pdf, r.name);
    });
  });

  // a voter's notice (posted, hand-delivered, receipt), attendance, suspension override, notification
  app.patch(`${base}/meetings/:mid/voters/:vid`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid, vid } = parse(z.object({ id, mid: id, vid: id }), req.params);
    const b = parse(z.object({
      noticeChannel: z.enum(['email', 'post', 'hand']).optional(), noticeSentOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), noticeRef: text(200),
      attendance: z.enum(['absent', 'present', 'represented', 'remote']).optional(),
      liftSuspension: text(300), restoreSuspension: z.boolean().optional(), notifiedChannel: z.enum(['post', 'hand']).optional(),
    }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await getMeeting(trx, pid, mid);
      const v = await trx.selectFrom('meeting_voters').selectAll().where('id', '=', vid).where('meeting_id', '=', mid).executeTakeFirst();
      if (!v) throw new HttpError(404, 'not_found');
      const set: Record<string, unknown> = {};
      if (b.noticeChannel) set.notice_channel = b.noticeChannel;
      if (b.noticeSentOn) set.notice_sent_at = new Date(`${b.noticeSentOn}T12:00:00+04:00`);
      if (b.noticeRef !== undefined) set.notice_ref = b.noticeRef;
      if (b.attendance) {
        if (m.status !== 'in_progress') throw new HttpError(409, 'meeting_not_open');
        const remote = await trx.selectFrom('meeting_votes').select('id').where('voter_id', '=', vid).where('source', '=', 'remote').executeTakeFirst();
        if (b.attendance === 'remote' && !remote) throw new HttpError(400, 'no_remote_ballot');
        if (b.attendance === 'represented' && !(await trx.selectFrom('meeting_proxies').select('id').where('grantor_id', '=', vid).where('status', '=', 'active').executeTakeFirst())) {
          throw new HttpError(400, 'no_proxy');
        }
        set.attendance = b.attendance;
      }
      if (b.liftSuspension) Object.assign(set, { suspended: false, suspension_override: b.liftSuspension });
      if (b.restoreSuspension) set.suspension_override = null;
      if (b.notifiedChannel) Object.assign(set, { notified_at: new Date(), notified_channel: b.notifiedChannel });
      if (Object.keys(set).length) await trx.updateTable('meeting_voters').set(set).where('id', '=', vid).execute();
      if (b.restoreSuspension) await refreshSuspensions(trx, m);
      await audit(trx, { action: 'meeting.voter_updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: { voterId: vid, unitId: v.unit_id, ...b } });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- proxies recorded by staff (paper), art. 664-32
  const proxyFields = z.object({
    holderVoterId: id.optional().nullable(), holderName: z.string().trim().max(200).optional().nullable(), holderIsStaff: z.boolean().default(false),
    instructions: z.record(id, choice).default({}),
  });
  async function saveProxy(trx: Tx, tenantId: string, userId: string, m: { id: string; property_id: string }, grantorId: string, b: z.infer<typeof proxyFields>, source: 'portal' | 'paper') {
    if (!b.holderVoterId && !b.holderName) throw new HttpError(400, 'invalid_holder');
    const itemIds = new Set((await trx.selectFrom('meeting_items').select('id').where('meeting_id', '=', m.id).where('majority', '!=', 'none').execute()).map((i) => i.id));
    if (Object.keys(b.instructions).some((k) => !itemIds.has(k))) throw new HttpError(400, 'invalid_item');
    const ok = await checkProxy(trx, tenantId, m.id, m.property_id, { grantorId, holderVoterId: b.holderVoterId ?? null, holderName: b.holderName ?? '', holderIsStaff: b.holderIsStaff });
    await trx.updateTable('meeting_proxies').set({ status: 'revoked', revoked_at: new Date() }).where('grantor_id', '=', grantorId).where('status', '=', 'active').execute();
    return trx.insertInto('meeting_proxies').values({
      tenant_id: tenantId, meeting_id: m.id, grantor_id: grantorId, holder_voter_id: b.holderVoterId ?? null, holder_name: ok.holderName,
      instructions: JSON.stringify(b.instructions), source, created_by: userId,
    }).returning('id').executeTakeFirstOrThrow();
  }

  app.post(`${base}/meetings/:mid/proxies`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid } = parse(pm, req.params);
    const b = parse(proxyFields.extend({ grantorId: id }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await getMeeting(trx, pid, mid);
      if (m.status !== 'convened' && m.status !== 'in_progress') throw new HttpError(409, 'meeting_not_convened');
      const p = await saveProxy(trx, a.tenantId, a.user.id, m, b.grantorId, b, 'paper');
      if (m.status === 'in_progress') await trx.updateTable('meeting_voters').set({ attendance: 'represented' }).where('id', '=', b.grantorId).execute();
      await audit(trx, { action: 'meeting.proxy_recorded', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: b });
      return p;
    });
  });

  app.post(`${base}/meetings/:mid/proxies/:xid/revoke`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid, xid } = parse(z.object({ id, mid: id, xid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await getMeeting(trx, pid, mid);
      if (m.status !== 'convened' && m.status !== 'in_progress') throw new HttpError(409, 'meeting_not_convened');
      const x = await trx.updateTable('meeting_proxies').set({ status: 'revoked', revoked_at: new Date() }).where('id', '=', xid).where('meeting_id', '=', mid).where('status', '=', 'active')
        .returning('grantor_id').executeTakeFirst();
      if (!x) throw new HttpError(404, 'not_found');
      await trx.updateTable('meeting_voters').set({ attendance: 'absent' }).where('id', '=', x.grantor_id).where('attendance', '=', 'represented').execute();
      await audit(trx, { action: 'meeting.proxy_revoked', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: { proxyId: xid } });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- the meeting
  app.post(`${base}/meetings/:mid/open`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid } = parse(pm, req.params);
    const b = parse(z.object({ chairName: text(200), secretaryName: text(200), scrutineers: text(300) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await getMeeting(trx, pid, mid);
      if (m.status !== 'convened') throw new HttpError(409, 'meeting_not_convened');
      await refreshSuspensions(trx, m);
      // remote ballots and proxies decide the attendance of those owners; the others are marked present in the room
      await trx.updateTable('meeting_voters').set({ attendance: 'represented' }).where('meeting_id', '=', mid)
        .where('id', 'in', trx.selectFrom('meeting_proxies').select('grantor_id').where('meeting_id', '=', mid).where('status', '=', 'active')).execute();
      await trx.updateTable('meeting_voters').set({ attendance: 'remote' }).where('meeting_id', '=', mid)
        .where('id', 'in', trx.selectFrom('meeting_votes').select('voter_id').where('meeting_id', '=', mid).where('source', '=', 'remote')).execute();
      await trx.updateTable('meetings').set({ status: 'in_progress', opened_at: new Date(), chair_name: b.chairName, secretary_name: b.secretaryName, scrutineers: b.scrutineers, updated_at: new Date() })
        .where('id', '=', mid).execute();
      await audit(trx, { action: 'meeting.opened', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: b });
      return { ok: true };
    });
  });

  app.post(`${base}/meetings/:mid/items/:iid/amend`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid, iid } = parse(pmi, req.params);
    const b = parse(z.object({ text: z.string().trim().min(3).max(5000) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await getMeeting(trx, pid, mid);
      if (m.status !== 'in_progress') throw new HttpError(409, 'meeting_not_open');
      const i = await trx.updateTable('meeting_items').set({ amended: true, amended_text: b.text, updated_at: new Date() }).where('id', '=', iid).where('meeting_id', '=', mid).where('status', '=', 'pending')
        .returning('id').executeTakeFirst();
      if (!i) throw new HttpError(409, 'already_voted');
      await audit(trx, { action: 'meeting.item_amended', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: { itemId: iid, ...b } });
      return { ok: true };
    });
  });

  async function loadItem(trx: Tx, mid: string, iid: string) {
    const i = await trx.selectFrom('meeting_items').selectAll().where('id', '=', iid).where('meeting_id', '=', mid).executeTakeFirst();
    if (!i) throw new HttpError(404, 'not_found');
    return i;
  }

  app.get(`${base}/meetings/:mid/items/:iid/tally`, async (req) => {
    const a = requireTenant(req);
    const { id: pid, mid, iid } = parse(pmi, req.params);
    const { round } = parse(z.object({ round: z.coerce.number().int().min(1).max(2).default(1) }), req.query);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await getMeeting(trx, pid, mid);
      const i = await loadItem(trx, mid, iid);
      const voters = await itemVoters(trx, mid, pid, i, round as 1 | 2);
      return { voters, tally: tally(i.majority, round as 1 | 2, voters) };
    });
  });

  /** Votes in the room "by exception": everyone present or represented votes for, except those listed against / abstaining / not voting. */
  app.post(`${base}/meetings/:mid/items/:iid/votes`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid, iid } = parse(pmi, req.params);
    const b = parse(z.object({ round: z.union([z.literal(1), z.literal(2)]).default(1), against: z.array(id).default([]), abstain: z.array(id).default([]), notVoting: z.array(id).default([]) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await getMeeting(trx, pid, mid);
      if (m.status !== 'in_progress') throw new HttpError(409, 'meeting_not_open');
      const i = await loadItem(trx, mid, iid);
      if (i.majority === 'none') throw new HttpError(400, 'no_vote_needed');
      if (b.round === 1 && i.result2) throw new HttpError(409, 'already_voted');
      if (b.round === 2 && i.status !== 'second_vote' && !i.result2) throw new HttpError(400, 'no_second_vote');
      const voters = await itemVoters(trx, mid, pid, i, b.round);
      const against = new Set(b.against);
      const abstain = new Set(b.abstain);
      const notVoting = new Set(b.notVoting);
      await trx.deleteFrom('meeting_votes').where('item_id', '=', iid).where('round', '=', b.round).where('source', '!=', 'remote').execute();
      const rows: { voter_id: string; choice: VoteChoice; source: 'proxy' | 'room' }[] = [];
      for (const v of voters) {
        if (v.weight <= 0 || v.suspended || v.attendance === 'absent' || v.fixed === 'remote') continue;
        if (v.fixed === 'proxy' && v.choice) { rows.push({ voter_id: v.id, choice: v.choice, source: 'proxy' }); continue; }
        if (notVoting.has(v.id)) continue;
        rows.push({ voter_id: v.id, choice: against.has(v.id) ? 'against' : abstain.has(v.id) ? 'abstain' : 'for', source: 'room' });
      }
      if (rows.length) {
        await trx.insertInto('meeting_votes').values(rows.map((r) => ({ ...r, tenant_id: a.tenantId, meeting_id: mid, item_id: iid, round: b.round, cast_by: a.user.id })))
          .onConflict((oc) => oc.columns(['item_id', 'voter_id', 'round']).doUpdateSet((eb) => ({ choice: eb.ref('excluded.choice'), source: eb.ref('excluded.source'), cast_by: eb.ref('excluded.cast_by'), cast_at: new Date() })))
          .execute();
      }
      const t = tally(i.majority, b.round, await itemVoters(trx, mid, pid, i, b.round));
      const status = b.round === 1 ? (t.adopted ? 'adopted' : t.secondVote ? 'second_vote' : 'rejected') : (t.adopted ? 'adopted' : 'rejected');
      await trx.updateTable('meeting_items').set({ status, ...(b.round === 1 ? { result1: JSON.stringify(t) } : { result2: JSON.stringify(t) }), updated_at: new Date() }).where('id', '=', iid).execute();
      await audit(trx, { action: 'meeting.vote_recorded', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: { itemId: iid, ...b, status, for: t.forVotes, against: t.againstVotes, abstain: t.abstainVotes } });
      return { status, tally: t };
    });
  });

  app.post(`${base}/meetings/:mid/items/:iid/skip`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid, iid } = parse(pmi, req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await getMeeting(trx, pid, mid);
      if (m.status !== 'in_progress') throw new HttpError(409, 'meeting_not_open');
      await loadItem(trx, mid, iid);
      await trx.deleteFrom('meeting_votes').where('item_id', '=', iid).where('source', '!=', 'remote').execute();
      await trx.updateTable('meeting_items').set({ status: 'not_voted', result1: null, result2: null, updated_at: new Date() }).where('id', '=', iid).execute();
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- close: minutes and notification to those opposing or absent (art. 664-42 / 664-114)
  app.post(`${base}/meetings/:mid/close`, async (req) => {
    const a = requireTenant(req, MEET);
    const { id: pid, mid } = parse(pm, req.params);
    const b = parse(z.object({ notes: text(5000), language: z.enum(['en', 'fr']).default('fr'), notify: z.boolean().default(true) }), req.body);
    return tenantTx(a, async (trx) => {
      const property = await loadProperty(trx, a.membership, pid);
      const m = await getMeeting(trx, pid, mid);
      if (m.status !== 'in_progress') throw new HttpError(409, 'meeting_not_open');
      await trx.updateTable('meeting_items').set({ status: 'not_voted' }).where('meeting_id', '=', mid).where('majority', '!=', 'none').where('status', '=', 'pending').execute();
      await trx.updateTable('meeting_items').set({ status: 'rejected' }).where('meeting_id', '=', mid).where('status', '=', 'second_vote').execute();
      const now = new Date();
      await trx.updateTable('meetings').set({ status: 'closed', closed_at: now, minutes_notes: b.notes, updated_at: now }).where('id', '=', mid).execute();
      // the minutes go to the property's documents, shared with the residents
      const r = await minutesPdf(trx, a.tenantId, mid, b.language);
      const doc = await trx.insertInto('documents').values({
        tenant_id: a.tenantId, property_id: pid, category: 'minutes', visibility: 'residents', uploaded_by: a.user.id,
        title: b.language === 'fr' ? `Procès-verbal de l'AG n° ${m.number} du ${formatDateFr(dateIn(m.starts_at))}` : `Minutes of general meeting no. ${m.number} of ${formatDateFr(dateIn(m.starts_at))}`,
        file_name: r.name, mime_type: 'application/pdf', size_bytes: r.pdf.length, sha256: createHash('sha256').update(r.pdf).digest('hex'),
      }).returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('document_blobs').values({ document_id: doc.id, tenant_id: a.tenantId, content: r.pdf }).execute();
      await trx.updateTable('meetings').set({ minutes_document_id: doc.id }).where('id', '=', mid).execute();

      const items = await itemsOf(trx, mid);
      const opposing = new Set<string>();
      for (const i of items) {
        if (i.status !== 'adopted') continue;
        const t = (i.result2 ?? i.result1) as Tally | null;
        for (const x of t?.against ?? []) opposing.add(x.id);
      }
      const voters = await trx.selectFrom('meeting_voters').select(['id', 'name', 'email', 'language', 'attendance', 'suspended']).where('meeting_id', '=', mid).execute();
      const targets = voters.filter((v) => v.attendance === 'absent' || opposing.has(v.id));
      let emailed = 0;
      if (b.notify) {
        for (const v of targets) {
          if (!v.email) continue;
          const fr = v.language === 'fr';
          const lines = items.filter((i) => i.majority !== 'none').map((i) => `${i.position}. ${i.title} — ${fr
            ? ({ adopted: 'adoptée', rejected: 'rejetée', not_voted: 'non votée' } as Record<string, string>)[i.status] ?? i.status
            : ({ adopted: 'adopted', rejected: 'rejected', not_voted: 'not voted' } as Record<string, string>)[i.status] ?? i.status}`);
          const mail = decisionsEmail(v.language, { name: v.name, propertyName: property.name, number: m.number, heldOn: formatDateFr(dateIn(m.starts_at)), reason: v.attendance === 'absent' ? 'absent' : 'opposing', lines, url: `${config.APP_ORIGIN}/r/documents` });
          await queueEmail(trx, { tenantId: a.tenantId, to: v.email, ...mail, kind: 'meeting_decisions', entityType: 'meeting', entityId: mid });
          await trx.updateTable('meeting_voters').set({ notified_at: now, notified_channel: 'email' }).where('id', '=', v.id).execute();
          emailed++;
        }
      }
      await audit(trx, { action: 'meeting.closed', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: { notify: b.notify, toNotify: targets.length, emailed } });
      return { minutesDocumentId: doc.id, toNotify: targets.length, emailed, toPost: targets.length - emailed };
    });
  });

  app.get(`${base}/meetings/:mid/minutes.pdf`, async (req, reply) => {
    const a = requireTenant(req);
    const { id: pid, mid } = parse(pm, req.params);
    const { lang } = parse(z.object({ lang: z.enum(['en', 'fr']).default('fr') }), req.query);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const m = await getMeeting(trx, pid, mid);
      if (m.status !== 'in_progress' && m.status !== 'closed') throw new HttpError(409, 'meeting_not_open');
      const r = await minutesPdf(trx, a.tenantId, mid, lang);
      return sendPdf(reply, r.pdf, r.name);
    });
  });

  // ================================================================ residents' portal
  function resident(req: FastifyRequest) {
    const a = requireReady(req);
    if (!a.tenantId || !a.membership) throw new HttpError(403, 'no_tenant_selected');
    return a as typeof a & { tenantId: string };
  }
  /** The voter rows of the signed-in owner (their units in meetings that have been convened). */
  async function myVoter(trx: Tx, userId: string, meetingId: string, voterId: string) {
    const v = await trx.selectFrom('meeting_voters as v').innerJoin('unit_residents as r', 'r.id', 'v.resident_id').innerJoin('meetings as m', 'm.id', 'v.meeting_id')
      .innerJoin('units as u', 'u.id', 'v.unit_id').innerJoin('properties as p', 'p.id', 'm.property_id')
      .select(['v.id', 'v.name', 'v.email', 'v.language', 'v.weight', 'v.suspended', 'v.unit_id', 'u.ref', 'm.id as meeting_id', 'm.property_id', 'm.number', 'm.status', 'm.starts_at',
        'm.remote_voting', 'm.remote_cutoff_at', 'p.name as property_name', 'p.remote_voting_enabled'])
      .where('v.id', '=', voterId).where('v.meeting_id', '=', meetingId).where('r.user_id', '=', userId).where('r.status', '=', 'active').executeTakeFirst();
    if (!v || v.status === 'draft' || v.status === 'cancelled') throw new HttpError(404, 'not_found');
    return v;
  }
  const remoteOpen = (v: { status: string; remote_voting: boolean; remote_voting_enabled: boolean; remote_cutoff_at: Date | null }) =>
    v.status === 'convened' && v.remote_voting && v.remote_voting_enabled && !!v.remote_cutoff_at && v.remote_cutoff_at.getTime() > Date.now();

  app.get('/api/r/meetings', async (req) => {
    const a = resident(req);
    return tenantTx(a, async (trx) => {
      const mine = await trx.selectFrom('meeting_voters as v').innerJoin('unit_residents as r', 'r.id', 'v.resident_id').innerJoin('meetings as m', 'm.id', 'v.meeting_id')
        .innerJoin('units as u', 'u.id', 'v.unit_id').innerJoin('properties as p', 'p.id', 'm.property_id')
        .select(['v.id as voter_id', 'v.weight', 'v.suspended', 'v.suspended_reason', 'v.notice_ack_at', 'v.attendance', 'u.ref', 'm.id', 'm.number', 'm.kind', 'm.title', 'm.starts_at', 'm.location',
          'm.video_url', 'm.status', 'm.remote_voting', 'm.remote_cutoff_at', 'm.minutes_document_id', 'm.property_id', 'p.name as property_name', 'p.remote_voting_enabled'])
        .where('r.user_id', '=', a.user.id).where('r.status', '=', 'active').where('m.status', 'in', ['convened', 'in_progress', 'closed'])
        .where('m.starts_at', '>', new Date(Date.now() - 400 * 86_400_000)).orderBy('m.starts_at', 'desc').execute();
      const out = [];
      for (const m of mine) {
        const items = (await itemsOf(trx, m.id)).map((i) => ({ id: i.id, position: i.position, title: i.title, body: i.body, majority: i.majority, keyName: i.key_name, status: m.status === 'closed' ? i.status : null }));
        const documents = await trx.selectFrom('meeting_documents as md').innerJoin('documents as d', 'd.id', 'md.document_id').select(['d.id', 'd.title']).where('md.meeting_id', '=', m.id).execute();
        const votes = await trx.selectFrom('meeting_votes').select(['item_id', 'choice', 'receipt_code', 'cast_at']).where('voter_id', '=', m.voter_id).where('source', '=', 'remote').execute();
        const proxy = await trx.selectFrom('meeting_proxies').select(['id', 'holder_name', 'instructions', 'created_at']).where('grantor_id', '=', m.voter_id).where('status', '=', 'active').executeTakeFirst();
        const holders = await trx.selectFrom('meeting_voters as v').innerJoin('units as u', 'u.id', 'v.unit_id').select(['v.id', 'u.ref', 'v.name'])
          .where('v.meeting_id', '=', m.id).where('v.id', '!=', m.voter_id).orderBy('u.ref').execute();
        out.push({
          ...m, items, documents, votes, proxy: proxy ?? null, holders,
          remoteOpen: remoteOpen(m), proxyOpen: m.status === 'convened' && m.starts_at.getTime() > Date.now(),
        });
      }
      return out;
    });
  });

  app.get('/api/r/meetings/:mid/notice.pdf', async (req, reply) => {
    const a = resident(req);
    const { mid } = parse(z.object({ mid: id }), req.params);
    const { voterId } = parse(z.object({ voterId: id }), req.query);
    return tenantTx(a, async (trx) => {
      const v = await myVoter(trx, a.user.id, mid, voterId);
      const m = await trx.selectFrom('meetings').selectAll().where('id', '=', v.meeting_id).executeTakeFirstOrThrow();
      const r = await noticePdf(trx, a.tenantId, m, v.language);
      return sendPdf(reply, r.pdf, r.name);
    });
  });

  // proof of receipt of the notice
  app.post('/api/r/meetings/:mid/ack', async (req) => {
    const a = resident(req);
    const { mid } = parse(z.object({ mid: id }), req.params);
    const { voterId } = parse(z.object({ voterId: id }), req.body);
    return tenantTx(a, async (trx) => {
      const v = await myVoter(trx, a.user.id, mid, voterId);
      await trx.updateTable('meeting_voters').set({ notice_ack_at: new Date() }).where('id', '=', v.id).where('notice_ack_at', 'is', null).execute();
      await audit(trx, { action: 'meeting.notice_acknowledged', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: { voterId } });
      return { ok: true };
    });
  });

  app.post('/api/r/meetings/:mid/code', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const a = resident(req);
    const { mid } = parse(z.object({ mid: id }), req.params);
    const b = parse(z.object({ voterId: id, purpose: z.enum(['ballot', 'proxy']) }), req.body);
    return tenantTx(a, async (trx) => {
      const v = await myVoter(trx, a.user.id, mid, b.voterId);
      if (b.purpose === 'ballot' && !remoteOpen(v)) throw new HttpError(409, 'remote_voting_closed');
      if (b.purpose === 'proxy' && (v.status !== 'convened' || v.starts_at.getTime() < Date.now())) throw new HttpError(409, 'meeting_started');
      const code = await newCode(trx, a.tenantId, v.id, a.user.id);
      const mail = meetingCodeEmail(v.language, { name: v.name, propertyName: v.property_name, number: v.number, code, purpose: b.purpose });
      await queueEmail(trx, { tenantId: a.tenantId, to: a.user.email, ...mail, kind: 'meeting_code', entityType: 'meeting', entityId: mid });
      return { sentTo: a.user.email.replace(/^(.).*(@.*)$/, '$1…$2') };
    });
  });

  app.post('/api/r/meetings/:mid/ballot', async (req) => {
    const a = resident(req);
    const { mid } = parse(z.object({ mid: id }), req.params);
    const b = parse(z.object({ voterId: id, code: z.string().trim().min(6).max(6), timeZone: z.string().max(60).default(MU_TZ), choices: z.record(id, choice) }), req.body);
    return tenantTx(a, async (trx) => {
      const v = await myVoter(trx, a.user.id, mid, b.voterId);
      if (!remoteOpen(v)) throw new HttpError(409, 'remote_voting_closed');
      const items = (await itemsOf(trx, mid)).filter((i) => i.majority !== 'none');
      if (items.some((i) => !b.choices[i.id]) || Object.keys(b.choices).length !== items.length) throw new HttpError(400, 'ballot_incomplete');
      if (await trx.selectFrom('meeting_proxies').select('id').where('grantor_id', '=', v.id).where('status', '=', 'active').executeTakeFirst()) throw new HttpError(409, 'proxy_active');
      await useCode(trx, v.id, a.user.id, b.code);
      let tz = b.timeZone;
      try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { tz = MU_TZ; }
      const receipt = receiptCode();
      const now = new Date();
      await trx.deleteFrom('meeting_votes').where('voter_id', '=', v.id).where('source', '=', 'remote').execute();
      await trx.insertInto('meeting_votes').values(items.map((i) => ({
        tenant_id: a.tenantId, meeting_id: mid, item_id: i.id, voter_id: v.id, round: 1, choice: b.choices[i.id]!, source: 'remote' as const, receipt_code: receipt, time_zone: tz, cast_by: a.user.id, cast_at: now,
      }))).execute();
      await trx.updateTable('meeting_voters').set({ notice_ack_at: now }).where('id', '=', v.id).where('notice_ack_at', 'is', null).execute();
      const fr = v.language === 'fr';
      const word = (c: VoteChoice) => (fr ? { for: 'Pour', against: 'Contre', abstain: 'Abstention' } : { for: 'For', against: 'Against', abstain: 'Abstain' })[c];
      const mail = ballotReceiptEmail(v.language, {
        name: v.name, propertyName: v.property_name, unitRef: v.ref, number: v.number, receipt, castAt: formatWhen(now, v.language, tz), until: formatWhen(v.remote_cutoff_at!, v.language, tz),
        lines: items.map((i) => `${i.position}. ${i.title} — ${word(b.choices[i.id]!)}`), url: portalUrl(),
      });
      await queueEmail(trx, { tenantId: a.tenantId, to: a.user.email, ...mail, kind: 'meeting_ballot_receipt', entityType: 'meeting', entityId: mid });
      await audit(trx, { action: 'meeting.remote_ballot', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: { voterId: v.id, receipt, timeZone: tz } });
      return { receipt, castAt: now, timeZone: tz };
    });
  });

  app.post('/api/r/meetings/:mid/proxy', async (req) => {
    const a = resident(req);
    const { mid } = parse(z.object({ mid: id }), req.params);
    const b = parse(proxyFields.extend({ voterId: id, code: z.string().trim().min(6).max(6) }), req.body);
    return tenantTx(a, async (trx) => {
      const v = await myVoter(trx, a.user.id, mid, b.voterId);
      if (v.status !== 'convened' || v.starts_at.getTime() < Date.now()) throw new HttpError(409, 'meeting_started');
      const m = await trx.selectFrom('meetings').select(['id', 'property_id']).where('id', '=', mid).executeTakeFirstOrThrow();
      // check the rules first, so that a refused proxy does not use up the code
      await checkProxy(trx, a.tenantId, mid, m.property_id, { grantorId: v.id, holderVoterId: b.holderVoterId ?? null, holderName: b.holderName ?? '', holderIsStaff: b.holderIsStaff });
      await useCode(trx, v.id, a.user.id, b.code);
      const p = await saveProxy(trx, a.tenantId, a.user.id, m, v.id, b, 'portal');
      const saved = await trx.selectFrom('meeting_proxies').select('holder_name').where('id', '=', p.id).executeTakeFirstOrThrow();
      await trx.updateTable('meeting_voters').set({ notice_ack_at: new Date() }).where('id', '=', v.id).where('notice_ack_at', 'is', null).execute();
      const fr = v.language === 'fr';
      const items = await itemsOf(trx, mid);
      const word = (c: VoteChoice) => (fr ? { for: 'Pour', against: 'Contre', abstain: 'Abstention' } : { for: 'For', against: 'Against', abstain: 'Abstain' })[c];
      const lines = items.filter((i) => b.instructions[i.id]).map((i) => `${i.position}. ${i.title} — ${word(b.instructions[i.id]!)}`);
      const mail = proxyConfirmEmail(v.language, { name: v.name, propertyName: v.property_name, unitRef: v.ref, number: v.number, holder: saved.holder_name, lines, url: portalUrl() });
      await queueEmail(trx, { tenantId: a.tenantId, to: a.user.email, ...mail, kind: 'meeting_proxy', entityType: 'meeting', entityId: mid });
      await audit(trx, { action: 'meeting.eproxy_given', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: { voterId: v.id, holder: saved.holder_name, instructions: b.instructions } });
      return p;
    });
  });

  app.post('/api/r/meetings/:mid/proxy/revoke', async (req) => {
    const a = resident(req);
    const { mid } = parse(z.object({ mid: id }), req.params);
    const { voterId } = parse(z.object({ voterId: id }), req.body);
    return tenantTx(a, async (trx) => {
      const v = await myVoter(trx, a.user.id, mid, voterId);
      if (v.status !== 'convened' || v.starts_at.getTime() < Date.now()) throw new HttpError(409, 'meeting_started');
      await trx.updateTable('meeting_proxies').set({ status: 'revoked', revoked_at: new Date() }).where('grantor_id', '=', v.id).where('status', '=', 'active').execute();
      await audit(trx, { action: 'meeting.eproxy_revoked', tenantId: a.tenantId, userId: a.user.id, entityType: 'meeting', entityId: mid, ip: clientIp(req), details: { voterId } });
      return { ok: true };
    });
  });
}

