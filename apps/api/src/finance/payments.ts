import { sql } from 'kysely';
import type { Tx } from '../db/pool.js';
import type { PayMethod } from '../db/types.js';
import { HttpError } from '../http.js';

export const PAY_METHODS = ['bank_transfer', 'juice', 'cheque', 'cash', 'other'] as const;

/**
 * Debit items of an account still to settle, oldest due first.
 * A debit item = an opening balance, a call, a charge (adjustment, interest, fee) that was not reversed.
 */
export async function openItems(trx: Tx, unitId: string) {
  const rows = await trx.selectFrom('ledger_entries as e')
    .leftJoin('call_notices as n', 'n.id', 'e.notice_id')
    .leftJoin('calls as c', 'c.id', 'n.call_id')
    .select(['e.id', 'e.kind', 'e.description', 'e.amount_cents', 'e.entry_date', 'c.due_date', 'n.payment_reference',
      sql<number>`coalesce((select sum(a.amount_cents) from payment_allocations a where a.target_entry_id = e.id), 0)::bigint`.as('allocated')])
    .where('e.unit_id', '=', unitId).where('e.amount_cents', '>', 0).where('e.kind', 'in', ['opening', 'call', 'adjustment', 'interest', 'fee'])
    .where((eb) => eb.not(eb.exists(eb.selectFrom('ledger_entries as r').select('r.id').whereRef('r.reverses_entry_id', '=', 'e.id'))))
    .execute();
  return rows
    .map((r) => ({ ...r, due: r.due_date ?? r.entry_date, outstanding: r.amount_cents - Number(r.allocated) }))
    .sort((a, b) => (a.due === b.due ? Number(a.id) - Number(b.id) : a.due < b.due ? -1 : 1));
}

/**
 * Recompute the allocation of every active payment of an account, oldest payment to oldest debt (PAY-07).
 * Deterministic and idempotent: called after any change on the account (payment, reversal, call issued or cancelled),
 * so an advance payment automatically settles the next call.
 */
export async function reallocateAccount(trx: Tx, tenantId: string, unitId: string) {
  // every allocation of this account is rebuilt (allocations never cross accounts)
  await trx.deleteFrom('payment_allocations')
    .where('target_entry_id', 'in', trx.selectFrom('ledger_entries').select('id').where('unit_id', '=', unitId)).execute();
  const sources = await creditSources(trx, unitId);
  const items = (await openItems(trx, unitId)).map((i) => ({ id: i.id, left: i.amount_cents }));
  for (const s of sources) {
    let left = s.amount;
    for (const item of items) {
      if (left === 0) break;
      if (item.left === 0) continue;
      const take = Math.min(left, item.left);
      await trx.insertInto('payment_allocations').values({
        tenant_id: tenantId, payment_id: s.paymentId, credit_entry_id: s.creditEntryId, target_entry_id: item.id, amount_cents: take,
      }).execute();
      item.left -= take;
      left -= take;
    }
  }
}

/**
 * Credits of an account that settle debts, oldest first: active payments, and credit adjustments
 * (year-end refund, seller's balance moved out) that were not reversed.
 */
async function creditSources(trx: Tx, unitId: string) {
  const payments = await trx.selectFrom('payments').select(['id', 'amount_cents', 'paid_on', 'receipt_number'])
    .where('unit_id', '=', unitId).where('status', '=', 'active').execute();
  const credits = await trx.selectFrom('ledger_entries as e').select(['e.id', 'e.amount_cents', 'e.entry_date'])
    .where('e.unit_id', '=', unitId).where('e.kind', 'in', ['adjustment', 'opening']).where('e.amount_cents', '<', 0)
    .where((eb) => eb.not(eb.exists(eb.selectFrom('ledger_entries as r').select('r.id').whereRef('r.reverses_entry_id', '=', 'e.id'))))
    .execute();
  return [
    ...payments.map((p) => ({ date: p.paid_on, order: p.receipt_number, amount: p.amount_cents, paymentId: p.id as string | null, creditEntryId: null as string | null })),
    ...credits.map((c) => ({ date: c.entry_date, order: Number(c.id), amount: -c.amount_cents, paymentId: null, creditEntryId: c.id })),
  ].sort((a, b) => (a.date === b.date ? a.order - b.order : a.date < b.date ? -1 : 1));
}

/** Credit of an account not yet used to settle a debt (advance payment, refund). */
export async function unusedCredit(trx: Tx, unitId: string) {
  const sources = await creditSources(trx, unitId);
  const used = await trx.selectFrom('payment_allocations as a').innerJoin('ledger_entries as e', 'e.id', 'a.target_entry_id')
    .select(sql<number>`coalesce(sum(a.amount_cents), 0)::bigint`.as('u')).where('e.unit_id', '=', unitId).executeTakeFirstOrThrow();
  return sources.reduce((s, x) => s + x.amount, 0) - Number(used.u);
}

export interface NewPayment {
  tenantId: string; propertyId: string; unitId: string; amountCents: number; paidOn: string; method: PayMethod;
  reference: string | null; declarationId?: string | null; userId: string;
}

/** Record a confirmed payment: receipt number, credit on the owner account, allocation (PAY-06/07). */
export async function recordPayment(trx: Tx, p: NewPayment) {
  const unit = await trx.selectFrom('units').select(['id', 'ref', 'attached_to_unit_id']).where('id', '=', p.unitId).where('property_id', '=', p.propertyId).executeTakeFirst();
  if (!unit || unit.attached_to_unit_id) throw new HttpError(400, 'invalid_account');
  // receipt numbers are sequential per property; the lock prevents two receipts getting the same number
  await sql`select pg_advisory_xact_lock(hashtext(${`receipt:${p.propertyId}`}))`.execute(trx);
  const last = await trx.selectFrom('payments').select(sql<number>`coalesce(max(receipt_number), 0)::int`.as('n')).where('property_id', '=', p.propertyId).executeTakeFirstOrThrow();
  const payment = await trx.insertInto('payments').values({
    tenant_id: p.tenantId, property_id: p.propertyId, unit_id: p.unitId, receipt_number: last.n + 1, amount_cents: p.amountCents,
    paid_on: p.paidOn, method: p.method, reference: p.reference, declaration_id: p.declarationId ?? null, recorded_by: p.userId,
  }).returning(['id', 'receipt_number']).executeTakeFirstOrThrow();
  const entry = await trx.insertInto('ledger_entries').values({
    tenant_id: p.tenantId, property_id: p.propertyId, unit_id: p.unitId, entry_date: p.paidOn, kind: 'payment',
    description: `Paiement / Payment — reçu n° ${payment.receipt_number}${p.reference ? ` (${p.reference})` : ''}`,
    amount_cents: -p.amountCents, payment_id: payment.id, created_by: p.userId,
  }).returning('id').executeTakeFirstOrThrow();
  await trx.updateTable('payments').set({ ledger_entry_id: entry.id }).where('id', '=', payment.id).execute();
  await reallocateAccount(trx, p.tenantId, p.unitId);
  return payment;
}

/** Reverse a payment recorded by mistake: counter-entry, allocations recomputed, nothing deleted (ACC-09). */
export async function reversePayment(trx: Tx, opts: { tenantId: string; propertyId: string; paymentId: string; userId: string; reason: string }) {
  const p = await trx.selectFrom('payments').selectAll().where('id', '=', opts.paymentId).where('property_id', '=', opts.propertyId).forUpdate().executeTakeFirst();
  if (!p) throw new HttpError(404, 'not_found');
  if (p.status !== 'active') throw new HttpError(409, 'payment_already_reversed');
  await trx.insertInto('ledger_entries').values({
    tenant_id: opts.tenantId, property_id: opts.propertyId, unit_id: p.unit_id, entry_date: new Date().toISOString().slice(0, 10), kind: 'reversal',
    description: `Annulation reçu n° ${p.receipt_number} / Receipt reversed: ${opts.reason}`, amount_cents: p.amount_cents,
    reverses_entry_id: p.ledger_entry_id, payment_id: p.id, created_by: opts.userId,
  }).execute();
  await trx.updateTable('payments').set({ status: 'reversed', reversed_at: new Date(), reverse_reason: opts.reason }).where('id', '=', p.id).execute();
  await trx.deleteFrom('payment_allocations').where('payment_id', '=', p.id).execute();
  await reallocateAccount(trx, opts.tenantId, p.unit_id);
  return p;
}

export type AgeBucket = 'not_due' | 'd0_30' | 'd31_60' | 'd61_90' | 'd90_plus';

function daysBetween(fromIso: string, toIso: string) {
  return Math.floor((Date.parse(toIso) - Date.parse(fromIso)) / 86_400_000);
}

/** Aged balance of an account (ARR-09). */
export async function ageing(trx: Tx, unitId: string, today = new Date().toISOString().slice(0, 10)) {
  const items = await openItems(trx, unitId);
  const buckets: Record<AgeBucket, number> = { not_due: 0, d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
  let oldestDue: string | null = null;
  for (const i of items) {
    if (i.outstanding <= 0) continue;
    const days = daysBetween(i.due, today);
    const b: AgeBucket = days < 0 ? 'not_due' : days <= 30 ? 'd0_30' : days <= 60 ? 'd31_60' : days <= 90 ? 'd61_90' : 'd90_plus';
    buckets[b] += i.outstanding;
    if (days >= 0 && (!oldestDue || i.due < oldestDue)) oldestDue = i.due;
  }
  const credit = await unusedCredit(trx, unitId);
  const overdue = buckets.d0_30 + buckets.d31_60 + buckets.d61_90 + buckets.d90_plus;
  return { buckets, overdue, notDue: buckets.not_due, credit, oldestDue, daysOverdue: oldestDue ? daysBetween(oldestDue, today) : 0 };
}
