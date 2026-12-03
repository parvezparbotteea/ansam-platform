import { apportion, PERIODS_PER_YEAR } from '@ansam/domain';
import { sql } from 'kysely';
import type { Tx } from '../db/pool.js';
import { HttpError } from '../http.js';
import { reallocateAccount } from './payments.js';
import { loadBudget, sharesByKey, today } from './service.js';

/**
 * Year-end adjustment (régularisation, BUD-08).
 * For each account: its share of the actual expenses (by the key of each heading)
 * minus the operating amounts it was actually called for this budget year.
 * > 0 the owner owes the difference; < 0 the owner is refunded (credit that settles the next calls).
 * The reserve fund (fonds de prévoyance) is not adjusted.
 */

export interface ActualLine { budgetLineId?: string | null; heading: string; keyId: string; actualCents: number }

export async function computeYearEnd(trx: Tx, propertyId: string, budgetId: string, input: ActualLine[]) {
  const budget = await loadBudget(trx, propertyId, budgetId);
  const budgetLines = await trx.selectFrom('budget_lines').select(['id', 'heading', 'key_id', 'amount_cents', 'position']).where('budget_id', '=', budgetId).orderBy('position').execute();
  const keys = await trx.selectFrom('apportionment_keys').selectAll().where('property_id', '=', propertyId).execute();
  const keyById = new Map(keys.map((k) => [k.id, k]));

  const lines = input.map((l, i) => {
    const bl = l.budgetLineId ? budgetLines.find((b) => b.id === l.budgetLineId) : undefined;
    if (l.budgetLineId && !bl) throw new HttpError(400, 'invalid_budget_line');
    if (!keyById.has(l.keyId)) throw new HttpError(400, 'invalid_key');
    return { heading: l.heading, keyId: l.keyId, budgetCents: bl?.amount_cents ?? 0, actualCents: l.actualCents, position: i };
  });
  // a budgeted heading left out counts as spent as budgeted? No: it must be stated explicitly (0 if nothing was spent)
  const missing = budgetLines.filter((b) => !input.some((l) => l.budgetLineId === b.id));
  if (missing.length) throw new HttpError(400, 'year_end_missing_lines', { headings: missing.map((m) => m.heading) });

  // what each unit was called for, per key (operating part of the issued calls of this budget)
  const called = await trx.selectFrom('call_lines as l').innerJoin('call_notices as n', 'n.id', 'l.notice_id').innerJoin('calls as c', 'c.id', 'n.call_id')
    .select(['l.unit_id', 'l.key_id', sql<number>`sum(l.amount_cents)::bigint`.as('amount')])
    .where('c.budget_id', '=', budgetId).where('c.status', '=', 'issued').where('l.component', '=', 'operating')
    .groupBy(['l.unit_id', 'l.key_id']).execute();
  const calledPeriods = await trx.selectFrom('calls').select(sql<number>`count(*)::int`.as('n'))
    .where('budget_id', '=', budgetId).where('status', '=', 'issued').executeTakeFirstOrThrow();

  // actual expenses apportioned per key, with the tantièmes as they are now
  const actualPerKey = new Map<string, number>();
  for (const l of lines) actualPerKey.set(l.keyId, (actualPerKey.get(l.keyId) ?? 0) + l.actualCents);
  const shares = await sharesByKey(trx, propertyId);
  const unbalanced = [...actualPerKey.entries()].filter(([k, amt]) => amt > 0 && (shares.get(k) ?? []).reduce((s, x) => s + x.shares, 0) !== keyById.get(k)!.declared_total);
  if (unbalanced.length) throw new HttpError(409, 'keys_not_balanced', { keys: unbalanced.map(([k]) => keyById.get(k)!.code) });

  const perUnit = new Map<string, number>();
  const add = (unitId: string, cents: number) => perUnit.set(unitId, (perUnit.get(unitId) ?? 0) + cents);
  for (const [keyId, amount] of actualPerKey) {
    if (amount === 0) continue;
    const weighted = (shares.get(keyId) ?? []).filter((s) => s.shares > 0);
    if (!weighted.length) throw new HttpError(409, 'keys_not_balanced', { keys: [keyById.get(keyId)!.code] });
    for (const r of apportion(amount, weighted.map((s) => ({ key: s.unitId, weight: s.shares })))) add(r.key, r.amount);
  }
  for (const c of called) add(c.unit_id, -Number(c.amount));

  // an attached parking / store room is settled on its main unit's account
  const units = await trx.selectFrom('units').select(['id', 'ref', 'attached_to_unit_id']).where('property_id', '=', propertyId).execute();
  const unitById = new Map(units.map((u) => [u.id, u]));
  const perAccount = new Map<string, number>();
  for (const [unitId, cents] of perUnit) {
    const account = unitById.get(unitId)?.attached_to_unit_id ?? unitId;
    perAccount.set(account, (perAccount.get(account) ?? 0) + cents);
  }
  const accounts = [...perAccount.entries()]
    .map(([unitId, amountCents]) => ({ unitId, ref: unitById.get(unitId)?.ref ?? '?', amountCents }))
    .sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }));

  const calledTotal = called.reduce((s, c) => s + Number(c.amount), 0);
  const actualTotal = lines.reduce((s, l) => s + l.actualCents, 0);
  return {
    budget, lines, accounts,
    totals: {
      budgetCents: budgetLines.reduce((s, b) => s + b.amount_cents, 0), calledCents: calledTotal, actualCents: actualTotal,
      differenceCents: actualTotal - calledTotal,
      toCollectCents: accounts.filter((a) => a.amountCents > 0).reduce((s, a) => s + a.amountCents, 0),
      toRefundCents: -accounts.filter((a) => a.amountCents < 0).reduce((s, a) => s + a.amountCents, 0),
    },
    calledPeriods: calledPeriods.n, periods: PERIODS_PER_YEAR[budget.schedule],
  };
}

export async function postYearEnd(trx: Tx, opts: { tenantId: string; propertyId: string; budgetId: string; userId: string; lines: ActualLine[]; entryDate?: string; note?: string | null }) {
  await sql`select pg_advisory_xact_lock(hashtext(${`yearend:${opts.budgetId}`}))`.execute(trx);
  const r = await computeYearEnd(trx, opts.propertyId, opts.budgetId, opts.lines);
  if (r.budget.status !== 'approved') throw new HttpError(409, 'budget_not_approved');
  if (r.calledPeriods === 0) throw new HttpError(409, 'year_end_no_calls');
  const date = opts.entryDate ?? today();
  const adj = await trx.insertInto('year_end_adjustments').values({
    tenant_id: opts.tenantId, property_id: opts.propertyId, budget_id: opts.budgetId, entry_date: date,
    budget_cents: r.totals.budgetCents, actual_cents: r.totals.actualCents, note: opts.note || null, posted_by: opts.userId,
  }).returning('id').executeTakeFirstOrThrow();
  await trx.insertInto('year_end_lines').values(r.lines.map((l) => ({
    tenant_id: opts.tenantId, adjustment_id: adj.id, heading: l.heading, key_id: l.keyId, budget_cents: l.budgetCents, actual_cents: l.actualCents, position: l.position,
  }))).execute();
  for (const acc of r.accounts) {
    if (acc.amountCents === 0) continue;
    await trx.insertInto('ledger_entries').values({
      tenant_id: opts.tenantId, property_id: opts.propertyId, unit_id: acc.unitId, entry_date: date, kind: 'adjustment', component: 'operating',
      description: `Régularisation ${r.budget.label} / Year-end adjustment`, amount_cents: acc.amountCents, adjustment_id: adj.id, created_by: opts.userId,
    }).execute();
  }
  await trx.updateTable('budgets').set({ status: 'closed' }).where('id', '=', opts.budgetId).execute();
  for (const acc of r.accounts) if (acc.amountCents !== 0) await reallocateAccount(trx, opts.tenantId, acc.unitId);
  return { id: adj.id, ...r.totals, accounts: r.accounts.filter((a) => a.amountCents !== 0).length };
}

/** Cancel a posted adjustment posted by mistake: every entry is reversed, the budget is open again (ACC-09). */
export async function cancelYearEnd(trx: Tx, opts: { tenantId: string; propertyId: string; budgetId: string; userId: string; reason: string }) {
  const adj = await trx.selectFrom('year_end_adjustments').selectAll().where('budget_id', '=', opts.budgetId)
    .where('property_id', '=', opts.propertyId).where('status', '=', 'posted').forUpdate().executeTakeFirst();
  if (!adj) throw new HttpError(404, 'not_found');
  const entries = await trx.selectFrom('ledger_entries').select(['id', 'unit_id', 'amount_cents', 'description']).where('adjustment_id', '=', adj.id).execute();
  for (const e of entries) {
    await trx.insertInto('ledger_entries').values({
      tenant_id: opts.tenantId, property_id: opts.propertyId, unit_id: e.unit_id, entry_date: today(), kind: 'reversal', component: 'operating',
      description: `Annulation / reversal: ${e.description}`, amount_cents: -e.amount_cents, reverses_entry_id: e.id, adjustment_id: adj.id, created_by: opts.userId,
    }).execute();
  }
  await trx.updateTable('year_end_adjustments').set({ status: 'cancelled', cancelled_at: new Date(), cancel_reason: opts.reason }).where('id', '=', adj.id).execute();
  await trx.updateTable('budgets').set({ status: 'approved' }).where('id', '=', opts.budgetId).execute();
  for (const unitId of new Set(entries.map((e) => e.unit_id))) await reallocateAccount(trx, opts.tenantId, unitId);
  return { reversed: entries.length };
}
