import { schedulePeriods } from '@ansam/domain';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { MembershipRole } from '../db/types.js';
import {
  budgetTotals, cancelCall, createDraftCall, issueCall, loadBudget, noticePdf, statement, today,
} from '../finance/service.js';
import { reallocateAccount } from '../finance/payments.js';
import { clientIp, HttpError, parse, requireTenant, tenantTx } from '../http.js';
import { loadProperty } from './properties.js';

const FINANCE: MembershipRole[] = ['manager_admin', 'property_officer', 'accountant'];
const id = z.string().uuid();
const pid = z.object({ id });
const cents = z.coerce.number().int().min(0).max(100_000_000_000);

export function sendPdf(reply: FastifyReply, pdf: Buffer, fileName: string) {
  reply.header('content-type', 'application/pdf');
  reply.header('content-disposition', `inline; filename="${fileName.replace(/[^\w.-]/g, '_')}"`);
  reply.header('cache-control', 'private, no-store');
  return reply.send(pdf);
}

export async function financeRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- budgets (BUD-01, BUD-02, BUD-04)
  app.get('/api/t/properties/:id/budgets', async (req) => {
    const a = requireTenant(req);
    const { id: propertyId } = parse(pid, req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      const budgets = await trx.selectFrom('budgets').selectAll().where('property_id', '=', propertyId).orderBy('year_start', 'desc').execute();
      const out = [];
      for (const b of budgets) {
        const t = await budgetTotals(trx, b.id);
        out.push({ id: b.id, label: b.label, yearStart: b.year_start, schedule: b.schedule, status: b.status, operatingCents: t.operating, reserveCents: b.reserve_cents, approvedAt: b.approved_at });
      }
      return out;
    });
  });

  app.post('/api/t/properties/:id/budgets', async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: propertyId } = parse(pid, req.params);
    const body = parse(z.object({
      label: z.string().trim().min(2).max(60),
      yearStart: z.string().regex(/^\d{4}-\d{2}-01$/, 'year_start_first_of_month'),
      schedule: z.enum(['monthly', 'quarterly', 'half_yearly', 'yearly']).default('quarterly'),
      copyFromBudgetId: id.optional(),
    }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      const dup = await trx.selectFrom('budgets').select('id').where('property_id', '=', propertyId).where('year_start', '=', body.yearStart).executeTakeFirst();
      if (dup) throw new HttpError(409, 'budget_exists_for_year');
      const b = await trx.insertInto('budgets').values({
        tenant_id: a.tenantId, property_id: propertyId, label: body.label, year_start: body.yearStart, schedule: body.schedule, created_by: a.user.id,
      }).returning('id').executeTakeFirstOrThrow();
      if (body.copyFromBudgetId) {
        const src = await loadBudget(trx, propertyId, body.copyFromBudgetId);
        const lines = await trx.selectFrom('budget_lines').selectAll().where('budget_id', '=', src.id).execute();
        if (lines.length) {
          await trx.insertInto('budget_lines').values(lines.map((l) => ({ tenant_id: a.tenantId, budget_id: b.id, heading: l.heading, key_id: l.key_id, amount_cents: l.amount_cents, position: l.position }))).execute();
        }
        await trx.updateTable('budgets').set({ reserve_cents: src.reserve_cents }).where('id', '=', b.id).execute();
      }
      await audit(trx, { action: 'budget.created', tenantId: a.tenantId, userId: a.user.id, entityType: 'budget', entityId: b.id, ip: clientIp(req), details: body });
      return b;
    });
  });

  app.get('/api/t/properties/:id/budgets/:bid', async (req) => {
    const a = requireTenant(req);
    const { id: propertyId, bid } = parse(z.object({ id, bid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      const b = await loadBudget(trx, propertyId, bid);
      const t = await budgetTotals(trx, bid);
      const calls = await trx.selectFrom('calls').select(['id', 'period_index', 'status', 'number', 'total_cents']).where('budget_id', '=', bid).where('status', '<>', 'cancelled').execute();
      const periods = schedulePeriods(b.year_start, b.schedule).map((p) => {
        const c = calls.find((x) => x.period_index === p.index);
        return { ...p, call: c ? { id: c.id, status: c.status, number: c.number, totalCents: c.total_cents } : null };
      });
      return {
        budget: { id: b.id, label: b.label, yearStart: b.year_start, schedule: b.schedule, status: b.status, reserveCents: b.reserve_cents, approvedAt: b.approved_at, approvalNote: b.approval_note },
        lines: t.lines.map((l) => ({ id: l.id, heading: l.heading, keyId: l.key_id, amountCents: l.amount_cents })),
        operatingCents: t.operating, minReserveCents: t.minReserve, periods,
      };
    });
  });

  app.put('/api/t/properties/:id/budgets/:bid', async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: propertyId, bid } = parse(z.object({ id, bid: id }), req.params);
    const body = parse(z.object({
      label: z.string().trim().min(2).max(60),
      schedule: z.enum(['monthly', 'quarterly', 'half_yearly', 'yearly']),
      reserveCents: cents,
      lines: z.array(z.object({ heading: z.string().trim().min(1).max(120), keyId: id, amountCents: cents })).max(200),
    }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      const b = await loadBudget(trx, propertyId, bid);
      if (b.status !== 'draft') throw new HttpError(409, 'budget_not_draft');
      const keyIds = [...new Set(body.lines.map((l) => l.keyId))];
      if (keyIds.length) {
        const keys = await trx.selectFrom('apportionment_keys').select('id').where('property_id', '=', propertyId).where('status', '=', 'active').where('id', 'in', keyIds).execute();
        if (keys.length !== keyIds.length) throw new HttpError(400, 'invalid_key');
      }
      await trx.updateTable('budgets').set({ label: body.label, schedule: body.schedule, reserve_cents: body.reserveCents }).where('id', '=', bid).execute();
      await trx.deleteFrom('budget_lines').where('budget_id', '=', bid).execute();
      if (body.lines.length) {
        await trx.insertInto('budget_lines').values(body.lines.map((l, i) => ({
          tenant_id: a.tenantId, budget_id: bid, heading: l.heading, key_id: l.keyId, amount_cents: l.amountCents, position: i,
        }))).execute();
      }
      await audit(trx, { action: 'budget.updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'budget', entityId: bid, ip: clientIp(req),
        details: { schedule: body.schedule, reserveCents: body.reserveCents, lines: body.lines.length, total: body.lines.reduce((s, l) => s + l.amountCents, 0) } });
      return { ok: true };
    });
  });

  // budget voted by the AGM (art. 664-74/75): it becomes the basis of the calls
  app.post('/api/t/properties/:id/budgets/:bid/approve', async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: propertyId, bid } = parse(z.object({ id, bid: id }), req.params);
    const body = parse(z.object({ approvedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), approvalNote: z.string().trim().max(400).optional() }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      const b = await loadBudget(trx, propertyId, bid);
      if (b.status !== 'draft') throw new HttpError(409, 'budget_not_draft');
      const t = await budgetTotals(trx, bid);
      if (t.operating <= 0) throw new HttpError(400, 'budget_empty');
      if (b.reserve_cents < t.minReserve) throw new HttpError(400, 'reserve_below_minimum', { minReserveCents: t.minReserve });
      await trx.updateTable('budgets').set({ status: 'approved', approved_at: body.approvedAt, approval_note: body.approvalNote || null }).where('id', '=', bid).execute();
      await audit(trx, { action: 'budget.approved', tenantId: a.tenantId, userId: a.user.id, entityType: 'budget', entityId: bid, ip: clientIp(req), details: { ...body, operating: t.operating, reserve: b.reserve_cents } });
      return { ok: true };
    });
  });

  app.post('/api/t/properties/:id/budgets/:bid/reopen', async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: propertyId, bid } = parse(z.object({ id, bid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      const b = await loadBudget(trx, propertyId, bid);
      if (b.status !== 'approved') throw new HttpError(409, 'budget_not_approved');
      const live = await trx.selectFrom('calls').select('id').where('budget_id', '=', bid).where('status', '<>', 'cancelled').executeTakeFirst();
      if (live) throw new HttpError(409, 'budget_has_calls');
      await trx.updateTable('budgets').set({ status: 'draft' }).where('id', '=', bid).execute();
      await audit(trx, { action: 'budget.reopened', tenantId: a.tenantId, userId: a.user.id, entityType: 'budget', entityId: bid, ip: clientIp(req) });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- calls for funds (BUD-03, BUD-06)
  app.post('/api/t/properties/:id/budgets/:bid/calls', async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: propertyId, bid } = parse(z.object({ id, bid: id }), req.params);
    const { periodIndex } = parse(z.object({ periodIndex: z.coerce.number().int().min(0).max(11) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      const r = await createDraftCall(trx, { tenantId: a.tenantId, propertyId, budgetId: bid, periodIndex, userId: a.user.id });
      await audit(trx, { action: 'call.prepared', tenantId: a.tenantId, userId: a.user.id, entityType: 'call', entityId: r.id, ip: clientIp(req), details: { periodIndex, total: r.total } });
      return r;
    });
  });

  app.get('/api/t/properties/:id/calls', async (req) => {
    const a = requireTenant(req);
    const { id: propertyId } = parse(pid, req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      return trx.selectFrom('calls as c')
        .select(['c.id', 'c.number', 'c.title', 'c.due_date', 'c.status', 'c.total_cents', 'c.issued_at', 'c.cancelled_at',
          (eb) => eb.selectFrom('call_notices as n').select(sql<number>`count(*)::int`.as('n')).whereRef('n.call_id', '=', 'c.id').as('notices')])
        .where('c.property_id', '=', propertyId).orderBy('c.number', 'desc').execute();
    });
  });

  app.get('/api/t/properties/:id/calls/:cid', async (req) => {
    const a = requireTenant(req);
    const { id: propertyId, cid } = parse(z.object({ id, cid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      const call = await trx.selectFrom('calls').selectAll().where('id', '=', cid).where('property_id', '=', propertyId).executeTakeFirst();
      if (!call) throw new HttpError(404, 'not_found');
      const notices = await trx.selectFrom('call_notices as n').innerJoin('units as u', 'u.id', 'n.unit_id')
        .leftJoin('unit_residents as r', 'r.id', 'n.resident_id')
        .select(['n.id', 'n.unit_id', 'u.ref', 'n.amount_cents', 'n.payment_reference', 'n.resident_name', 'r.email', 'n.emailed_at'])
        .where('n.call_id', '=', cid).orderBy(sql`u.ref collate "C"`).execute();
      const byKey = await trx.selectFrom('call_lines as l').innerJoin('call_notices as n', 'n.id', 'l.notice_id').innerJoin('apportionment_keys as k', 'k.id', 'l.key_id')
        .select(['k.code', 'k.name', 'l.component', sql<number>`sum(l.amount_cents)::bigint`.as('amount')])
        .where('n.call_id', '=', cid).groupBy(['k.code', 'k.name', 'l.component']).orderBy('l.component').orderBy('k.code').execute();
      return {
        call: {
          id: call.id, number: call.number, title: call.title, periodStart: call.period_start, periodEnd: call.period_end, dueDate: call.due_date,
          status: call.status, totalCents: call.total_cents, issuedAt: call.issued_at, cancelledAt: call.cancelled_at, cancelReason: call.cancel_reason,
        },
        byKey: byKey.map((k) => ({ ...k, amount: Number(k.amount) })),
        notices,
      };
    });
  });

  app.delete('/api/t/properties/:id/calls/:cid', async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: propertyId, cid } = parse(z.object({ id, cid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      const call = await trx.selectFrom('calls').select(['id', 'status']).where('id', '=', cid).where('property_id', '=', propertyId).executeTakeFirst();
      if (!call) throw new HttpError(404, 'not_found');
      if (call.status !== 'draft') throw new HttpError(409, 'call_not_draft');
      await trx.deleteFrom('calls').where('id', '=', cid).execute();
      await audit(trx, { action: 'call.draft_deleted', tenantId: a.tenantId, userId: a.user.id, entityType: 'call', entityId: cid, ip: clientIp(req) });
      return { ok: true };
    });
  });

  app.post('/api/t/properties/:id/calls/:cid/issue', async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: propertyId, cid } = parse(z.object({ id, cid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      const r = await issueCall(trx, { tenantId: a.tenantId, propertyId, callId: cid, userId: a.user.id });
      await audit(trx, { action: 'call.issued', tenantId: a.tenantId, userId: a.user.id, entityType: 'call', entityId: cid, ip: clientIp(req), details: r });
      return r;
    });
  });

  app.post('/api/t/properties/:id/calls/:cid/cancel', async (req) => {
    const a = requireTenant(req, ['manager_admin', 'accountant']);
    const { id: propertyId, cid } = parse(z.object({ id, cid: id }), req.params);
    const { reason } = parse(z.object({ reason: z.string().trim().min(5).max(400) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      const r = await cancelCall(trx, { tenantId: a.tenantId, propertyId, callId: cid, userId: a.user.id, reason });
      await audit(trx, { action: 'call.cancelled', tenantId: a.tenantId, userId: a.user.id, entityType: 'call', entityId: cid, ip: clientIp(req), details: { reason, ...r } });
      return r;
    });
  });

  app.get('/api/t/properties/:id/notices/:nid/pdf', async (req, reply) => {
    const a = requireTenant(req);
    const { id: propertyId, nid } = parse(z.object({ id, nid: id }), req.params);
    const { lang } = parse(z.object({ lang: z.enum(['en', 'fr']).optional() }), req.query);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      const n = await trx.selectFrom('call_notices as n').innerJoin('calls as c', 'c.id', 'n.call_id').leftJoin('unit_residents as r', 'r.id', 'n.resident_id')
        .select(['n.id', 'n.payment_reference', 'r.language']).where('n.id', '=', nid).where('c.property_id', '=', propertyId).executeTakeFirst();
      if (!n) throw new HttpError(404, 'not_found');
      return sendPdf(reply, await noticePdf(trx, nid, lang ?? n.language ?? 'en'), `${n.payment_reference}.pdf`);
    });
  });

  // ---------------------------------------------------------------- owner accounts (ACC-04)
  app.get('/api/t/properties/:id/accounts', async (req) => {
    const a = requireTenant(req);
    const { id: propertyId } = parse(pid, req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      return trx.selectFrom('units as u')
        .leftJoin('unit_residents as r', (j) => j.onRef('r.unit_id', '=', 'u.id').on('r.status', '=', 'active'))
        .select(['u.id as unit_id', 'u.ref', 'r.full_name',
          (eb) => eb.selectFrom('ledger_entries as e').select(sql<number>`coalesce(sum(e.amount_cents), 0)::bigint`.as('b')).whereRef('e.unit_id', '=', 'u.id').as('balance_cents'),
          (eb) => eb.selectFrom('ledger_entries as e').select(sql<number>`coalesce(sum(e.amount_cents) filter (where e.amount_cents > 0), 0)::bigint`.as('c')).whereRef('e.unit_id', '=', 'u.id').as('charged_cents')])
        .where('u.property_id', '=', propertyId).where('u.attached_to_unit_id', 'is', null)
        .orderBy(sql`u.ref collate "C"`).execute()
        .then((rows) => rows.map((r) => ({ ...r, balance_cents: Number(r.balance_cents), charged_cents: Number(r.charged_cents) })));
    });
  });

  app.get('/api/t/properties/:id/accounts/:uid', async (req) => {
    const a = requireTenant(req);
    const { id: propertyId, uid } = parse(z.object({ id, uid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      const unit = await trx.selectFrom('units').select(['id', 'ref']).where('id', '=', uid).where('property_id', '=', propertyId).executeTakeFirst();
      if (!unit) throw new HttpError(404, 'not_found');
      return { unit, entries: await statement(trx, uid) };
    });
  });

  // opening balance carried over from the previous syndic / tool (ADM-05, pilot migration)
  app.post('/api/t/properties/:id/accounts/:uid/opening', async (req) => {
    const a = requireTenant(req, ['manager_admin', 'accountant']);
    const { id: propertyId, uid } = parse(z.object({ id, uid: id }), req.params);
    const body = parse(z.object({
      amountCents: z.coerce.number().int().min(-100_000_000_000).max(100_000_000_000).refine((v) => v !== 0, 'not_zero'),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(today()),
      description: z.string().trim().min(2).max(200).default('Opening balance / Solde d’ouverture'),
    }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, propertyId);
      const unit = await trx.selectFrom('units').select(['id', 'attached_to_unit_id']).where('id', '=', uid).where('property_id', '=', propertyId).executeTakeFirst();
      if (!unit || unit.attached_to_unit_id) throw new HttpError(404, 'not_found');
      const exists = await trx.selectFrom('ledger_entries').select('id').where('unit_id', '=', uid).where('kind', '=', 'opening').executeTakeFirst();
      if (exists) throw new HttpError(409, 'opening_exists');
      await trx.insertInto('ledger_entries').values({
        tenant_id: a.tenantId, property_id: propertyId, unit_id: uid, entry_date: body.date, kind: 'opening', description: body.description,
        amount_cents: body.amountCents, created_by: a.user.id,
      }).execute();
      await reallocateAccount(trx, a.tenantId, uid);
      await audit(trx, { action: 'ledger.opening_balance', tenantId: a.tenantId, userId: a.user.id, entityType: 'unit', entityId: uid, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });
}
