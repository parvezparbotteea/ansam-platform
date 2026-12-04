import { sql } from 'kysely';
import { config } from '../config.js';
import type { Tx } from '../db/pool.js';
import { queueEmail } from '../email.js';
import { addDays, evaluateArrearsAlert } from '../finance/recovery.js';
import { dateIn } from '../meetings/engine.js';
import { formatRs, legalAlertEmail } from '../messages.js';

/**
 * Legal alerts of a property (RPT-03): syndic mandate (art. 664-46, 3 years at most, no tacit renewal), insurance,
 * annual general meeting, council, arrears (art. 664-104) and état daté oppositions.
 * Computed from the data each time: nothing to keep in step.
 */

export type Severity = 'critical' | 'warning' | 'info';
export type AlertCode =
  | 'mandate_missing' | 'mandate_expired' | 'mandate_expiring'
  | 'insurance_missing' | 'insurance_expired' | 'insurance_expiring'
  | 'agm_overdue' | 'council_missing' | 'council_term_ending' | 'council_member_left'
  | 'arrears_warning' | 'arrears_critical' | 'opposition_due' | 'opinion_overdue';

export interface LegalAlert {
  key: string;          // stable id of the alert (used to send each expiry email only once)
  code: AlertCode;
  severity: Severity;
  propertyId: string;
  propertyName: string;
  date: string | null;  // the date the alert is about (expiry, deadline…)
  days: number | null;  // days until that date (negative = past)
  params: Record<string, string | number | null>;
  tab: string;          // where to act in the property page
}

export const todayMu = () => dateIn(new Date());
export const MAX_MANDATE_YEARS = 3;

export function daysFrom(today: string, iso: string) {
  return Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}
export function addYears(iso: string, years: number) {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y + years, m, 0)).getUTCDate(); // 29 February → 28 February
  return `${y + years}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

const RANK: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
export const sortAlerts = (list: LegalAlert[]) => list.sort((a, b) => RANK[a.severity] - RANK[b.severity] || (a.days ?? 9999) - (b.days ?? 9999) || a.propertyName.localeCompare(b.propertyName));

/** Current and next mandate, and the latest one that ended. */
export async function mandateStatus(trx: Tx, propertyId: string, today = todayMu()) {
  const list = await trx.selectFrom('syndic_mandates').selectAll().where('property_id', '=', propertyId).where('status', '=', 'active').orderBy('start_on').execute();
  const current = list.find((m) => m.start_on <= today && m.end_on >= today) ?? null;
  const next = list.find((m) => m.start_on > today) ?? null;
  const past = list.filter((m) => m.end_on < today).pop() ?? null;
  return { list, current, next, past };
}

/** Policies in force today, per cover, and whether each is renewed by a later policy of the same cover. */
export async function insuranceStatus(trx: Tx, propertyId: string, today = todayMu()) {
  const list = await trx.selectFrom('insurance_policies').selectAll().where('property_id', '=', propertyId).where('status', '=', 'active').orderBy('start_on').execute();
  const covers = [...new Set(list.map((p) => p.cover))];
  const byCover = covers.map((cover) => {
    const mine = list.filter((p) => p.cover === cover);
    const current = mine.find((p) => p.start_on <= today && p.end_on >= today) ?? null;
    const latest = mine[mine.length - 1]!;
    const lastPolicy = mine.reduce((m, p) => (p.end_on > m.end_on ? p : m), mine[0]!);
    const lastEnd = lastPolicy.end_on;
    // the cover is continuous if a later policy starts no later than the day after the current one ends
    const renewed = current ? mine.some((p) => p.id !== current.id && p.start_on > current.start_on && p.start_on <= addDays(current.end_on, 1)) : false;
    return { cover, current, latest, lastPolicy, lastEnd, renewed };
  });
  return { list, byCover };
}

export async function propertyAlerts(trx: Tx, tenantId: string, p: { id: string; name: string }, today = todayMu()): Promise<LegalAlert[]> {
  const out: LegalAlert[] = [];
  const settings = await trx.selectFrom('properties').select(['alert_lead_days', 'arrears_warning_pct']).where('id', '=', p.id).executeTakeFirstOrThrow();
  const lead = settings.alert_lead_days;
  const add = (a: Omit<LegalAlert, 'propertyId' | 'propertyName'>) => out.push({ ...a, propertyId: p.id, propertyName: p.name });
  const expirySeverity = (days: number): Severity => (days <= 30 ? 'critical' : 'warning');

  // ---- syndic mandate
  const m = await mandateStatus(trx, p.id, today);
  const upcomingMeeting = await trx.selectFrom('meetings').select(['id', 'number', 'starts_at', 'status'])
    .where('property_id', '=', p.id).where('status', 'in', ['draft', 'convened']).orderBy('starts_at').executeTakeFirst();
  const meetingOn = upcomingMeeting ? dateIn(new Date(upcomingMeeting.starts_at)) : null;
  if (!m.current) {
    if (m.past) {
      add({ key: `mandate:${m.past.id}`, code: 'mandate_expired', severity: 'critical', date: m.past.end_on, days: daysFrom(today, m.past.end_on), params: { syndic: m.past.syndic_name, next: m.next?.start_on ?? null }, tab: 'governance' });
    } else if (!m.next) {
      add({ key: 'mandate:none', code: 'mandate_missing', severity: 'warning', date: null, days: null, params: {}, tab: 'governance' });
    } else {
      add({ key: 'mandate:none', code: 'mandate_missing', severity: 'warning', date: m.next.start_on, days: daysFrom(today, m.next.start_on), params: { next: m.next.start_on }, tab: 'governance' });
    }
  } else if (!m.next || m.next.start_on > addDays(m.current.end_on, 1)) {
    const days = daysFrom(today, m.current.end_on);
    if (days <= lead) {
      add({
        key: `mandate:${m.current.id}`, code: 'mandate_expiring', severity: expirySeverity(days), date: m.current.end_on, days,
        params: { syndic: m.current.syndic_name, meeting: meetingOn && meetingOn <= m.current.end_on ? meetingOn : null }, tab: 'governance',
      });
    }
  }

  // ---- insurance
  const ins = await insuranceStatus(trx, p.id, today);
  // no building cover ever recorded (an expired one is reported below)
  if (!ins.byCover.some((c) => c.cover === 'multirisk' || c.cover === 'building')) {
    add({ key: 'insurance:none', code: 'insurance_missing', severity: 'warning', date: null, days: null, params: {}, tab: 'governance' });
  }
  for (const c of ins.byCover) {
    if (c.current) {
      if (c.renewed) continue;
      const days = daysFrom(today, c.current.end_on);
      if (days <= lead) add({ key: `insurance:${c.current.id}`, code: 'insurance_expiring', severity: expirySeverity(days), date: c.current.end_on, days, params: { cover: c.cover, insurer: c.current.insurer, policy: c.current.policy_number }, tab: 'governance' });
    } else if (c.lastEnd < today) {
      const last = c.lastPolicy;
      add({ key: `insurance:${last.id}`, code: 'insurance_expired', severity: 'critical', date: c.lastEnd, days: daysFrom(today, c.lastEnd), params: { cover: c.cover, insurer: last.insurer, policy: last.policy_number }, tab: 'governance' });
    }
  }

  // ---- annual general meeting: none held in the last 12 months and none planned
  const lastAgm = await trx.selectFrom('meetings').select(['starts_at']).where('property_id', '=', p.id).where('status', '=', 'closed')
    .orderBy('starts_at', 'desc').executeTakeFirst();
  const lastOn = lastAgm ? dateIn(new Date(lastAgm.starts_at)) : null;
  if ((!lastOn || lastOn < addYears(today, -1)) && !upcomingMeeting) {
    const due = lastOn ? addYears(lastOn, 1) : null;
    add({ key: 'agm', code: 'agm_overdue', severity: 'warning', date: due, days: due ? daysFrom(today, due) : null, params: { last: lastOn }, tab: 'meetings' });
  }

  // ---- council
  const members = await trx.selectFrom('council_members as c').innerJoin('unit_residents as r', 'r.id', 'c.resident_id').innerJoin('units as u', 'u.id', 'r.unit_id')
    .select(['c.id', 'c.term_ends_on', 'r.status as resident_status', 'r.full_name', 'u.ref'])
    .where('c.property_id', '=', p.id).where('c.status', '=', 'active').execute();
  if (!members.length) {
    add({ key: 'council:none', code: 'council_missing', severity: 'info', date: null, days: null, params: {}, tab: 'governance' });
  } else {
    const ends = members.map((x) => x.term_ends_on).filter((d): d is string => !!d).sort()[0];
    if (ends && daysFrom(today, ends) <= lead) add({ key: `council:term:${ends}`, code: 'council_term_ending', severity: daysFrom(today, ends) < 0 ? 'critical' : 'warning', date: ends, days: daysFrom(today, ends), params: {}, tab: 'governance' });
    for (const x of members.filter((y) => y.resident_status !== 'active')) {
      add({ key: `council:left:${x.id}`, code: 'council_member_left', severity: 'warning', date: null, days: null, params: { name: x.full_name, unit: x.ref }, tab: 'governance' });
    }
  }

  // ---- arrears of 25 % (art. 664-104)
  const arrears = await evaluateArrearsAlert(trx, tenantId, p.id);
  if (arrears.level !== 'ok') {
    add({
      key: 'arrears', code: arrears.level === 'critical' ? 'arrears_critical' : 'arrears_warning', severity: arrears.level === 'critical' ? 'critical' : 'warning',
      date: null, days: null, params: { pct: arrears.pct, overdue: formatRs(arrears.overdueCents), warningPct: arrears.warningPct }, tab: 'arrears',
    });
  }

  // ---- état daté: oppositions still possible
  const opp = await trx.selectFrom('etats_dates').select([sql<number>`count(*)::int`.as('n'), sql<string | null>`min(opposition_deadline)::text`.as('next')])
    .where('property_id', '=', p.id).where('status', '=', 'issued').where('opposition_on', 'is', null).where('opposition_deadline', '>=', today).executeTakeFirstOrThrow();
  if (opp.n > 0 && opp.next) add({ key: 'opposition', code: 'opposition_due', severity: 'info', date: opp.next, days: daysFrom(today, opp.next), params: { n: opp.n }, tab: 'arrears' });

  // ---- council opinions past their date
  const late = await trx.selectFrom('council_topics').select(['id', 'number', 'title', 'opinion_due_on'])
    .where('property_id', '=', p.id).where('kind', '=', 'opinion').where('status', '=', 'open').where('opinion_due_on', '<', today).execute();
  for (const t of late) add({ key: `opinion:${t.id}`, code: 'opinion_overdue', severity: 'info', date: t.opinion_due_on, days: daysFrom(today, t.opinion_due_on!), params: { number: t.number, title: t.title }, tab: 'governance' });

  return sortAlerts(out);
}

// ---------------------------------------------------------------- expiry emails to the staff (GOV-17/18)
const EMAILED: AlertCode[] = ['mandate_expiring', 'mandate_expired', 'insurance_expiring', 'insurance_expired', 'council_term_ending'];

export function threshold(a: LegalAlert, lead: number) {
  if (a.days === null || a.days < 0) return 'expired';
  if (a.days <= 7) return '7';
  if (a.days <= 30) return '30';
  return a.days <= lead ? 'lead' : null;
}

export function alertText(a: LegalAlert): { heading: string; lines: string[] } {
  const d = a.date ?? '';
  const n = a.days ?? 0;
  switch (a.code) {
    case 'mandate_expiring':
      return {
        heading: `Syndic mandate ends in ${n} days (${d})`,
        lines: [
          `The mandate of ${a.params.syndic} ends on ${d}. A mandate lasts 3 years at most and is never renewed tacitly (art. 664-46 Civil Code): the general meeting must appoint the syndic again before that date.`,
          a.params.meeting ? `A general meeting is planned on ${a.params.meeting}: make sure the appointment of the syndic is on its agenda.` : 'No general meeting is planned before that date: convene one now (notice of at least 15 days).',
        ],
      };
    case 'mandate_expired':
      return { heading: `Syndic mandate ended on ${d}`, lines: [`The mandate of ${a.params.syndic} ended on ${d} and no new mandate is recorded. Record the new mandate, or convene a general meeting to appoint the syndic (art. 664-46).`] };
    case 'insurance_expiring':
      return { heading: `Insurance ends in ${n} days (${d})`, lines: [`The ${a.params.cover} policy with ${a.params.insurer}${a.params.policy ? ` (no. ${a.params.policy})` : ''} ends on ${d} and no renewal is recorded. Renew it and record the new policy.`] };
    case 'insurance_expired':
      return { heading: `Insurance expired on ${d}`, lines: [`The ${a.params.cover} policy with ${a.params.insurer}${a.params.policy ? ` (no. ${a.params.policy})` : ''} expired on ${d} and no new policy is recorded. The property may be uninsured.`] };
    case 'council_term_ending':
      return { heading: `Council term ends on ${d}`, lines: ['The term of at least one council member ends soon. Put the election of the council on the agenda of the next general meeting.'] };
    default:
      return { heading: a.code, lines: [] };
  }
}

async function staffEmails(trx: Tx, tenantId: string, propertyId: string) {
  return trx.selectFrom('memberships as m').innerJoin('users as u', 'u.id', 'm.user_id').select(['u.email'])
    .where('m.tenant_id', '=', tenantId).where('m.status', '=', 'active').where('m.role', 'in', ['manager_admin', 'property_officer'])
    .where((eb) => eb.or([eb('m.all_properties', '=', true), eb.exists(eb.selectFrom('membership_properties as mp').select('mp.property_id').whereRef('mp.membership_id', '=', 'm.id').where('mp.property_id', '=', propertyId))]))
    .execute();
}

/** Email the staff once per alert and threshold (90/30/7 days, expired). Returns how many alerts were emailed. */
export async function notifyExpiries(trx: Tx, tenantId: string, p: { id: string; name: string }, today = todayMu()) {
  const lead = (await trx.selectFrom('properties').select('alert_lead_days').where('id', '=', p.id).executeTakeFirstOrThrow()).alert_lead_days;
  const alerts = (await propertyAlerts(trx, tenantId, p, today)).filter((a) => EMAILED.includes(a.code));
  let sent = 0;
  for (const a of alerts) {
    const th = threshold(a, lead);
    if (!th) continue;
    const r = await trx.insertInto('alert_notices').values({ tenant_id: tenantId, property_id: p.id, alert_key: a.key, threshold: th })
      .onConflict((oc) => oc.columns(['property_id', 'alert_key', 'threshold']).doNothing()).returning('id').executeTakeFirst();
    if (!r) continue;
    const text = alertText(a);
    const mail = legalAlertEmail({ propertyName: p.name, ...text, url: `${config.APP_ORIGIN}/app/properties/${p.id}?tab=${a.tab}` });
    for (const s of await staffEmails(trx, tenantId, p.id)) await queueEmail(trx, { tenantId, to: s.email, kind: 'legal_alert', entityType: 'property', entityId: p.id, ...mail });
    sent++;
  }
  return sent;
}

/** Check the expiry alerts of every property twice a day. */
export function startLegalWatch(withScopeFn: typeof import('../db/pool.js').withScope, intervalMs = 12 * 3600_000) {
  const run = async () => {
    try {
      const tenants = await withScopeFn({ operator: true }, (trx) => trx.selectFrom('tenants').select('id').where('status', '=', 'active').execute());
      for (const t of tenants) {
        await withScopeFn({ tenantId: t.id }, async (trx) => {
          const props = await trx.selectFrom('properties').select(['id', 'name']).where('status', '=', 'active').execute();
          for (const p of props) await notifyExpiries(trx, t.id, p);
        });
      }
    } catch (err) {
      console.error('[alerts] legal watch error', err);
    }
  };
  setTimeout(run, 90_000);
  return setInterval(run, intervalMs);
}
