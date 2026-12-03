import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import { config } from '../config.js';
import type { MembershipRole } from '../db/types.js';
import { queueEmail } from '../email.js';
import { balanceOf } from '../finance/service.js';
import { cancelYearEnd, computeYearEnd, postYearEnd } from '../finance/yearend.js';
import { clientIp, HttpError, parse, requireTenant, tenantTx } from '../http.js';
import { yearEndEmail } from '../messages.js';
import { loadProperty } from './properties.js';

const FINANCE: MembershipRole[] = ['manager_admin', 'property_officer', 'accountant'];
const id = z.string().uuid();
const params = z.object({ id, bid: id });
const actualLines = z.array(z.object({
  budgetLineId: id.nullable().optional(),
  heading: z.string().trim().min(1).max(160),
  keyId: id,
  actualCents: z.coerce.number().int().min(0).max(100_000_000_000),
})).min(1).max(200);

/** Year-end adjustment (régularisation des charges, BUD-08). */
export async function yearEndRoutes(app: FastifyInstance) {
  app.get('/api/t/properties/:id/budgets/:bid/year-end', async (req) => {
    const a = requireTenant(req);
    const { id: pid, bid } = parse(params, req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const adj = await trx.selectFrom('year_end_adjustments').selectAll().where('budget_id', '=', bid).where('property_id', '=', pid)
        .orderBy('posted_at', 'desc').executeTakeFirst();
      if (!adj) return { adjustment: null };
      const lines = await trx.selectFrom('year_end_lines as l').innerJoin('apportionment_keys as k', 'k.id', 'l.key_id')
        .select(['l.heading', 'l.key_id', 'k.code as key_code', 'l.budget_cents', 'l.actual_cents']).where('l.adjustment_id', '=', adj.id).orderBy('l.position').execute();
      const accounts = await trx.selectFrom('ledger_entries as e').innerJoin('units as u', 'u.id', 'e.unit_id')
        .select(['e.unit_id', 'u.ref', 'e.amount_cents']).where('e.adjustment_id', '=', adj.id).where('e.kind', '=', 'adjustment').orderBy('u.ref').execute();
      return { adjustment: { ...adj, lines, accounts } };
    });
  });

  app.post('/api/t/properties/:id/budgets/:bid/year-end/preview', async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: pid, bid } = parse(params, req.params);
    const { lines } = parse(z.object({ lines: actualLines }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const r = await computeYearEnd(trx, pid, bid, lines);
      return { totals: r.totals, accounts: r.accounts, calledPeriods: r.calledPeriods, periods: r.periods };
    });
  });

  app.post('/api/t/properties/:id/budgets/:bid/year-end', async (req) => {
    const a = requireTenant(req, ['manager_admin', 'accountant']);
    const { id: pid, bid } = parse(params, req.params);
    const body = parse(z.object({
      lines: actualLines, entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), note: z.string().trim().max(400).optional().nullable(),
      notify: z.boolean().default(true),
    }), req.body);
    return tenantTx(a, async (trx) => {
      const property = await loadProperty(trx, a.membership, pid);
      const r = await postYearEnd(trx, { tenantId: a.tenantId, propertyId: pid, budgetId: bid, userId: a.user.id, lines: body.lines, entryDate: body.entryDate, note: body.note });
      let emailed = 0;
      if (body.notify) {
        const budget = await trx.selectFrom('budgets').select('label').where('id', '=', bid).executeTakeFirstOrThrow();
        const entries = await trx.selectFrom('ledger_entries as e').innerJoin('units as u', 'u.id', 'e.unit_id')
          .innerJoin('unit_residents as r', (j) => j.onRef('r.unit_id', '=', 'e.unit_id').on('r.status', '=', 'active'))
          .select(['e.id', 'e.unit_id', 'e.amount_cents', 'u.ref', 'r.full_name', 'r.email', 'r.language'])
          .where('e.adjustment_id', '=', r.id).where('e.kind', '=', 'adjustment').execute();
        for (const e of entries) {
          if (!e.email) continue;
          const mail = yearEndEmail(e.language, {
            name: e.full_name, propertyName: property.name, unitRef: e.ref, label: budget.label, amount: e.amount_cents,
            balance: await balanceOf(trx, e.unit_id), url: `${config.APP_ORIGIN}/r/account`,
          });
          await queueEmail(trx, { tenantId: a.tenantId, to: e.email, kind: 'year_end', entityType: 'year_end_adjustment', entityId: r.id, ...mail });
          emailed++;
        }
      }
      await audit(trx, { action: 'budget.year_end_posted', tenantId: a.tenantId, userId: a.user.id, entityType: 'budget', entityId: bid, ip: clientIp(req),
        details: { adjustmentId: r.id, actual: r.actualCents, called: r.calledCents, accounts: r.accounts, emailed } });
      return { ...r, emailed };
    });
  });

  app.post('/api/t/properties/:id/budgets/:bid/year-end/cancel', async (req) => {
    const a = requireTenant(req, ['manager_admin', 'accountant']);
    const { id: pid, bid } = parse(params, req.params);
    const { reason } = parse(z.object({ reason: z.string().trim().min(5).max(400) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const b = await trx.selectFrom('budgets').select('status').where('id', '=', bid).where('property_id', '=', pid).executeTakeFirst();
      if (!b) throw new HttpError(404, 'not_found');
      const r = await cancelYearEnd(trx, { tenantId: a.tenantId, propertyId: pid, budgetId: bid, userId: a.user.id, reason });
      await audit(trx, { action: 'budget.year_end_cancelled', tenantId: a.tenantId, userId: a.user.id, entityType: 'budget', entityId: bid, ip: clientIp(req), details: { reason, ...r } });
      return r;
    });
  });
}
