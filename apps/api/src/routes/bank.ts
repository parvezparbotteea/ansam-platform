import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { MembershipRole } from '../db/types.js';
import { fingerprints, matcher, parseStatement, readRows } from '../finance/bank.js';
import { recordPayment } from '../finance/payments.js';
import { clientIp, HttpError, parse, requireTenant, tenantTx } from '../http.js';
import { emailReceipt } from './payments.js';
import { loadProperty } from './properties.js';

const FINANCE: MembershipRole[] = ['manager_admin', 'property_officer', 'accountant'];
const id = z.string().uuid();

/** Bank statement import with automatic matching (PAY-01). */
export async function bankRoutes(app: FastifyInstance) {
  app.post('/api/t/properties/:id/bank-statements', { bodyLimit: 8_000_000 }, async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: pid } = parse(z.object({ id }), req.params);
    const body = parse(z.object({ fileName: z.string().trim().min(1).max(200), fileBase64: z.string().min(4) }), req.body);
    const buffer = Buffer.from(body.fileBase64, 'base64');
    if (buffer.length > 5_000_000) throw new HttpError(413, 'file_too_large');
    const parsed = parseStatement(await readRows(buffer));
    if (!parsed.lines.length) throw new HttpError(400, 'bank_file_no_credits', { unreadableRows: parsed.unreadable.slice(0, 20) });
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const prints = fingerprints(parsed.lines);
      const known = new Set((await trx.selectFrom('bank_lines').select('fingerprint').where('property_id', '=', pid)
        .where('fingerprint', 'in', prints).execute()).map((r) => r.fingerprint));
      const fresh = parsed.lines.map((l, i) => ({ l, fp: prints[i]! })).filter((x) => !known.has(x.fp));
      const st = await trx.insertInto('bank_statements').values({
        tenant_id: a.tenantId, property_id: pid, file_name: body.fileName, imported_by: a.user.id,
        credits_count: fresh.length, skipped_count: parsed.skipped,
      }).returning('id').executeTakeFirstOrThrow();
      const match = await matcher(trx, pid);
      let matched = 0;
      for (const { l, fp } of fresh) {
        const m = match(l);
        if (m.unitId) matched++;
        await trx.insertInto('bank_lines').values({
          tenant_id: a.tenantId, property_id: pid, statement_id: st.id, line_no: l.lineNo, booked_on: l.date, description: l.description,
          amount_cents: l.amountCents, fingerprint: fp, status: m.unitId ? 'matched' : 'unmatched', unit_id: m.unitId, match_reason: m.reason,
          declaration_id: m.declarationId, possible_duplicate_payment_id: m.duplicatePaymentId,
        }).execute();
      }
      const summary = { credits: fresh.length, alreadyImported: parsed.lines.length - fresh.length, matched, skipped: parsed.skipped, unreadableRows: parsed.unreadable.slice(0, 20) };
      await audit(trx, { action: 'bank.statement_imported', tenantId: a.tenantId, userId: a.user.id, entityType: 'bank_statement', entityId: st.id, ip: clientIp(req), details: { fileName: body.fileName, ...summary } });
      return { statementId: st.id, ...summary };
    });
  });

  app.get('/api/t/properties/:id/bank-statements', async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      return trx.selectFrom('bank_statements as s').leftJoin('users as u', 'u.id', 's.imported_by')
        .select(['s.id', 's.file_name', 's.imported_at', 's.credits_count', 'u.full_name as imported_by_name',
          sql<number>`(select count(*) from bank_lines l where l.statement_id = s.id and l.status = 'matched')::int`.as('to_record'),
          sql<number>`(select count(*) from bank_lines l where l.statement_id = s.id and l.status = 'unmatched')::int`.as('unmatched'),
          sql<number>`(select count(*) from bank_lines l where l.statement_id = s.id and l.status = 'recorded')::int`.as('recorded'),
          sql<number>`(select count(*) from bank_lines l where l.statement_id = s.id and l.match_reason in ('reference', 'declaration', 'unit_amount'))::int`.as('auto_matched')])
        .where('s.property_id', '=', pid).orderBy('s.imported_at', 'desc').limit(50).execute();
    });
  });

  app.get('/api/t/properties/:id/bank-statements/:sid', async (req) => {
    const a = requireTenant(req);
    const { id: pid, sid } = parse(z.object({ id, sid: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const statement = await trx.selectFrom('bank_statements').selectAll().where('id', '=', sid).where('property_id', '=', pid).executeTakeFirst();
      if (!statement) throw new HttpError(404, 'not_found');
      const lines = await trx.selectFrom('bank_lines as l').leftJoin('units as u', 'u.id', 'l.unit_id')
        .leftJoin('payments as d', 'd.id', 'l.possible_duplicate_payment_id').leftJoin('payments as p', 'p.id', 'l.payment_id')
        .select(['l.id', 'l.line_no', 'l.booked_on', 'l.description', 'l.amount_cents', 'l.status', 'l.unit_id', 'u.ref as unit_ref', 'l.match_reason',
          'l.declaration_id', 'd.receipt_number as duplicate_receipt', 'p.receipt_number'])
        .where('l.statement_id', '=', sid).orderBy('l.line_no').execute();
      return { statement, lines };
    });
  });

  // staff choose the account of a line, or set it aside (not a resident's payment: interest, refund, ...)
  app.patch('/api/t/properties/:id/bank-lines/:lid', async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: pid, lid } = parse(z.object({ id, lid: id }), req.params);
    const body = parse(z.object({ unitId: id.nullable().optional(), ignored: z.boolean().optional() }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const line = await trx.selectFrom('bank_lines').selectAll().where('id', '=', lid).where('property_id', '=', pid).forUpdate().executeTakeFirst();
      if (!line) throw new HttpError(404, 'not_found');
      if (line.status === 'recorded') throw new HttpError(409, 'bank_line_recorded');
      let unitId = line.unit_id;
      let reason = line.match_reason;
      let declarationId = line.declaration_id;
      if (body.unitId !== undefined && body.unitId !== line.unit_id) {
        if (body.unitId) {
          const u = await trx.selectFrom('units').select('id').where('id', '=', body.unitId).where('property_id', '=', pid).where('attached_to_unit_id', 'is', null).executeTakeFirst();
          if (!u) throw new HttpError(400, 'invalid_account');
        }
        unitId = body.unitId;
        reason = body.unitId ? 'manual' : null;
        declarationId = null;
      }
      const status = body.ignored ? 'ignored' : unitId ? 'matched' : 'unmatched';
      await trx.updateTable('bank_lines').set({ unit_id: unitId, match_reason: reason, declaration_id: declarationId, status }).where('id', '=', lid).execute();
      return { ok: true, status };
    });
  });

  // record the selected lines as receipts (emailed to the residents)
  app.post('/api/t/properties/:id/bank-statements/:sid/record', async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: pid, sid } = parse(z.object({ id, sid: id }), req.params);
    const { lineIds } = parse(z.object({ lineIds: z.array(id).min(1).max(1000) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const lines = await trx.selectFrom('bank_lines').selectAll().where('statement_id', '=', sid).where('property_id', '=', pid)
        .where('id', 'in', lineIds).orderBy('booked_on').orderBy('line_no').forUpdate().execute();
      let recorded = 0;
      let emailed = 0;
      for (const l of lines) {
        if (l.status !== 'matched' || !l.unit_id) continue;
        let declarationId: string | null = null;
        if (l.declaration_id) {
          const d = await trx.selectFrom('payment_declarations').select(['id', 'status']).where('id', '=', l.declaration_id).forUpdate().executeTakeFirst();
          if (d?.status === 'pending') declarationId = d.id;
        }
        const payment = await recordPayment(trx, {
          tenantId: a.tenantId, propertyId: pid, unitId: l.unit_id, amountCents: l.amount_cents, paidOn: l.booked_on, method: 'bank_transfer',
          reference: l.description.slice(0, 120), declarationId, userId: a.user.id,
        });
        if (declarationId) {
          await trx.updateTable('payment_declarations').set({ status: 'confirmed', reviewed_by: a.user.id, reviewed_at: new Date() }).where('id', '=', declarationId).execute();
        }
        await trx.updateTable('bank_lines').set({ status: 'recorded', payment_id: payment.id }).where('id', '=', l.id).execute();
        if (await emailReceipt(trx, a.tenantId, payment.id)) emailed++;
        recorded++;
      }
      await audit(trx, { action: 'bank.lines_recorded', tenantId: a.tenantId, userId: a.user.id, entityType: 'bank_statement', entityId: sid, ip: clientIp(req), details: { recorded, emailed } });
      return { recorded, emailed };
    });
  });
}
