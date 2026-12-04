import { sql } from 'kysely';
import type { Tx } from '../db/pool.js';
import { ageing } from '../finance/payments.js';
import { HttpError } from '../http.js';
import { insuranceStatus, mandateStatus, todayMu } from './alerts.js';

/**
 * Council space (CNL-01/03/05). A council member is an owner (active resident of a unit, relation "owner")
 * elected to the council; they keep their own resident login and get a "Council" tab for that property.
 */

/** The council seats of the signed-in user (only while they are still an active owner). */
export async function mySeats(trx: Tx, userId: string) {
  return trx.selectFrom('council_members as c')
    .innerJoin('unit_residents as r', 'r.id', 'c.resident_id')
    .innerJoin('properties as p', 'p.id', 'c.property_id')
    .select(['c.id as member_id', 'c.role', 'c.property_id', 'p.name as property_name', 'r.full_name', 'r.language'])
    .where('r.user_id', '=', userId).where('r.status', '=', 'active').where('r.relation', '=', 'owner')
    .where('c.status', '=', 'active').where('p.status', '=', 'active')
    .orderBy('p.name').execute();
}

export async function requireSeat(trx: Tx, userId: string, propertyId: string) {
  const seat = (await mySeats(trx, userId)).find((s) => s.property_id === propertyId);
  if (!seat) throw new HttpError(403, 'not_council_member');
  return seat;
}

/** Active council members with their contact (for emails and lists). */
export async function councilMembers(trx: Tx, propertyId: string) {
  return trx.selectFrom('council_members as c')
    .innerJoin('unit_residents as r', 'r.id', 'c.resident_id')
    .innerJoin('units as u', 'u.id', 'r.unit_id')
    .leftJoin('meetings as m', 'm.id', 'c.meeting_id')
    .select(['c.id', 'c.role', 'c.elected_on', 'c.term_ends_on', 'c.status', 'c.ended_on', 'c.end_reason', 'c.resident_id', 'c.meeting_id', 'm.number as meeting_number',
      'r.full_name', 'r.email', 'r.language', 'r.user_id', 'r.status as resident_status', 'u.ref'])
    .where('c.property_id', '=', propertyId)
    .orderBy('c.status').orderBy(sql`case c.role when 'chair' then 0 else 1 end`).orderBy('r.full_name')
    .execute();
}

/** Accounts of the property as the council sees them: totals, budget against calls, accounts in arrears (by unit, no names). */
export async function councilAccounts(trx: Tx, propertyId: string, today = todayMu()) {
  const year = Number(today.slice(0, 4));
  const money = await trx.selectFrom('ledger_entries').select([
    sql<number>`coalesce(sum(amount_cents) filter (where kind in ('call', 'reversal') and notice_id is not null and extract(year from entry_date) = ${year}), 0)::bigint`.as('called'),
    sql<number>`coalesce(-sum(amount_cents) filter (where payment_id is not null and extract(year from entry_date) = ${year}), 0)::bigint`.as('collected'),
    sql<number>`coalesce(sum(amount_cents), 0)::bigint`.as('balance'),
    sql<number>`coalesce(sum(amount_cents) filter (where component = 'reserve' and kind in ('call', 'reversal')), 0)::bigint`.as('reserve'),
  ]).where('property_id', '=', propertyId).executeTakeFirstOrThrow();

  const units = await trx.selectFrom('units').select(['id', 'ref']).where('property_id', '=', propertyId).where('status', '=', 'active')
    .where('attached_to_unit_id', 'is', null).orderBy(sql`ref collate "C"`).execute();
  const balances = await trx.selectFrom('ledger_entries').select(['unit_id', sql<number>`sum(amount_cents)::bigint`.as('b')])
    .where('property_id', '=', propertyId).groupBy('unit_id').execute();
  const demands = await trx.selectFrom('formal_demands').select('unit_id').where('property_id', '=', propertyId).where('status', 'in', ['open', 'lawyer']).execute();
  const plans = await trx.selectFrom('payment_plans').select('unit_id').where('property_id', '=', propertyId).where('status', '=', 'active').execute();
  let overdue = 0;
  const arrears = [];
  for (const u of units) {
    const age = await ageing(trx, u.id, today);
    overdue += age.overdue;
    if (age.overdue > 0) {
      arrears.push({
        ref: u.ref, overdueCents: age.overdue, over90Cents: age.buckets.d90_plus, oldestDue: age.oldestDue,
        balanceCents: Number(balances.find((b) => b.unit_id === u.id)?.b ?? 0),
        formalDemand: demands.some((d) => d.unit_id === u.id), paymentPlan: plans.some((p) => p.unit_id === u.id),
      });
    }
  }
  arrears.sort((a, b) => b.overdueCents - a.overdueCents);

  const budget = await trx.selectFrom('budgets').select(['id', 'label', 'year_start', 'schedule', 'reserve_cents', 'status', 'approved_at'])
    .where('property_id', '=', propertyId).where('status', 'in', ['approved', 'closed']).where('year_start', '<=', today)
    .orderBy('year_start', 'desc').executeTakeFirst();
  let budgetView = null;
  if (budget) {
    const lines = await trx.selectFrom('budget_lines as l').innerJoin('apportionment_keys as k', 'k.id', 'l.key_id')
      .select(['l.heading', 'l.amount_cents', 'k.code as key_code']).where('l.budget_id', '=', budget.id).orderBy('l.position').execute();
    const calledOnBudget = await trx.selectFrom('calls').select([sql<number>`coalesce(sum(total_cents), 0)::bigint`.as('t'), sql<number>`count(*)::int`.as('n')])
      .where('budget_id', '=', budget.id).where('status', '=', 'issued').executeTakeFirstOrThrow();
    const operating = lines.reduce((s, l) => s + Number(l.amount_cents), 0);
    budgetView = {
      label: budget.label, yearStart: budget.year_start, schedule: budget.schedule, approvedAt: budget.approved_at,
      operatingCents: operating, reserveCents: Number(budget.reserve_cents), totalCents: operating + Number(budget.reserve_cents),
      calledCents: Number(calledOnBudget.t), callsIssued: calledOnBudget.n, lines: lines.map((l) => ({ ...l, amount_cents: Number(l.amount_cents) })),
    };
  }
  const calls = await trx.selectFrom('calls').select(['number', 'title', 'due_date', 'total_cents', 'status'])
    .where('property_id', '=', propertyId).where('status', '=', 'issued').orderBy('due_date', 'desc').limit(8).execute();
  const payments = await trx.selectFrom('payments').select([sql<number>`count(*)::int`.as('n'), sql<number>`coalesce(sum(amount_cents), 0)::bigint`.as('t')])
    .where('property_id', '=', propertyId).where('status', '=', 'active').where('paid_on', '>', sql<string>`(${today}::date - 30)`).executeTakeFirstOrThrow();
  const called = Number(money.called);
  const collected = Number(money.collected);
  return {
    year, calledYtdCents: called, collectedYtdCents: collected, collectionRate: called > 0 ? Math.round((collected / called) * 1000) / 10 : null,
    balanceCents: Number(money.balance), overdueCents: overdue, reserveCalledCents: Number(money.reserve), accounts: units.length,
    arrears, budget: budgetView, calls: calls.map((c) => ({ ...c, total_cents: Number(c.total_cents) })),
    last30Days: { payments: payments.n, amountCents: Number(payments.t) },
  };
}

/** Mandate and insurance in force, for the council's overview and the staff governance tab. */
export async function coverSummary(trx: Tx, propertyId: string, today = todayMu()) {
  const m = await mandateStatus(trx, propertyId, today);
  const ins = await insuranceStatus(trx, propertyId, today);
  const pick = <T extends { id: string; start_on: string; end_on: string }>(x: T | null) => x;
  return {
    mandate: pick(m.current), nextMandate: pick(m.next),
    policies: ins.byCover.filter((c) => c.current).map((c) => c.current!),
  };
}

export async function nextTopicNumber(trx: Tx, propertyId: string) {
  const r = await trx.selectFrom('council_topics').select(sql<number>`coalesce(max(number), 0)::int`.as('n')).where('property_id', '=', propertyId).executeTakeFirstOrThrow();
  return r.n + 1;
}

/** A topic with its messages and the opinions given (with who has not answered yet). */
export async function topicDetail(trx: Tx, propertyId: string, topicId: string) {
  const topic = await trx.selectFrom('council_topics as t').leftJoin('meetings as m', 'm.id', 't.meeting_id').leftJoin('documents as d', 'd.id', 't.document_id')
    .select(['t.id', 't.number', 't.kind', 't.title', 't.body', 't.opinion_due_on', 't.status', 't.outcome', 't.author_kind', 't.author_name', 't.created_at', 't.closed_at',
      't.meeting_id', 'm.number as meeting_number', 'm.title as meeting_title', 't.document_id', 'd.title as document_title'])
    .where('t.id', '=', topicId).where('t.property_id', '=', propertyId).executeTakeFirst();
  if (!topic) throw new HttpError(404, 'not_found');
  const comments = await trx.selectFrom('council_comments').select(['id', 'author_kind', 'author_name', 'body', 'created_at'])
    .where('topic_id', '=', topicId).orderBy('created_at').execute();
  const members = (await councilMembers(trx, propertyId)).filter((m) => m.status === 'active');
  const given = await trx.selectFrom('council_opinions').select(['member_id', 'opinion', 'comment', 'given_at']).where('topic_id', '=', topicId).execute();
  const opinions = members.map((m) => {
    const g = given.find((x) => x.member_id === m.id);
    return { memberId: m.id, name: m.full_name, role: m.role, ref: m.ref, opinion: g?.opinion ?? null, comment: g?.comment ?? null, givenAt: g?.given_at ?? null };
  });
  const count = (o: string) => opinions.filter((x) => x.opinion === o).length;
  return { topic, comments, opinions, summary: { favourable: count('favourable'), unfavourable: count('unfavourable'), abstain: count('abstain'), waiting: opinions.filter((x) => !x.opinion).length } };
}

export async function topicList(trx: Tx, propertyId: string) {
  return trx.selectFrom('council_topics as t').select([
    't.id', 't.number', 't.kind', 't.title', 't.status', 't.opinion_due_on', 't.author_name', 't.author_kind', 't.created_at', 't.updated_at',
    (eb) => eb.selectFrom('council_comments as c').select(sql<number>`count(*)::int`.as('n')).whereRef('c.topic_id', '=', 't.id').as('comments'),
    (eb) => eb.selectFrom('council_opinions as o').select(sql<number>`count(*)::int`.as('n')).whereRef('o.topic_id', '=', 't.id').as('opinions'),
    (eb) => eb.selectFrom('council_comments as c').select(sql<Date | null>`max(c.created_at)`.as('x')).whereRef('c.topic_id', '=', 't.id').as('last_message_at'),
  ]).where('t.property_id', '=', propertyId).orderBy(sql`case t.status when 'open' then 0 else 1 end`).orderBy('t.number', 'desc').execute();
}
