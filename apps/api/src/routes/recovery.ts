import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../audit.js';
import { config } from '../config.js';
import type { Tx } from '../db/pool.js';
import type { MembershipRole } from '../db/types.js';
import { queueEmail } from '../email.js';
import { ageing, openItems, reallocateAccount } from '../finance/payments.js';
import {
  activePlan, addDays, addMonths, cancelInterestRun, computeInterest, demandRemaining, etatDateFigures, evaluateArrearsAlert, latestReference,
  planProgress, postInterest, recoverySettings, recoveryState, todayIso, type EtatDateFigures,
} from '../finance/recovery.js';
import { clientIp, HttpError, parse, requireReady, requireTenant, tenantTx } from '../http.js';
import { formalDemandEmail, paymentPlanEmail } from '../messages.js';
import { renderDemandPdf, renderEtatDatePdf } from '../pdf/recovery.js';
import { sendPdf } from './finance.js';
import { loadProperty } from './properties.js';

const FINANCE: MembershipRole[] = ['manager_admin', 'property_officer', 'accountant'];
const id = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const cents = z.coerce.number().int().min(1).max(100_000_000_000);
const text = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => v || null);
const pu = z.object({ id, uid: id });

async function loadAccount(trx: Tx, propertyId: string, unitId: string) {
  const u = await trx.selectFrom('units').select(['id', 'ref', 'unit_type', 'attached_to_unit_id']).where('id', '=', unitId).where('property_id', '=', propertyId).executeTakeFirst();
  if (!u) throw new HttpError(404, 'not_found');
  if (u.attached_to_unit_id) throw new HttpError(400, 'invalid_account');
  return u;
}
const activeResident = (trx: Tx, unitId: string) =>
  trx.selectFrom('unit_residents').select(['id', 'full_name', 'email', 'language', 'postal_address', 'relation']).where('unit_id', '=', unitId).where('status', '=', 'active').executeTakeFirst();
const managerName = async (trx: Tx, tenantId: string) => (await trx.selectFrom('tenants').select('name').where('id', '=', tenantId).executeTakeFirstOrThrow()).name;
const payTo = (p: { bank_name: string | null; bank_account_name: string | null; bank_account_number: string | null; juice_number: string | null }) =>
  ({ bankName: p.bank_name, accountName: p.bank_account_name, accountNumber: p.bank_account_number, juiceNumber: p.juice_number });

/** Overdue items a new formal demand covers. */
async function overdueItems(trx: Tx, unitId: string, asOf: string) {
  return (await openItems(trx, unitId)).filter((i) => i.outstanding > 0 && i.due <= asOf && i.kind !== 'fee');
}

async function demandPdf(trx: Tx, demandId: string) {
  const d = await trx.selectFrom('formal_demands as d').innerJoin('units as u', 'u.id', 'd.unit_id').innerJoin('properties as p', 'p.id', 'd.property_id')
    .innerJoin('tenants as t', 't.id', 'd.tenant_id')
    .select(['d.id', 'd.unit_id', 'd.number', 'd.issued_on', 'd.deadline_on', 'd.addressee', 'd.address', 'd.language', 'd.fee_cents', 'd.registered_post_ref', 'u.ref',
      'p.name as property_name', 'p.code', 'p.interest_rate_bp', 'p.interest_from', 'p.bank_name', 'p.bank_account_name', 'p.bank_account_number', 'p.juice_number', 't.name as manager_name'])
    .where('d.id', '=', demandId).executeTakeFirstOrThrow();
  const items = await trx.selectFrom('formal_demand_items').select(['description', 'due_on', 'outstanding_cents']).where('demand_id', '=', d.id).orderBy('due_on').execute();
  return {
    pdf: await renderDemandPdf({
      lang: d.language, managerName: d.manager_name, propertyName: d.property_name, propertyCode: d.code, number: d.number, issuedOn: d.issued_on, deadlineOn: d.deadline_on,
      addressee: d.addressee, address: d.address, unitRef: d.ref, items: items.map((i) => ({ description: i.description, dueOn: i.due_on, amount: i.outstanding_cents })),
      fee: d.fee_cents, interestRateBp: d.interest_rate_bp, interestFromDemand: d.interest_from === 'formal_demand', reference: await latestReference(trx, d.unit_id, d.ref),
      pay: payTo(d), registeredPostRef: d.registered_post_ref,
    }),
    name: `mise-en-demeure-${d.code}-${d.number}.pdf`,
  };
}

async function etatDatePdf(trx: Tx, etatId: string) {
  const e = await trx.selectFrom('etats_dates as e').innerJoin('units as u', 'u.id', 'e.unit_id').innerJoin('properties as p', 'p.id', 'e.property_id')
    .innerJoin('tenants as t', 't.id', 'e.tenant_id')
    .select(['e.number', 'e.requested_by', 'e.seller_name', 'e.buyer_name', 'e.sale_date', 'e.data', 'e.language', 'e.created_at', 'u.ref', 'u.unit_type',
      'p.name as property_name', 'p.code', 'p.address', 't.name as manager_name'])
    .where('e.id', '=', etatId).executeTakeFirstOrThrow();
  return {
    pdf: await renderEtatDatePdf({
      lang: e.language, managerName: e.manager_name, propertyName: e.property_name, propertyCode: e.code, address: e.address, number: e.number, unitRef: e.ref, unitType: e.unit_type,
      requestedBy: e.requested_by, sellerName: e.seller_name, buyerName: e.buyer_name, saleDate: e.sale_date, issuedOn: e.created_at.toISOString().slice(0, 10), f: e.data as EtatDateFigures,
    }),
    name: `etat-date-${e.code}-${e.number}.pdf`,
  };
}

export async function recoveryRoutes(app: FastifyInstance) {
  const base = '/api/t/properties/:id';

  // ---------------------------------------------------------------- settings (from the règlement / AGM)
  app.get(`${base}/recovery-settings`, async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const s = await recoverySettings(trx, pid);
      return {
        interestRateBp: s.interest_rate_bp, interestFrom: s.interest_from, interestGraceDays: s.interest_grace_days, demandDeadlineDays: s.demand_deadline_days,
        demandFeeCents: s.demand_fee_cents, demandAfterDays: s.demand_after_days, arrearsWarningPct: s.arrears_warning_pct,
      };
    });
  });

  app.put(`${base}/recovery-settings`, async (req) => {
    const a = requireTenant(req, ['manager_admin']);
    const { id: pid } = parse(z.object({ id }), req.params);
    const b = parse(z.object({
      interestRateBp: z.coerce.number().int().min(0).max(5000), interestFrom: z.enum(['formal_demand', 'due_date']), interestGraceDays: z.coerce.number().int().min(0).max(365),
      demandDeadlineDays: z.coerce.number().int().min(1).max(90), demandFeeCents: z.coerce.number().int().min(0).max(10_000_000),
      demandAfterDays: z.coerce.number().int().min(1).max(365), arrearsWarningPct: z.coerce.number().int().min(1).max(25),
    }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await trx.updateTable('properties').set({
        interest_rate_bp: b.interestRateBp, interest_from: b.interestFrom, interest_grace_days: b.interestGraceDays, demand_deadline_days: b.demandDeadlineDays,
        demand_fee_cents: b.demandFeeCents, demand_after_days: b.demandAfterDays, arrears_warning_pct: b.arrearsWarningPct,
      }).where('id', '=', pid).execute();
      await audit(trx, { action: 'recovery.settings_updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'property', entityId: pid, ip: clientIp(req), details: b });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- 25 % alert
  app.get(`${base}/arrears-alert`, async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      return evaluateArrearsAlert(trx, a.tenantId, pid);
    });
  });

  // ---------------------------------------------------------------- one account: everything about its recovery
  app.get(`${base}/units/:uid/recovery`, async (req) => {
    const a = requireTenant(req);
    const { id: pid, uid } = parse(pu, req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const unit = await loadAccount(trx, pid, uid);
      const s = await recoverySettings(trx, pid);
      const age = await ageing(trx, uid);
      const state = await recoveryState(trx, uid, s, age);
      const reminders = await trx.selectFrom('reminders').select(['id', 'level', 'overdue_cents', 'sent_to', 'created_at']).where('unit_id', '=', uid).orderBy('created_at', 'desc').limit(20).execute();
      const demands = await trx.selectFrom('formal_demands').selectAll().where('unit_id', '=', uid).orderBy('issued_on', 'desc').execute();
      const demandsOut = [];
      for (const d of demands) demandsOut.push({ ...d, remaining_cents: ['open', 'lawyer'].includes(d.status) ? await demandRemaining(trx, d.id, uid) : 0 });
      const plans = await trx.selectFrom('payment_plans').selectAll().where('unit_id', '=', uid).orderBy('created_at', 'desc').execute();
      const plansOut = [];
      for (const p of plans) plansOut.push({ ...p, ...(await planProgress(trx, p)) });
      const interest = await trx.selectFrom('ledger_entries').select(sql<number>`coalesce(sum(amount_cents), 0)::bigint`.as('s'))
        .where('unit_id', '=', uid).where('interest_run_id', 'is not', null).executeTakeFirstOrThrow();
      const r = await activeResident(trx, uid);
      return { unit: { id: unit.id, ref: unit.ref }, resident: r ?? null, ageing: age, state, reminders, demands: demandsOut, plans: plansOut, interestCents: Number(interest.s) };
    });
  });

  // ---------------------------------------------------------------- formal demand (mise en demeure, ARR-02)
  app.get(`${base}/units/:uid/formal-demand/preview`, async (req) => {
    const a = requireTenant(req);
    const { id: pid, uid } = parse(pu, req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await loadAccount(trx, pid, uid);
      const s = await recoverySettings(trx, pid);
      const today = todayIso();
      const items = await overdueItems(trx, uid, today);
      const r = await activeResident(trx, uid);
      return {
        items: items.map((i) => ({ description: i.description, dueOn: i.due, amountCents: i.outstanding })),
        totalCents: items.reduce((t, i) => t + i.outstanding, 0), feeCents: s.demand_fee_cents, deadlineOn: addDays(today, s.demand_deadline_days),
        interestRateBp: s.interest_rate_bp, addressee: r?.full_name ?? null, address: r?.postal_address ?? null, email: r?.email ?? null, language: r?.language ?? 'fr',
      };
    });
  });

  app.post(`${base}/units/:uid/formal-demands`, async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: pid, uid } = parse(pu, req.params);
    const b = parse(z.object({
      addressee: z.string().trim().min(2).max(160), address: text(400), language: z.enum(['en', 'fr']), chargeFee: z.boolean().default(true),
      notify: z.boolean().default(true), note: text(500),
    }), req.body);
    return tenantTx(a, async (trx) => {
      const property = await loadProperty(trx, a.membership, pid);
      const unit = await loadAccount(trx, pid, uid);
      const s = await recoverySettings(trx, pid);
      const today = todayIso();
      const items = await overdueItems(trx, uid, today);
      const total = items.reduce((t, i) => t + i.outstanding, 0);
      if (total <= 0) throw new HttpError(409, 'nothing_overdue');
      const open = await trx.selectFrom('formal_demands').select('id').where('unit_id', '=', uid).where('status', '=', 'open').executeTakeFirst();
      if (open && (await demandRemaining(trx, open.id, uid)) > 0) throw new HttpError(409, 'demand_already_open');
      await sql`select pg_advisory_xact_lock(hashtext(${`demand:${pid}`}))`.execute(trx);
      const last = await trx.selectFrom('formal_demands').select(sql<number>`coalesce(max(number), 0)::int`.as('n')).where('property_id', '=', pid).executeTakeFirstOrThrow();
      const number = last.n + 1;
      const fee = b.chargeFee ? s.demand_fee_cents : 0;
      const r = await activeResident(trx, uid);
      const d = await trx.insertInto('formal_demands').values({
        tenant_id: a.tenantId, property_id: pid, unit_id: uid, number, issued_on: today, deadline_on: addDays(today, s.demand_deadline_days), amount_cents: total,
        fee_cents: fee, addressee: b.addressee, address: b.address, language: b.language, emailed_to: b.notify ? r?.email ?? null : null, note: b.note, created_by: a.user.id,
      }).returning(['id', 'deadline_on']).executeTakeFirstOrThrow();
      for (const i of items) {
        await trx.insertInto('formal_demand_items').values({ tenant_id: a.tenantId, demand_id: d.id, target_entry_id: i.id, description: i.description, due_on: i.due, outstanding_cents: i.outstanding }).execute();
      }
      if (fee > 0) {
        const e = await trx.insertInto('ledger_entries').values({
          tenant_id: a.tenantId, property_id: pid, unit_id: uid, entry_date: today, kind: 'fee',
          description: `Frais de mise en demeure n° ${number} / Formal demand costs`, amount_cents: fee, created_by: a.user.id,
        }).returning('id').executeTakeFirstOrThrow();
        await trx.updateTable('formal_demands').set({ fee_entry_id: e.id }).where('id', '=', d.id).execute();
        await reallocateAccount(trx, a.tenantId, uid);
      }
      if (b.notify && r?.email) {
        const mail = formalDemandEmail(b.language, {
          name: b.addressee, propertyName: property.name, unitRef: unit.ref, number, amount: total, fee, deadline: d.deadline_on, interest: s.interest_rate_bp > 0,
          reference: await latestReference(trx, uid, unit.ref), pay: payTo(property), url: `${config.APP_ORIGIN}/r/account`,
        });
        await queueEmail(trx, { tenantId: a.tenantId, to: r.email, kind: 'formal_demand', entityType: 'formal_demand', entityId: d.id, ...mail });
      }
      await audit(trx, { action: 'recovery.formal_demand', tenantId: a.tenantId, userId: a.user.id, entityType: 'formal_demand', entityId: d.id, ip: clientIp(req), details: { unit: unit.ref, number, total, fee } });
      return { id: d.id, number, emailed: !!(b.notify && r?.email) };
    });
  });

  app.patch(`${base}/formal-demands/:did`, async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: pid, did } = parse(z.object({ id, did: id }), req.params);
    const b = parse(z.object({
      registeredPostRef: text(80), postedOn: isoDate.optional().nullable(), status: z.enum(['open', 'lawyer', 'settled', 'withdrawn']).optional(),
      lawyer: text(160), note: text(500),
    }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const d = await trx.selectFrom('formal_demands').selectAll().where('id', '=', did).where('property_id', '=', pid).forUpdate().executeTakeFirst();
      if (!d) throw new HttpError(404, 'not_found');
      const set: Record<string, unknown> = {};
      if (b.registeredPostRef !== undefined) set.registered_post_ref = b.registeredPostRef;
      if (b.postedOn !== undefined) set.posted_on = b.postedOn;
      if (b.lawyer !== undefined) set.lawyer = b.lawyer;
      if (b.note !== undefined) set.note = b.note;
      if (b.status && b.status !== d.status) {
        set.status = b.status;
        set.closed_at = ['settled', 'withdrawn'].includes(b.status) ? new Date() : null;
        // withdrawing a demand cancels its costs
        if (b.status === 'withdrawn' && d.fee_entry_id) {
          const reversed = await trx.selectFrom('ledger_entries').select('id').where('reverses_entry_id', '=', d.fee_entry_id).executeTakeFirst();
          if (!reversed) {
            await trx.insertInto('ledger_entries').values({
              tenant_id: a.tenantId, property_id: pid, unit_id: d.unit_id, entry_date: todayIso(), kind: 'reversal',
              description: `Annulation frais de mise en demeure n° ${d.number} / Formal demand costs cancelled`, amount_cents: -d.fee_cents, reverses_entry_id: d.fee_entry_id, created_by: a.user.id,
            }).execute();
            await reallocateAccount(trx, a.tenantId, d.unit_id);
          }
        }
      }
      if (Object.keys(set).length) await trx.updateTable('formal_demands').set(set).where('id', '=', d.id).execute();
      await audit(trx, { action: 'recovery.formal_demand_updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'formal_demand', entityId: d.id, ip: clientIp(req), details: b });
      return { ok: true };
    });
  });

  app.get(`${base}/formal-demands/:did/pdf`, async (req, reply) => {
    const a = requireTenant(req);
    const { id: pid, did } = parse(z.object({ id, did: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const d = await trx.selectFrom('formal_demands').select('id').where('id', '=', did).where('property_id', '=', pid).executeTakeFirst();
      if (!d) throw new HttpError(404, 'not_found');
      const r = await demandPdf(trx, d.id);
      return sendPdf(reply, r.pdf, r.name);
    });
  });

  // ---------------------------------------------------------------- late interest (ARR-03)
  app.get(`${base}/interest/preview`, async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    const { asOf } = parse(z.object({ asOf: isoDate.optional() }), req.query);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const date = asOf ?? todayIso();
      if (date > todayIso()) throw new HttpError(400, 'date_in_future');
      return computeInterest(trx, pid, date);
    });
  });

  app.post(`${base}/interest`, async (req) => {
    const a = requireTenant(req, ['manager_admin', 'accountant']);
    const { id: pid } = parse(z.object({ id }), req.params);
    const { asOf } = parse(z.object({ asOf: isoDate }), req.body);
    if (asOf > todayIso()) throw new HttpError(400, 'date_in_future');
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const r = await postInterest(trx, { tenantId: a.tenantId, propertyId: pid, asOf, userId: a.user.id });
      await audit(trx, { action: 'recovery.interest_posted', tenantId: a.tenantId, userId: a.user.id, entityType: 'interest_run', entityId: r.runId, ip: clientIp(req), details: { asOf, total: r.totalCents } });
      return r;
    });
  });

  app.get(`${base}/interest-runs`, async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      return trx.selectFrom('interest_runs as r').leftJoin('users as u', 'u.id', 'r.posted_by')
        .select(['r.id', 'r.as_of', 'r.rate_bp', 'r.total_cents', 'r.accounts', 'r.status', 'r.posted_at', 'r.cancel_reason', 'u.full_name as posted_by_name'])
        .where('r.property_id', '=', pid).orderBy('r.posted_at', 'desc').limit(50).execute();
    });
  });

  app.post(`${base}/interest-runs/:rid/cancel`, async (req) => {
    const a = requireTenant(req, ['manager_admin', 'accountant']);
    const { id: pid, rid } = parse(z.object({ id, rid: id }), req.params);
    const { reason } = parse(z.object({ reason: z.string().trim().min(5).max(400) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const r = await cancelInterestRun(trx, { tenantId: a.tenantId, propertyId: pid, runId: rid, userId: a.user.id, reason });
      await audit(trx, { action: 'recovery.interest_cancelled', tenantId: a.tenantId, userId: a.user.id, entityType: 'interest_run', entityId: rid, ip: clientIp(req), details: { reason } });
      return r;
    });
  });

  // ---------------------------------------------------------------- payment plans (ARR-04)
  app.post(`${base}/units/:uid/payment-plans`, async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: pid, uid } = parse(pu, req.params);
    const b = parse(z.object({
      totalCents: cents, instalments: z.coerce.number().int().min(2).max(36), firstDueOn: isoDate, freezeInterest: z.boolean().default(true),
      notify: z.boolean().default(true), note: text(500),
    }), req.body);
    return tenantTx(a, async (trx) => {
      const property = await loadProperty(trx, a.membership, pid);
      const unit = await loadAccount(trx, pid, uid);
      const today = todayIso();
      if (b.firstDueOn < today) throw new HttpError(400, 'date_in_past');
      if (await activePlan(trx, uid)) throw new HttpError(409, 'plan_already_active');
      const plan = await trx.insertInto('payment_plans').values({
        tenant_id: a.tenantId, property_id: pid, unit_id: uid, starts_on: today, total_cents: b.totalCents, freeze_interest: b.freezeInterest, note: b.note, created_by: a.user.id,
      }).returning('id').executeTakeFirstOrThrow();
      const each = Math.floor(b.totalCents / b.instalments);
      const schedule = Array.from({ length: b.instalments }, (_, n) => ({
        due: addMonths(b.firstDueOn, n), amount: n === b.instalments - 1 ? b.totalCents - each * (b.instalments - 1) : each,
      }));
      for (const [n, s] of schedule.entries()) {
        await trx.insertInto('payment_plan_instalments').values({ tenant_id: a.tenantId, plan_id: plan.id, no: n + 1, due_on: s.due, amount_cents: s.amount }).execute();
      }
      const r = await activeResident(trx, uid);
      if (b.notify && r?.email) {
        const mail = paymentPlanEmail(r.language, {
          name: r.full_name, propertyName: property.name, unitRef: unit.ref, total: b.totalCents, instalments: schedule,
          reference: await latestReference(trx, uid, unit.ref), pay: payTo(property), url: `${config.APP_ORIGIN}/r/account`,
        });
        await queueEmail(trx, { tenantId: a.tenantId, to: r.email, kind: 'payment_plan', entityType: 'payment_plan', entityId: plan.id, ...mail });
      }
      await audit(trx, { action: 'recovery.plan_created', tenantId: a.tenantId, userId: a.user.id, entityType: 'payment_plan', entityId: plan.id, ip: clientIp(req), details: { unit: unit.ref, ...b } });
      return { id: plan.id, instalments: schedule, emailed: !!(b.notify && r?.email) };
    });
  });

  app.patch(`${base}/payment-plans/:plid`, async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: pid, plid } = parse(z.object({ id, plid: id }), req.params);
    const b = parse(z.object({ status: z.enum(['broken', 'cancelled']), reason: z.string().trim().min(3).max(400) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const p = await trx.selectFrom('payment_plans').select(['id', 'status']).where('id', '=', plid).where('property_id', '=', pid).forUpdate().executeTakeFirst();
      if (!p) throw new HttpError(404, 'not_found');
      if (p.status !== 'active') throw new HttpError(409, 'plan_not_active');
      await trx.updateTable('payment_plans').set({ status: b.status, closed_at: new Date(), close_reason: b.reason }).where('id', '=', p.id).execute();
      await audit(trx, { action: 'recovery.plan_closed', tenantId: a.tenantId, userId: a.user.id, entityType: 'payment_plan', entityId: p.id, ip: clientIp(req), details: b });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- état daté (ARR-07) and opposition deadline (ARR-08)
  app.get(`${base}/units/:uid/etat-date/preview`, async (req) => {
    const a = requireTenant(req);
    const { id: pid, uid } = parse(pu, req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await loadAccount(trx, pid, uid);
      const r = await activeResident(trx, uid);
      return { figures: await etatDateFigures(trx, pid, uid), seller: r?.relation === 'owner' ? r.full_name : null, language: r?.language ?? 'fr' };
    });
  });

  app.post(`${base}/units/:uid/etats-dates`, async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: pid, uid } = parse(pu, req.params);
    const b = parse(z.object({
      requestedBy: z.string().trim().min(2).max(200), sellerName: z.string().trim().min(2).max(160), buyerName: text(160), saleDate: isoDate.optional().nullable(),
      language: z.enum(['en', 'fr']), note: text(500),
    }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const unit = await loadAccount(trx, pid, uid);
      await sql`select pg_advisory_xact_lock(hashtext(${`etat:${pid}`}))`.execute(trx);
      const last = await trx.selectFrom('etats_dates').select(sql<number>`coalesce(max(number), 0)::int`.as('n')).where('property_id', '=', pid).executeTakeFirstOrThrow();
      const figures = await etatDateFigures(trx, pid, uid);
      const e = await trx.insertInto('etats_dates').values({
        tenant_id: a.tenantId, property_id: pid, unit_id: uid, number: last.n + 1, as_of: figures.asOf, requested_by: b.requestedBy, seller_name: b.sellerName,
        buyer_name: b.buyerName, sale_date: b.saleDate ?? null, data: JSON.stringify(figures), language: b.language, note: b.note, created_by: a.user.id,
      }).returning(['id', 'number']).executeTakeFirstOrThrow();
      await audit(trx, { action: 'recovery.etat_date_issued', tenantId: a.tenantId, userId: a.user.id, entityType: 'etat_date', entityId: e.id, ip: clientIp(req), details: { unit: unit.ref, number: e.number, owed: figures.owedBySeller.totalCents } });
      return e;
    });
  });

  app.get(`${base}/etats-dates`, async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const rows = await trx.selectFrom('etats_dates as e').innerJoin('units as u', 'u.id', 'e.unit_id')
        .select(['e.id', 'e.number', 'e.unit_id', 'u.ref', 'e.as_of', 'e.requested_by', 'e.seller_name', 'e.buyer_name', 'e.sale_date', 'e.sale_notified_on',
          'e.opposition_deadline', 'e.opposition_on', 'e.opposition_cents', 'e.status', 'e.note', 'e.data'])
        .where('e.property_id', '=', pid).orderBy('e.created_at', 'desc').limit(100).execute();
      return rows.map(({ data, ...r }) => ({ ...r, owed_cents: (data as EtatDateFigures).owedBySeller.totalCents }));
    });
  });

  app.get(`${base}/etats-dates/:eid/pdf`, async (req, reply) => {
    const a = requireTenant(req);
    const { id: pid, eid } = parse(z.object({ id, eid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const e = await trx.selectFrom('etats_dates').select('id').where('id', '=', eid).where('property_id', '=', pid).executeTakeFirst();
      if (!e) throw new HttpError(404, 'not_found');
      const r = await etatDatePdf(trx, e.id);
      return sendPdf(reply, r.pdf, r.name);
    });
  });

  app.patch(`${base}/etats-dates/:eid`, async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: pid, eid } = parse(z.object({ id, eid: id }), req.params);
    const b = parse(z.object({
      saleNotifiedOn: isoDate.optional().nullable(), oppositionOn: isoDate.optional().nullable(), oppositionCents: z.coerce.number().int().min(0).optional().nullable(),
      status: z.enum(['issued', 'opposed', 'closed']).optional(), note: text(500),
    }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const e = await trx.selectFrom('etats_dates').select(['id']).where('id', '=', eid).where('property_id', '=', pid).forUpdate().executeTakeFirst();
      if (!e) throw new HttpError(404, 'not_found');
      const set: Record<string, unknown> = {};
      if (b.saleNotifiedOn !== undefined) {
        set.sale_notified_on = b.saleNotifiedOn;
        set.opposition_deadline = b.saleNotifiedOn ? addDays(b.saleNotifiedOn, 15) : null;
      }
      if (b.oppositionOn !== undefined) {
        set.opposition_on = b.oppositionOn;
        if (b.oppositionOn) set.status = 'opposed';
      }
      if (b.oppositionCents !== undefined) set.opposition_cents = b.oppositionCents;
      if (b.status) set.status = b.status;
      if (b.note !== undefined) set.note = b.note;
      if (Object.keys(set).length) await trx.updateTable('etats_dates').set(set).where('id', '=', e.id).execute();
      await audit(trx, { action: 'recovery.etat_date_updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'etat_date', entityId: e.id, ip: clientIp(req), details: b });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- resident: payment plan and formal demands
  app.get('/api/r/recovery', async (req) => {
    const a = requireReady(req);
    if (!a.tenantId) throw new HttpError(403, 'no_tenant_selected');
    return tenantTx({ user: a.user, tenantId: a.tenantId }, async (trx) => {
      const mine = await trx.selectFrom('unit_residents').select(['unit_id', 'created_at']).where('user_id', '=', a.user.id).where('status', '=', 'active').execute();
      const plans = [];
      const demands = [];
      for (const m of mine) {
        const plan = await activePlan(trx, m.unit_id);
        if (plan) plans.push({ id: plan.id, unitId: m.unit_id, totalCents: plan.total_cents, paidCents: plan.paidCents, late: plan.late, instalments: plan.instalments });
        // only the demands addressed to this resident (not a previous owner's)
        const ds = await trx.selectFrom('formal_demands').select(['id', 'unit_id', 'number', 'issued_on', 'deadline_on', 'amount_cents', 'fee_cents', 'status'])
          .where('unit_id', '=', m.unit_id).where('created_at', '>=', m.created_at).where('status', '!=', 'withdrawn').orderBy('issued_on', 'desc').execute();
        demands.push(...ds);
      }
      return { plans, demands };
    });
  });

  app.get('/api/r/formal-demands/:did/pdf', async (req, reply) => {
    const a = requireReady(req);
    if (!a.tenantId) throw new HttpError(403, 'no_tenant_selected');
    const { did } = parse(z.object({ did: id }), req.params);
    return tenantTx({ user: a.user, tenantId: a.tenantId }, async (trx) => {
      const d = await trx.selectFrom('formal_demands as d').innerJoin('unit_residents as r', (j) => j.onRef('r.unit_id', '=', 'd.unit_id').on('r.status', '=', 'active'))
        .select('d.id').where('d.id', '=', did).where('r.user_id', '=', a.user.id).where(sql<boolean>`d.created_at >= r.created_at`).where('d.status', '!=', 'withdrawn').executeTakeFirst();
      if (!d) throw new HttpError(404, 'not_found');
      const r = await demandPdf(trx, d.id);
      return sendPdf(reply, r.pdf, r.name);
    });
  });
}
