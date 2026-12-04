import { randomInt } from 'node:crypto';
import { sql } from 'kysely';
import type { Tx } from '../db/pool.js';
import type { Attendance, VoteChoice } from '../db/types.js';
import { openItems } from '../finance/payments.js';
import { addDays } from '../finance/recovery.js';
import { HttpError } from '../http.js';
import { formatDateFr, formatRs } from '../messages.js';
import { sha256 } from '../security/crypto.js';
import { dateIn, type TallyVoter } from './engine.js';

export type Meeting = Awaited<ReturnType<typeof getMeeting>>;

export async function getMeeting(trx: Tx, propertyId: string, meetingId: string) {
  const m = await trx.selectFrom('meetings').selectAll().where('id', '=', meetingId).where('property_id', '=', propertyId).executeTakeFirst();
  if (!m) throw new HttpError(404, 'not_found');
  return m;
}

export async function meetingRules(trx: Tx, propertyId: string) {
  return trx.selectFrom('properties')
    .select(['id', 'name', 'code', 'remote_voting_enabled', 'remote_voting_basis', 'remote_voting_basis_on', 'notice_days', 'proxy_max', 'proxy_free_pct', 'vote_suspension_days'])
    .where('id', '=', propertyId).executeTakeFirstOrThrow();
}

/** Votes of each voting unit in a key (general key when null): its own shares plus those of the units attached to it. */
export async function unitWeights(trx: Tx, propertyId: string, keyId: string | null) {
  const key = keyId ?? (await trx.selectFrom('apportionment_keys').select('id').where('property_id', '=', propertyId).where('is_general', '=', true).executeTakeFirst())?.id;
  const out = new Map<string, number>();
  if (!key) return out;
  const rows = await trx.selectFrom('unit_shares as s').innerJoin('units as u', 'u.id', 's.unit_id')
    .select(['u.id', 'u.attached_to_unit_id', 's.shares'])
    .where('s.key_id', '=', key).where('u.property_id', '=', propertyId).where('u.status', '=', 'active').execute();
  for (const r of rows) {
    const main = r.attached_to_unit_id ?? r.id;
    out.set(main, (out.get(main) ?? 0) + r.shares);
  }
  return out;
}

/** Votes suspended when a sum has been overdue for more than `days` (one year by default) on the meeting date. */
export async function suspension(trx: Tx, unitId: string, meetingDate: string, days: number) {
  const limit = addDays(meetingDate, -days);
  const old = (await openItems(trx, unitId)).filter((i) => i.outstanding > 0 && i.due <= limit);
  if (!old.length) return { suspended: false, reason: null };
  const total = old.reduce((s, i) => s + i.outstanding, 0);
  return { suspended: true, reason: `${formatRs(total)} overdue since ${formatDateFr(old[0]!.due)}` };
}

/** Recompute suspensions (an owner who paid before the meeting gets their votes back). Staff overrides stay. */
export async function refreshSuspensions(trx: Tx, meeting: { id: string; starts_at: Date; property_id: string }) {
  const rules = await meetingRules(trx, meeting.property_id);
  const date = dateIn(meeting.starts_at);
  const voters = await trx.selectFrom('meeting_voters').select(['id', 'unit_id', 'suspension_override']).where('meeting_id', '=', meeting.id).execute();
  for (const v of voters) {
    if (v.suspension_override) continue;
    const s = await suspension(trx, v.unit_id, date, rules.vote_suspension_days);
    await trx.updateTable('meeting_voters').set({ suspended: s.suspended, suspended_reason: s.reason }).where('id', '=', v.id).execute();
  }
}

/** The owners convened: every main unit with votes in the general key, with its owner (a tenant does not vote). */
export async function snapshotVoters(trx: Tx, tenantId: string, meeting: { id: string; property_id: string; starts_at: Date }) {
  const rules = await meetingRules(trx, meeting.property_id);
  const weights = await unitWeights(trx, meeting.property_id, null);
  const units = await trx.selectFrom('units').select(['id', 'ref']).where('property_id', '=', meeting.property_id).where('status', '=', 'active')
    .where('attached_to_unit_id', 'is', null).orderBy('ref').execute();
  const date = dateIn(meeting.starts_at);
  for (const u of units) {
    const weight = weights.get(u.id) ?? 0;
    if (weight <= 0) continue;
    const r = await trx.selectFrom('unit_residents').select(['id', 'full_name', 'email', 'language', 'postal_address'])
      .where('unit_id', '=', u.id).where('status', '=', 'active').where('relation', '=', 'owner').executeTakeFirst();
    const s = await suspension(trx, u.id, date, rules.vote_suspension_days);
    await trx.insertInto('meeting_voters').values({
      tenant_id: tenantId, meeting_id: meeting.id, unit_id: u.id, resident_id: r?.id ?? null, name: r?.full_name ?? `Owner of ${u.ref}`,
      email: r?.email ?? null, language: r?.language ?? 'en', postal_address: r?.postal_address ?? null, weight,
      suspended: s.suspended, suspended_reason: s.reason,
    }).onConflict((oc) => oc.columns(['meeting_id', 'unit_id']).doNothing()).execute();
  }
}

/**
 * Choice of every voter on an item for a round: a remote ballot (not after the resolution was amended, and only in the
 * first round), the proxy's voting instruction, or the vote recorded in the room.
 */
export async function itemVoters(trx: Tx, meetingId: string, propertyId: string, item: { id: string; key_id: string | null; amended: boolean }, round: 1 | 2) {
  const weights = await unitWeights(trx, propertyId, item.key_id);
  const voters = await trx.selectFrom('meeting_voters as v').innerJoin('units as u', 'u.id', 'v.unit_id')
    .select(['v.id', 'v.unit_id', 'v.name', 'u.ref', 'v.suspended', 'v.attendance']).where('v.meeting_id', '=', meetingId).orderBy('u.ref').execute();
  const votes = await trx.selectFrom('meeting_votes').select(['voter_id', 'choice', 'source']).where('item_id', '=', item.id).where('round', '=', round).execute();
  const proxies = await trx.selectFrom('meeting_proxies').select(['grantor_id', 'instructions', 'holder_name']).where('meeting_id', '=', meetingId).where('status', '=', 'active').execute();
  return voters.map((v) => {
    const vote = votes.find((x) => x.voter_id === v.id);
    const proxy = proxies.find((p) => p.grantor_id === v.id);
    const instruction = round === 1 && !item.amended ? (proxy?.instructions?.[item.id] ?? null) : null;
    let attendance: Attendance = v.attendance;
    let choice: VoteChoice | null = null;
    let fixed: 'remote' | 'proxy' | null = null;
    if (v.attendance === 'remote') {
      // remote voters are not in the room: their ballot counts in the first round only, and not on an amended resolution
      if (round === 1 && !item.amended && vote?.source === 'remote') { choice = vote.choice; fixed = 'remote'; } else attendance = 'absent';
    } else if (v.attendance === 'represented' && instruction) {
      choice = instruction; fixed = 'proxy';
    } else if (v.attendance !== 'absent' && vote && vote.source !== 'remote') {
      choice = vote.choice;
    }
    return {
      id: v.id, unitId: v.unit_id, ref: v.ref, name: `${v.ref} — ${v.name}`, weight: weights.get(v.unit_id) ?? 0, suspended: v.suspended,
      attendance, choice, fixed, proxyHolder: proxy?.holder_name ?? null,
    } satisfies TallyVoter & Record<string, unknown>;
  });
}

// ---------------------------------------------------------------- proxies (art. 664-32)
export async function staffNames(trx: Tx, tenantId: string) {
  const rows = await trx.selectFrom('memberships as m').innerJoin('users as u', 'u.id', 'm.user_id')
    .select(['u.full_name', 'u.email']).where('m.tenant_id', '=', tenantId).where('m.role', '!=', 'resident').execute();
  const t = await trx.selectFrom('tenants').select('name').where('id', '=', tenantId).executeTakeFirstOrThrow();
  return { names: new Set([...rows.map((r) => norm(r.full_name)), norm(t.name)]), emails: new Set(rows.map((r) => r.email.toLowerCase())) };
}
export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Checks a new proxy: the syndic, its staff and the manager cannot hold proxies; one person cannot hold more than
 * `proxy_max` proxies unless their own votes plus the proxies stay within `proxy_free_pct` % of all the votes.
 */
export async function checkProxy(trx: Tx, tenantId: string, meetingId: string, propertyId: string, p: { grantorId: string; holderVoterId: string | null; holderName: string; holderIsStaff: boolean }) {
  const rules = await meetingRules(trx, propertyId);
  const voters = await trx.selectFrom('meeting_voters').select(['id', 'weight', 'email', 'name']).where('meeting_id', '=', meetingId).execute();
  const grantor = voters.find((v) => v.id === p.grantorId);
  if (!grantor) throw new HttpError(404, 'not_found');
  const holder = p.holderVoterId ? voters.find((v) => v.id === p.holderVoterId) : null;
  if (p.holderVoterId && !holder) throw new HttpError(400, 'invalid_holder');
  if (holder?.id === grantor.id) throw new HttpError(400, 'invalid_holder');
  const staff = await staffNames(trx, tenantId);
  if (p.holderIsStaff || staff.names.has(norm(p.holderName)) || (holder?.email && staff.emails.has(holder.email.toLowerCase()))) {
    throw new HttpError(400, 'proxy_holder_excluded');
  }
  const remote = await trx.selectFrom('meeting_votes').select('id').where('voter_id', '=', grantor.id).where('source', '=', 'remote').executeTakeFirst();
  if (remote) throw new HttpError(409, 'already_voted_remotely');
  const held = await trx.selectFrom('meeting_proxies').select(['grantor_id', 'holder_voter_id', 'holder_name'])
    .where('meeting_id', '=', meetingId).where('status', '=', 'active').where('grantor_id', '!=', grantor.id).execute();
  const same = held.filter((h) => (holder ? h.holder_voter_id === holder.id : !h.holder_voter_id && norm(h.holder_name) === norm(p.holderName)));
  if (same.length + 1 > rules.proxy_max) {
    const total = voters.reduce((s, v) => s + v.weight, 0);
    const weightOf = (id: string) => voters.find((v) => v.id === id)?.weight ?? 0;
    const holderVotes = (holder?.weight ?? 0) + same.reduce((s, h) => s + weightOf(h.grantor_id), 0) + grantor.weight;
    if (holderVotes * 100 > total * rules.proxy_free_pct) {
      throw new HttpError(400, 'proxy_cap_exceeded', { held: same.length, max: rules.proxy_max, pct: Math.round((holderVotes * 1000) / total) / 10, freePct: rules.proxy_free_pct });
    }
  }
  return { holderName: holder ? holder.name : p.holderName.trim() };
}

// ---------------------------------------------------------------- one-time codes (remote ballot, electronic proxy)
const codeHash = (voterId: string, code: string) => sha256(`${voterId}:${code}`);

export async function newCode(trx: Tx, tenantId: string, voterId: string, userId: string) {
  const recent = await trx.selectFrom('meeting_codes').select(sql<number>`count(*)::int`.as('n'))
    .where('voter_id', '=', voterId).where('created_at', '>', new Date(Date.now() - 3600_000)).executeTakeFirstOrThrow();
  if (recent.n >= 5) throw new HttpError(429, 'too_many_codes');
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await trx.insertInto('meeting_codes').values({ tenant_id: tenantId, voter_id: voterId, user_id: userId, code_hash: codeHash(voterId, code), expires_at: new Date(Date.now() + 15 * 60_000) }).execute();
  return code;
}

export async function useCode(trx: Tx, voterId: string, userId: string, code: string) {
  const c = await trx.selectFrom('meeting_codes').select(['id', 'code_hash', 'attempts', 'expires_at'])
    .where('voter_id', '=', voterId).where('user_id', '=', userId).where('used_at', 'is', null).orderBy('created_at', 'desc').forUpdate().executeTakeFirst();
  if (!c || c.expires_at.getTime() < Date.now() || c.attempts >= 5) throw new HttpError(400, 'code_expired');
  if (c.code_hash !== codeHash(voterId, code.trim())) {
    await trx.updateTable('meeting_codes').set({ attempts: c.attempts + 1 }).where('id', '=', c.id).execute();
    throw new HttpError(400, 'invalid_code');
  }
  await trx.updateTable('meeting_codes').set({ used_at: new Date() }).where('id', '=', c.id).execute();
}

export function receiptCode() {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 10; i++) s += a[randomInt(0, a.length)];
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
