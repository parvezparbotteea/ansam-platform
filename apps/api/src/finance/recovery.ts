import { PERIODS_PER_YEAR } from '@ansam/domain';
import { sql } from 'kysely';
import { config } from '../config.js';
import type { Tx } from '../db/pool.js';
import { queueEmail } from '../email.js';
import { HttpError } from '../http.js';
import { arrearsAlertEmail } from '../messages.js';
import { ageing, openItems, reallocateAccount } from './payments.js';

export const todayIso = () => new Date().toISOString().slice(0, 10);
export function addDays(iso: string, days: number) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function addMonths(iso: string, months: number) {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

export async function recoverySettings(trx: Tx, propertyId: string) {
  return trx.selectFrom('properties').select(['id', 'name', 'interest_rate_bp', 'interest_from', 'interest_grace_days', 'demand_deadline_days', 'demand_fee_cents',
    'demand_after_days', 'arrears_warning_pct', 'arrears_alert_level', 'arrears_alert_at', 'bank_name', 'bank_account_name', 'bank_account_number', 'juice_number'])
    .where('id', '=', propertyId).executeTakeFirstOrThrow();
}

async function mainAccounts(trx: Tx, propertyId: string) {
  return trx.selectFrom('units').select(['id', 'ref']).where('property_id', '=', propertyId).where('attached_to_unit_id', 'is', null).where('status', '=', 'active')
    .orderBy(sql`ref collate "C"`).execute();
}

/** Payment reference of the account's latest notice (to quote on payments). */
export async function latestReference(trx: Tx, unitId: string, fallback: string) {
  const r = await trx.selectFrom('call_notices as n').innerJoin('calls as c', 'c.id', 'n.call_id').select('n.payment_reference')
    .where('n.unit_id', '=', unitId).where('c.status', '=', 'issued').orderBy('c.due_date', 'desc').executeTakeFirst();
  return r?.payment_reference ?? fallback;
}

// ---------------------------------------------------------------- payment plans (ARR-04)
export async function planProgress(trx: Tx, plan: { id: string; unit_id: string; starts_on: string; total_cents: number; status: string }, today = todayIso()) {
  const instalments = await trx.selectFrom('payment_plan_instalments').select(['no', 'due_on', 'amount_cents']).where('plan_id', '=', plan.id).orderBy('no').execute();
  const paid = await trx.selectFrom('payments').select(sql<number>`coalesce(sum(amount_cents), 0)::bigint`.as('s'))
    .where('unit_id', '=', plan.unit_id).where('status', '=', 'active').where('paid_on', '>=', plan.starts_on).executeTakeFirstOrThrow();
  const paidCents = Math.min(Number(paid.s), plan.total_cents);
  let cumulative = 0;
  let lateSince: string | null = null;
  let dueToDate = 0;
  const rows = instalments.map((i) => {
    cumulative += i.amount_cents;
    const covered = paidCents >= cumulative;
    if (i.due_on <= today) dueToDate += i.amount_cents;
    if (!covered && i.due_on < today && !lateSince) lateSince = i.due_on;
    return { ...i, paid: covered ? i.amount_cents : Math.max(0, paidCents - (cumulative - i.amount_cents)) };
  });
  const lateDays = lateSince ? daysBetween(lateSince, today) : 0;
  return { instalments: rows, paidCents, remainingCents: plan.total_cents - paidCents, dueToDateCents: dueToDate, late: lateDays > 0, lateDays, completed: paidCents >= plan.total_cents };
}

/** Active plan of an account, marked completed once fully paid. */
export async function activePlan(trx: Tx, unitId: string) {
  const plan = await trx.selectFrom('payment_plans').selectAll().where('unit_id', '=', unitId).where('status', '=', 'active').executeTakeFirst();
  if (!plan) return null;
  const progress = await planProgress(trx, plan);
  if (progress.completed) {
    await trx.updateTable('payment_plans').set({ status: 'completed', closed_at: new Date() }).where('id', '=', plan.id).execute();
    return null;
  }
  return { ...plan, ...progress };
}

// ---------------------------------------------------------------- formal demands (ARR-02)
/** What is left to pay of a demand: unpaid part of the items it covers, plus its fee. */
export async function demandRemaining(trx: Tx, demandId: string, unitId: string) {
  const covered = await trx.selectFrom('formal_demand_items').select('target_entry_id').where('demand_id', '=', demandId).execute();
  const fee = await trx.selectFrom('formal_demands').select('fee_entry_id').where('id', '=', demandId).executeTakeFirstOrThrow();
  const ids = new Set([...covered.map((c) => String(c.target_entry_id)), ...(fee.fee_entry_id ? [String(fee.fee_entry_id)] : [])]);
  const items = await openItems(trx, unitId);
  return items.filter((i) => ids.has(String(i.id))).reduce((s, i) => s + Math.max(0, i.outstanding), 0);
}

/** Open demands of an account; those fully paid are closed on the way. */
export async function openDemands(trx: Tx, unitId: string) {
  const list = await trx.selectFrom('formal_demands').selectAll().where('unit_id', '=', unitId).where('status', 'in', ['open', 'lawyer']).orderBy('issued_on').execute();
  const out = [];
  for (const d of list) {
    const remaining = await demandRemaining(trx, d.id, unitId);
    if (remaining === 0 && d.status === 'open') {
      await trx.updateTable('formal_demands').set({ status: 'settled', closed_at: new Date() }).where('id', '=', d.id).execute();
      continue;
    }
    out.push({ ...d, remaining_cents: remaining });
  }
  return out;
}

// ---------------------------------------------------------------- late interest (ARR-03)
interface InterestLine { unitId: string; entryId: string; description: string; from: string; to: string; interest: number }

/**
 * Interest due on each unpaid item up to `asOf`, on the amount still unpaid day by day (a payment stops interest on
 * what it settles from its date). Runs from the formal demand covering the item (art. 664-77), or from the due date
 * plus grace days when the règlement says so; never twice for the same days. No interest on interest or fees.
 */
export async function computeInterest(trx: Tx, propertyId: string, asOf: string) {
  const s = await recoverySettings(trx, propertyId);
  if (s.interest_rate_bp <= 0) throw new HttpError(409, 'interest_not_configured');
  const accounts = [];
  for (const u of await mainAccounts(trx, propertyId)) {
    const plan = await activePlan(trx, u.id);
    if (plan?.freeze_interest) continue;
    const items = (await openItems(trx, u.id)).filter((i) => ['opening', 'call', 'adjustment'].includes(i.kind));
    if (!items.length) continue;
    const ids = items.map((i) => i.id);
    const demanded = await trx.selectFrom('formal_demand_items as fi').innerJoin('formal_demands as d', 'd.id', 'fi.demand_id')
      .select(['fi.target_entry_id', sql<string>`min(d.issued_on)::text`.as('since')])
      .where('fi.target_entry_id', 'in', ids).where('d.status', 'in', ['open', 'lawyer', 'settled']).groupBy('fi.target_entry_id').execute();
    const since = new Map(demanded.map((d) => [String(d.target_entry_id), d.since]));
    const charged = await trx.selectFrom('interest_lines as l').innerJoin('interest_runs as r', 'r.id', 'l.run_id')
      .select(['l.target_entry_id', sql<string>`max(l.to_date)::text`.as('to')])
      .where('l.target_entry_id', 'in', ids).where('r.status', '=', 'posted').groupBy('l.target_entry_id').execute();
    const chargedTo = new Map(charged.map((c) => [String(c.target_entry_id), c.to]));
    const allocs = await trx.selectFrom('payment_allocations as a')
      .leftJoin('payments as p', 'p.id', 'a.payment_id').leftJoin('ledger_entries as c', 'c.id', 'a.credit_entry_id')
      .select(['a.target_entry_id', 'a.amount_cents', sql<string>`coalesce(p.paid_on, c.entry_date)::text`.as('on')])
      .where('a.target_entry_id', 'in', ids).execute();
    const lines: InterestLine[] = [];
    for (const item of items) {
      const start = s.interest_from === 'formal_demand' ? since.get(String(item.id)) : addDays(item.due, s.interest_grace_days);
      if (!start) continue;
      const from = [start, chargedTo.get(String(item.id)) ?? start].sort().at(-1)!;
      if (from >= asOf) continue;
      // amount still unpaid on each day of (from, asOf]
      const settled = allocs.filter((x) => String(x.target_entry_id) === String(item.id)).sort((x, y) => (x.on < y.on ? -1 : 1));
      let cents = 0;
      let day = from;
      while (day < asOf) {
        const next = addDays(day, 1);
        const unpaid = item.amount_cents - settled.filter((x) => x.on < next).reduce((t, x) => t + x.amount_cents, 0);
        if (unpaid > 0) cents += unpaid;
        day = next;
      }
      const interest = Math.round((cents * s.interest_rate_bp) / 10_000 / 365);
      if (interest > 0) lines.push({ unitId: u.id, entryId: String(item.id), description: item.description, from, to: asOf, interest });
    }
    const total = lines.reduce((t, l) => t + l.interest, 0);
    if (total > 0) accounts.push({ unitId: u.id, ref: u.ref, interestCents: total, lines });
  }
  return { asOf, rateBp: s.interest_rate_bp, from: s.interest_from, totalCents: accounts.reduce((t, a) => t + a.interestCents, 0), accounts };
}

export async function postInterest(trx: Tx, o: { tenantId: string; propertyId: string; asOf: string; userId: string }) {
  await sql`select pg_advisory_xact_lock(hashtext(${`interest:${o.propertyId}`}))`.execute(trx);
  const c = await computeInterest(trx, o.propertyId, o.asOf);
  if (c.totalCents <= 0) throw new HttpError(409, 'no_interest_due');
  const run = await trx.insertInto('interest_runs').values({
    tenant_id: o.tenantId, property_id: o.propertyId, as_of: o.asOf, rate_bp: c.rateBp, total_cents: c.totalCents, accounts: c.accounts.length, posted_by: o.userId,
  }).returning('id').executeTakeFirstOrThrow();
  const pct = (c.rateBp / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
  for (const a of c.accounts) {
    for (const l of a.lines) {
      await trx.insertInto('interest_lines').values({ tenant_id: o.tenantId, run_id: run.id, unit_id: a.unitId, target_entry_id: l.entryId, from_date: l.from, to_date: l.to, interest_cents: l.interest }).execute();
    }
    await trx.insertInto('ledger_entries').values({
      tenant_id: o.tenantId, property_id: o.propertyId, unit_id: a.unitId, entry_date: o.asOf, kind: 'interest',
      description: `Intérêts de retard au ${o.asOf.split('-').reverse().join('/')} (${pct} %/an) / Late interest`, amount_cents: a.interestCents,
      interest_run_id: run.id, created_by: o.userId,
    }).execute();
    await reallocateAccount(trx, o.tenantId, a.unitId);
  }
  return { runId: run.id, totalCents: c.totalCents, accounts: c.accounts.length };
}

export async function cancelInterestRun(trx: Tx, o: { tenantId: string; propertyId: string; runId: string; userId: string; reason: string }) {
  const run = await trx.selectFrom('interest_runs').selectAll().where('id', '=', o.runId).where('property_id', '=', o.propertyId).forUpdate().executeTakeFirst();
  if (!run) throw new HttpError(404, 'not_found');
  if (run.status !== 'posted') throw new HttpError(409, 'already_cancelled');
  const later = await trx.selectFrom('interest_runs').select('id').where('property_id', '=', o.propertyId).where('status', '=', 'posted').where('id', '!=', run.id)
    .where('posted_at', '>', sql<Date>`(select r.posted_at from interest_runs r where r.id = ${run.id}::uuid)`).executeTakeFirst();
  if (later) throw new HttpError(409, 'cancel_latest_first');
  const entries = await trx.selectFrom('ledger_entries').select(['id', 'unit_id', 'amount_cents', 'description']).where('interest_run_id', '=', run.id).where('kind', '=', 'interest').execute();
  for (const e of entries) {
    await trx.insertInto('ledger_entries').values({
      tenant_id: o.tenantId, property_id: o.propertyId, unit_id: e.unit_id, entry_date: todayIso(), kind: 'reversal',
      description: `Annulation / reversal: ${e.description}`, amount_cents: -e.amount_cents, reverses_entry_id: e.id, interest_run_id: run.id, created_by: o.userId,
    }).execute();
  }
  await trx.updateTable('interest_runs').set({ status: 'cancelled', cancelled_at: new Date(), cancel_reason: o.reason }).where('id', '=', run.id).execute();
  for (const u of new Set(entries.map((e) => e.unit_id))) await reallocateAccount(trx, o.tenantId, u);
  return { reversed: entries.length };
}

// ---------------------------------------------------------------- graduated recovery: where each account stands
export type NextStep = 'reminder' | 'formal_demand' | 'lawyer' | null;

export async function recoveryState(trx: Tx, unitId: string, s: { demand_after_days: number }, age?: Awaited<ReturnType<typeof ageing>>) {
  const a = age ?? (await ageing(trx, unitId));
  const plan = await activePlan(trx, unitId);
  const demands = await openDemands(trx, unitId);
  const lastReminder = await trx.selectFrom('reminders').select(['level', 'created_at']).where('unit_id', '=', unitId).orderBy('created_at', 'desc').executeTakeFirst();
  const today = todayIso();
  const demand = demands.at(-1) ?? null;
  let next: NextStep = null;
  if (a.overdue > 0 && !(plan && !plan.late)) {
    if (demand?.status === 'lawyer') next = null;
    else if (demand) next = demand.deadline_on < today ? 'lawyer' : null;
    else if (a.daysOverdue >= s.demand_after_days && lastReminder && daysBetween(new Date(lastReminder.created_at).toISOString().slice(0, 10), today) >= 7) next = 'formal_demand';
    else if (!lastReminder || daysBetween(new Date(lastReminder.created_at).toISOString().slice(0, 10), today) >= 7) next = 'reminder';
  }
  return {
    reminderLevel: lastReminder?.level ?? 0,
    demand: demand ? { id: demand.id, number: demand.number, status: demand.status, issuedOn: demand.issued_on, deadlineOn: demand.deadline_on, remainingCents: demand.remaining_cents } : null,
    plan: plan ? { id: plan.id, late: plan.late, lateDays: plan.lateDays, remainingCents: plan.remainingCents } : null,
    next,
  };
}

// ---------------------------------------------------------------- 25 % arrears alert (art. 664-104)
export async function arrearsRatio(trx: Tx, propertyId: string, today = todayIso()) {
  const called = await trx.selectFrom('ledger_entries as e').select(sql<number>`coalesce(sum(e.amount_cents), 0)::bigint`.as('s'))
    .where('e.property_id', '=', propertyId).where('e.notice_id', 'is not', null).where('e.kind', 'in', ['call', 'reversal'])
    .where('e.entry_date', '>', addDays(today, -365)).where('e.entry_date', '<=', today).executeTakeFirstOrThrow();
  let overdue = 0;
  for (const u of await mainAccounts(trx, propertyId)) overdue += (await ageing(trx, u.id, today)).overdue;
  const calledCents = Number(called.s);
  const pct = calledCents > 0 ? Math.round((overdue / calledCents) * 1000) / 10 : 0;
  return { overdueCents: overdue, calledCents, pct };
}

const RANK = { ok: 0, warning: 1, critical: 2 } as const;

/** Compare arrears with the alert levels; email the staff in charge when the level goes up. */
export async function evaluateArrearsAlert(trx: Tx, tenantId: string, propertyId: string) {
  const s = await recoverySettings(trx, propertyId);
  const r = await arrearsRatio(trx, propertyId);
  const level: keyof typeof RANK = r.pct >= 25 ? 'critical' : r.pct >= s.arrears_warning_pct ? 'warning' : 'ok';
  if (level !== s.arrears_alert_level) {
    await trx.updateTable('properties').set({ arrears_alert_level: level, arrears_alert_at: new Date() }).where('id', '=', propertyId).execute();
    if (RANK[level] > RANK[s.arrears_alert_level] && level !== 'ok') {
      const staff = await trx.selectFrom('memberships as m').innerJoin('users as u', 'u.id', 'm.user_id').select(['u.email'])
        .where('m.tenant_id', '=', tenantId).where('m.status', '=', 'active').where('m.role', 'in', ['manager_admin', 'property_officer', 'accountant'])
        .where((eb) => eb.or([eb('m.all_properties', '=', true), eb.exists(eb.selectFrom('membership_properties as mp').select('mp.property_id').whereRef('mp.membership_id', '=', 'm.id').where('mp.property_id', '=', propertyId))]))
        .execute();
      const mail = arrearsAlertEmail({ propertyName: s.name, level, pct: r.pct, overdue: r.overdueCents, called: r.calledCents, warningPct: s.arrears_warning_pct, url: `${config.APP_ORIGIN}/app/properties/${propertyId}?tab=arrears` });
      for (const m of staff) await queueEmail(trx, { tenantId, to: m.email, kind: 'arrears_alert', entityType: 'property', entityId: propertyId, ...mail });
    }
  }
  return { ...r, level, warningPct: s.arrears_warning_pct };
}

// ---------------------------------------------------------------- état daté (ARR-07)
export async function etatDateFigures(trx: Tx, propertyId: string, unitId: string, asOf = todayIso()) {
  const items = (await openItems(trx, unitId)).filter((i) => i.outstanding > 0);
  const lines = items.map((i) => ({ description: i.description, due: i.due, kind: i.kind, outstanding: i.outstanding }));
  const overdue = lines.filter((l) => l.due <= asOf);
  const notDue = lines.filter((l) => l.due > asOf);
  const age = await ageing(trx, unitId, asOf);
  const reserve = await trx.selectFrom('ledger_entries as e').select(sql<number>`coalesce(sum(e.amount_cents), 0)::bigint`.as('s'))
    .where('e.unit_id', '=', unitId).where('e.component', '=', 'reserve').where('e.kind', 'in', ['call', 'reversal']).executeTakeFirstOrThrow();
  // calls still to come under the approved budget of the current year, estimated from the account's last notice
  const budget = await trx.selectFrom('budgets').select(['id', 'label', 'schedule']).where('property_id', '=', propertyId).where('status', '=', 'approved')
    .where('year_start', '<=', asOf).orderBy('year_start', 'desc').executeTakeFirst();
  let upcoming: { label: string; periodsLeft: number; perPeriod: number; total: number } | null = null;
  if (budget) {
    const periods = PERIODS_PER_YEAR[budget.schedule];
    const issued = await trx.selectFrom('calls').select(sql<number>`count(*)::int`.as('n')).where('budget_id', '=', budget.id).where('status', '=', 'issued').executeTakeFirstOrThrow();
    const last = await trx.selectFrom('call_notices as n').innerJoin('calls as c', 'c.id', 'n.call_id').select('n.amount_cents')
      .where('c.budget_id', '=', budget.id).where('c.status', '=', 'issued').where('n.unit_id', '=', unitId).orderBy('c.due_date', 'desc').executeTakeFirst();
    const left = Math.max(0, periods - issued.n);
    if (last && left > 0) upcoming = { label: budget.label, periodsLeft: left, perPeriod: last.amount_cents, total: left * last.amount_cents };
  }
  const demands = (await openDemands(trx, unitId)).map((d) => ({ number: d.number, issuedOn: d.issued_on, status: d.status, remaining: d.remaining_cents, lawyer: d.lawyer }));
  const plan = await activePlan(trx, unitId);
  return {
    asOf,
    owedBySeller: { overdue: overdue, notDue, totalCents: lines.reduce((s, l) => s + l.outstanding, 0) },
    owedToSeller: { creditCents: age.credit },
    upcoming,
    reserveCents: Number(reserve.s),
    procedures: { demands, plan: plan ? { remainingCents: plan.remainingCents, late: plan.late } : null },
  };
}
export type EtatDateFigures = Awaited<ReturnType<typeof etatDateFigures>>;

/** Check the 25 % arrears alert of every property every few hours, so the staff are told even if nobody opens the app. */
export function startArrearsWatch(withScopeFn: typeof import('../db/pool.js').withScope, intervalMs = 6 * 3600_000) {
  const run = async () => {
    try {
      const tenants = await withScopeFn({ operator: true }, (trx) => trx.selectFrom('tenants').select('id').where('status', '=', 'active').execute());
      for (const t of tenants) {
        await withScopeFn({ tenantId: t.id }, async (trx) => {
          const props = await trx.selectFrom('properties').select('id').where('status', '=', 'active').execute();
          for (const p of props) await evaluateArrearsAlert(trx, t.id, p.id);
        });
      }
    } catch (err) {
      console.error('[recovery] arrears watch error', err);
    }
  };
  setTimeout(run, 60_000);
  return setInterval(run, intervalMs);
}
