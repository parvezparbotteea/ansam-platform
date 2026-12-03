import { computeCallLines, minimumReserve, PERIODS_PER_YEAR, schedulePeriods, type CallLine } from '@ansam/domain';
import { sql } from 'kysely';
import { config } from '../config.js';
import type { Tx } from '../db/pool.js';
import { queueEmail } from '../email.js';
import { HttpError } from '../http.js';
import { callEmail, type PayTo } from '../messages.js';
import { noticeLabels, renderNoticePdf } from '../pdf/notice.js';
import { reallocateAccount } from './payments.js';

export const today = () => new Date().toISOString().slice(0, 10);

export async function loadBudget(trx: Tx, propertyId: string, budgetId: string) {
  const b = await trx.selectFrom('budgets').selectAll().where('id', '=', budgetId).where('property_id', '=', propertyId).executeTakeFirst();
  if (!b) throw new HttpError(404, 'not_found');
  return b;
}

export async function budgetTotals(trx: Tx, budgetId: string) {
  const lines = await trx.selectFrom('budget_lines').select(['id', 'heading', 'key_id', 'amount_cents', 'position']).where('budget_id', '=', budgetId).orderBy('position').execute();
  const operating = lines.reduce((s, l) => s + l.amount_cents, 0);
  return { lines, operating, minReserve: minimumReserve(operating) };
}

/** Active tantièmes per key for active units of the property. */
export async function sharesByKey(trx: Tx, propertyId: string) {
  const rows = await trx.selectFrom('unit_shares as s').innerJoin('units as u', 'u.id', 's.unit_id')
    .select(['s.key_id', 's.unit_id', 's.shares']).where('u.property_id', '=', propertyId).where('u.status', '=', 'active').execute();
  const map = new Map<string, { unitId: string; shares: number }[]>();
  for (const r of rows) {
    const list = map.get(r.key_id) ?? [];
    list.push({ unitId: r.unit_id, shares: r.shares });
    map.set(r.key_id, list);
  }
  return map;
}

/** Lines of the call for one budget period, after checking every key used balances (PRO-03). */
export async function computeBudgetCall(trx: Tx, propertyId: string, budgetId: string, periodIndex: number) {
  const budget = await loadBudget(trx, propertyId, budgetId);
  if (budget.status !== 'approved') throw new HttpError(409, 'budget_not_approved');
  const periods = PERIODS_PER_YEAR[budget.schedule];
  if (!Number.isInteger(periodIndex) || periodIndex < 0 || periodIndex >= periods) throw new HttpError(400, 'invalid_period');
  const { lines } = await budgetTotals(trx, budgetId);
  const keys = await trx.selectFrom('apportionment_keys').selectAll().where('property_id', '=', propertyId).execute();
  const general = keys.find((k) => k.is_general);
  if (!general) throw new HttpError(409, 'no_general_key');
  const shares = await sharesByKey(trx, propertyId);

  const perKey = new Map<string, number>();
  for (const l of lines) perKey.set(l.key_id, (perKey.get(l.key_id) ?? 0) + l.amount_cents);
  const usedKeyIds = new Set(perKey.keys());
  if (budget.reserve_cents > 0) usedKeyIds.add(general.id);
  const unbalanced = keys.filter((k) => usedKeyIds.has(k.id)).filter((k) =>
    (shares.get(k.id) ?? []).reduce((s, x) => s + x.shares, 0) !== k.declared_total);
  if (unbalanced.length) throw new HttpError(409, 'keys_not_balanced', { keys: unbalanced.map((k) => k.code) });

  const callLines = computeCallLines({
    keys: [...perKey.entries()].map(([keyId, annualAmount]) => ({ keyId, annualAmount, shares: shares.get(keyId) ?? [] })),
    reserve: budget.reserve_cents > 0 ? { keyId: general.id, annualAmount: budget.reserve_cents, shares: shares.get(general.id) ?? [] } : null,
    periodIndex, periods,
  });
  const period = schedulePeriods(budget.year_start, budget.schedule)[periodIndex]!;
  return { budget, period, callLines };
}

/** Group lines by account: an attached parking/store room is billed to its main unit. */
export async function groupByAccount(trx: Tx, propertyId: string, lines: CallLine[]) {
  const units = await trx.selectFrom('units').select(['id', 'ref', 'attached_to_unit_id']).where('property_id', '=', propertyId).execute();
  const byId = new Map(units.map((u) => [u.id, u]));
  const accounts = new Map<string, CallLine[]>();
  for (const l of lines) {
    const account = byId.get(l.unitId)?.attached_to_unit_id ?? l.unitId;
    const list = accounts.get(account) ?? [];
    list.push(l);
    accounts.set(account, list);
  }
  return { accounts, byId };
}

function refPart(s: string) {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '') || 'X';
}

/** Create a draft call with one notice per account and its detailed lines. */
export async function createDraftCall(trx: Tx, opts: {
  tenantId: string; propertyId: string; budgetId: string; periodIndex: number; userId: string;
}) {
  const property = await trx.selectFrom('properties').select(['code']).where('id', '=', opts.propertyId).executeTakeFirstOrThrow();
  const { budget, period, callLines } = await computeBudgetCall(trx, opts.propertyId, opts.budgetId, opts.periodIndex);
  const existing = await trx.selectFrom('calls').select('id').where('budget_id', '=', opts.budgetId)
    .where('period_index', '=', opts.periodIndex).where('status', '<>', 'cancelled').executeTakeFirst();
  if (existing) throw new HttpError(409, 'call_exists_for_period');
  const last = await trx.selectFrom('calls').select(sql<number>`coalesce(max(number), 0)::int`.as('n')).where('property_id', '=', opts.propertyId).executeTakeFirstOrThrow();
  const number = last.n + 1;
  const total = callLines.reduce((s, l) => s + l.amount, 0);
  const call = await trx.insertInto('calls').values({
    tenant_id: opts.tenantId, property_id: opts.propertyId, budget_id: opts.budgetId, period_index: opts.periodIndex, number,
    title: `${period.label} ${budget.label}`, period_start: period.start, period_end: period.end, due_date: period.due,
    total_cents: total, created_by: opts.userId,
  }).returning('id').executeTakeFirstOrThrow();

  const { accounts, byId } = await groupByAccount(trx, opts.propertyId, callLines);
  const residents = await trx.selectFrom('unit_residents').select(['id', 'unit_id', 'full_name']).where('property_id', '=', opts.propertyId).where('status', '=', 'active').execute();
  const residentOf = new Map(residents.map((r) => [r.unit_id, r]));
  const usedRefs = new Set<string>();
  for (const [unitId, lines] of accounts) {
    const unit = byId.get(unitId)!;
    let reference = `${refPart(property.code)}-${refPart(unit.ref)}-${String(number).padStart(2, '0')}`;
    for (let i = 2; usedRefs.has(reference) || (await trx.selectFrom('call_notices').select('id').where('payment_reference', '=', reference).executeTakeFirst()); i++) {
      reference = `${refPart(property.code)}-${refPart(unit.ref)}-${String(number).padStart(2, '0')}-${i}`;
    }
    usedRefs.add(reference);
    const resident = residentOf.get(unitId);
    const notice = await trx.insertInto('call_notices').values({
      tenant_id: opts.tenantId, call_id: call.id, unit_id: unitId, amount_cents: lines.reduce((s, l) => s + l.amount, 0),
      payment_reference: reference, resident_id: resident?.id ?? null, resident_name: resident?.full_name ?? null,
    }).returning('id').executeTakeFirstOrThrow();
    await trx.insertInto('call_lines').values(lines.map((l) => ({
      tenant_id: opts.tenantId, notice_id: notice.id, unit_id: l.unitId, key_id: l.keyId, component: l.component, amount_cents: l.amount,
    }))).execute();
  }
  return { id: call.id, number, total };
}

export async function balanceOf(trx: Tx, unitId: string): Promise<number> {
  const r = await trx.selectFrom('ledger_entries').select(sql<number>`coalesce(sum(amount_cents), 0)::bigint`.as('b')).where('unit_id', '=', unitId).executeTakeFirstOrThrow();
  return Number(r.b);
}

/** Issue a draft call: posts the owner sub-ledger and emails each resident (BUD-06). */
export async function issueCall(trx: Tx, opts: { tenantId: string; propertyId: string; callId: string; userId: string; notify?: boolean; entryDate?: string }) {
  const call = await trx.selectFrom('calls').selectAll().where('id', '=', opts.callId).where('property_id', '=', opts.propertyId).forUpdate().executeTakeFirst();
  if (!call) throw new HttpError(404, 'not_found');
  if (call.status !== 'draft') throw new HttpError(409, 'call_not_draft');

  // the call must still match the budget and the tantièmes as they are now
  if (call.budget_id !== null && call.period_index !== null) {
    const { callLines } = await computeBudgetCall(trx, opts.propertyId, call.budget_id, call.period_index);
    const stored = await trx.selectFrom('call_lines as l').innerJoin('call_notices as n', 'n.id', 'l.notice_id')
      .select(['l.unit_id', 'l.key_id', 'l.component', 'l.amount_cents']).where('n.call_id', '=', call.id).execute();
    const sig = (xs: { u: string; k: string; c: string; a: number }[]) => xs.map((x) => `${x.u}|${x.k}|${x.c}|${x.a}`).sort().join(';');
    if (sig(stored.map((s) => ({ u: s.unit_id, k: s.key_id, c: s.component, a: s.amount_cents }))) !== sig(callLines.map((l) => ({ u: l.unitId, k: l.keyId, c: l.component, a: l.amount })))) {
      throw new HttpError(409, 'call_outdated');
    }
  }

  const property = await trx.selectFrom('properties').selectAll().where('id', '=', opts.propertyId).executeTakeFirstOrThrow();
  const notices = await trx.selectFrom('call_notices as n').innerJoin('units as u', 'u.id', 'n.unit_id')
    .select(['n.id', 'n.unit_id', 'n.amount_cents', 'n.payment_reference', 'u.ref']).where('n.call_id', '=', call.id).execute();
  const date = opts.entryDate ?? today();
  for (const n of notices) {
    const parts = await trx.selectFrom('call_lines').select(['component', sql<number>`sum(amount_cents)::bigint`.as('amount')])
      .where('notice_id', '=', n.id).groupBy('component').execute();
    for (const p of parts) {
      if (Number(p.amount) === 0) continue;
      await trx.insertInto('ledger_entries').values({
        tenant_id: opts.tenantId, property_id: opts.propertyId, unit_id: n.unit_id, entry_date: date, kind: 'call', component: p.component,
        description: `${call.title}${p.component === 'reserve' ? ' — fonds de prévoyance' : ''}`, amount_cents: Number(p.amount),
        notice_id: n.id, created_by: opts.userId,
      }).execute();
    }
  }
  await trx.updateTable('calls').set({ status: 'issued', issued_at: new Date(), issued_by: opts.userId }).where('id', '=', call.id).execute();
  // advance payments already on an account now settle this call
  for (const n of notices) await reallocateAccount(trx, opts.tenantId, n.unit_id);

  // email each account's resident, in their language
  const pay: PayTo = { bankName: property.bank_name, accountName: property.bank_account_name, accountNumber: property.bank_account_number, juiceNumber: property.juice_number };
  const residents = await trx.selectFrom('unit_residents').select(['id', 'unit_id', 'full_name', 'email', 'language'])
    .where('property_id', '=', opts.propertyId).where('status', '=', 'active').execute();
  let emailed = 0;
  for (const n of notices) {
    const r = residents.find((x) => x.unit_id === n.unit_id);
    if (!r?.email || opts.notify === false) continue;
    const mail = callEmail(r.language, {
      name: r.full_name, propertyName: property.name, title: call.title, unitRef: n.ref, amount: n.amount_cents,
      balance: await balanceOf(trx, n.unit_id), due: call.due_date, reference: n.payment_reference, pay, url: `${config.APP_ORIGIN}/r/account`,
    });
    await queueEmail(trx, { tenantId: opts.tenantId, to: r.email, kind: 'call_notice', entityType: 'call_notice', entityId: n.id, ...mail });
    await trx.updateTable('call_notices').set({ emailed_at: new Date() }).where('id', '=', n.id).execute();
    emailed++;
  }
  return { notices: notices.length, emailed, total: call.total_cents };
}

/** Cancel an issued call: every ledger entry is reversed, nothing is deleted (ACC-09). */
export async function cancelCall(trx: Tx, opts: { tenantId: string; propertyId: string; callId: string; userId: string; reason: string }) {
  const call = await trx.selectFrom('calls').selectAll().where('id', '=', opts.callId).where('property_id', '=', opts.propertyId).forUpdate().executeTakeFirst();
  if (!call) throw new HttpError(404, 'not_found');
  if (call.status !== 'issued') throw new HttpError(409, 'call_not_issued');
  const entries = await trx.selectFrom('ledger_entries as e').innerJoin('call_notices as n', 'n.id', 'e.notice_id')
    .select(['e.id', 'e.unit_id', 'e.amount_cents', 'e.component', 'e.description', 'e.notice_id'])
    .where('n.call_id', '=', call.id).where('e.kind', '=', 'call').execute();
  const date = today();
  for (const e of entries) {
    await trx.insertInto('ledger_entries').values({
      tenant_id: opts.tenantId, property_id: opts.propertyId, unit_id: e.unit_id, entry_date: date, kind: 'reversal', component: e.component,
      description: `Annulation / reversal: ${e.description}`, amount_cents: -e.amount_cents, notice_id: e.notice_id,
      reverses_entry_id: e.id, created_by: opts.userId,
    }).execute();
  }
  await trx.updateTable('calls').set({ status: 'cancelled', cancelled_at: new Date(), cancel_reason: opts.reason }).where('id', '=', call.id).execute();
  // payments that had settled this call are freed and settle other amounts (or stay as credit)
  for (const unitId of new Set(entries.map((e) => e.unit_id))) await reallocateAccount(trx, opts.tenantId, unitId);
  return { reversed: entries.length };
}

/** Account statement with running balance (ACC-04). */
export async function statement(trx: Tx, unitId: string) {
  const entries = await trx.selectFrom('ledger_entries as e').leftJoin('call_notices as n', 'n.id', 'e.notice_id')
    .select(['e.id', 'e.entry_date', 'e.kind', 'e.component', 'e.description', 'e.amount_cents', 'e.notice_id', 'n.payment_reference'])
    .where('e.unit_id', '=', unitId).orderBy('e.entry_date').orderBy('e.id').execute();
  let running = 0;
  return entries.map((e) => {
    running += e.amount_cents;
    return { ...e, balance_cents: running };
  });
}

/** Build the notice PDF for one account of one call. */
export async function noticePdf(trx: Tx, noticeId: string, lang: 'en' | 'fr') {
  const n = await trx.selectFrom('call_notices as n').innerJoin('calls as c', 'c.id', 'n.call_id').innerJoin('units as u', 'u.id', 'n.unit_id')
    .innerJoin('properties as p', 'p.id', 'c.property_id').innerJoin('tenants as t', 't.id', 'c.tenant_id')
    .select(['n.id', 'n.unit_id', 'n.amount_cents', 'n.payment_reference', 'n.resident_name', 'c.number', 'c.title', 'c.period_start', 'c.period_end',
      'c.due_date', 'c.status', 'c.issued_at', 'c.created_at', 'u.ref', 'p.name as property_name', 'p.address as property_address',
      'p.bank_name', 'p.bank_account_name', 'p.bank_account_number', 'p.juice_number', 't.name as manager_name', 't.email as manager_email', 't.phone as manager_phone'])
    .where('n.id', '=', noticeId).executeTakeFirst();
  if (!n) throw new HttpError(404, 'not_found');
  const lines = await trx.selectFrom('call_lines as l').innerJoin('apportionment_keys as k', 'k.id', 'l.key_id').innerJoin('units as u', 'u.id', 'l.unit_id')
    .select(['l.component', 'l.amount_cents', 'k.code', 'k.name', 'u.ref']).where('l.notice_id', '=', noticeId).orderBy('l.component').orderBy('u.ref').orderBy('k.code').execute();
  // balance before = everything on the account except this notice's own entries, up to the moment it was issued
  const before = await trx.selectFrom('ledger_entries').select(sql<number>`coalesce(sum(amount_cents), 0)::bigint`.as('b'))
    .where('unit_id', '=', n.unit_id).where((eb) => eb.or([eb('notice_id', 'is', null), eb('notice_id', '<>', noticeId)]))
    .where('created_at', '<', n.issued_at ?? new Date()).executeTakeFirstOrThrow();
  const L = noticeLabels(lang);
  return renderNoticePdf({
    lang, managerName: n.manager_name, managerContact: [n.manager_email, n.manager_phone].filter(Boolean).join(' · ') || null,
    propertyName: n.property_name, propertyAddress: n.property_address, callNumber: n.number, callTitle: n.title,
    periodStart: n.period_start, periodEnd: n.period_end, issuedOn: (n.issued_at ?? n.created_at).toISOString().slice(0, 10), dueDate: n.due_date,
    unitRef: n.ref, residentName: n.resident_name,
    lines: lines.map((l) => ({ label: l.component === 'reserve' ? L.reserve : `${L.operating} — ${l.name}`, keyCode: l.code, unitRef: l.ref, amount: l.amount_cents })),
    amount: n.amount_cents, balanceBefore: Number(before.b), reference: n.payment_reference,
    pay: { bankName: n.bank_name, accountName: n.bank_account_name, accountNumber: n.bank_account_number, juiceNumber: n.juice_number },
    status: n.status,
  });
}
