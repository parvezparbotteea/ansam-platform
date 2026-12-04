import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { fileInput, saveAttachment, sendAttachment } from '../attachments.js';
import { audit } from '../audit.js';
import { config } from '../config.js';
import type { Tx } from '../db/pool.js';
import type { MembershipRole } from '../db/types.js';
import { queueEmail } from '../email.js';
import { ageing, PAY_METHODS, recordPayment, reversePayment } from '../finance/payments.js';
import { activePlan, openDemands, recoverySettings, recoveryState } from '../finance/recovery.js';
import { balanceOf } from '../finance/service.js';
import { clientIp, HttpError, parse, requireReady, requireTenant, tenantTx } from '../http.js';
import { declarationRejectedEmail, receiptEmail, reminderEmail } from '../messages.js';
import { renderReceiptPdf } from '../pdf/receipt.js';
import { sendPdf } from './finance.js';
import { loadProperty } from './properties.js';

const FINANCE: MembershipRole[] = ['manager_admin', 'property_officer', 'accountant'];
const id = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const amount = z.coerce.number().int().min(1).max(100_000_000_000);
const REMINDER_GAP_DAYS = 7;

async function activeResident(trx: Tx, unitId: string) {
  return trx.selectFrom('unit_residents').select(['id', 'full_name', 'email', 'language', 'user_id']).where('unit_id', '=', unitId).where('status', '=', 'active').executeTakeFirst();
}

/** Email the receipt to the account's resident (PAY-08). */
export async function emailReceipt(trx: Tx, tenantId: string, paymentId: string) {
  const p = await trx.selectFrom('payments as p').innerJoin('units as u', 'u.id', 'p.unit_id').innerJoin('properties as pr', 'pr.id', 'p.property_id')
    .select(['p.id', 'p.unit_id', 'p.receipt_number', 'p.amount_cents', 'p.paid_on', 'u.ref', 'pr.name as property_name']).where('p.id', '=', paymentId).executeTakeFirstOrThrow();
  const r = await activeResident(trx, p.unit_id);
  if (!r?.email) return false;
  const mail = receiptEmail(r.language, {
    name: r.full_name, propertyName: p.property_name, unitRef: p.ref, receiptNumber: p.receipt_number, amount: p.amount_cents,
    paidOn: p.paid_on, balance: await balanceOf(trx, p.unit_id), url: `${config.APP_ORIGIN}/r/account`,
  });
  await queueEmail(trx, { tenantId, to: r.email, kind: 'receipt', entityType: 'payment', entityId: p.id, ...mail });
  await trx.updateTable('payments').set({ emailed_at: new Date() }).where('id', '=', p.id).execute();
  return true;
}

export async function receiptPdf(trx: Tx, paymentId: string, lang: 'en' | 'fr') {
  const p = await trx.selectFrom('payments as p').innerJoin('units as u', 'u.id', 'p.unit_id').innerJoin('properties as pr', 'pr.id', 'p.property_id')
    .innerJoin('tenants as t', 't.id', 'p.tenant_id')
    .select(['p.id', 'p.unit_id', 'p.receipt_number', 'p.amount_cents', 'p.paid_on', 'p.method', 'p.reference', 'p.status', 'p.created_at', 'u.ref',
      'pr.name as property_name', 'pr.code as property_code', 't.name as manager_name'])
    .where('p.id', '=', paymentId).executeTakeFirst();
  if (!p) throw new HttpError(404, 'not_found');
  const allocations = await trx.selectFrom('payment_allocations as a').innerJoin('ledger_entries as e', 'e.id', 'a.target_entry_id')
    .select(['e.description', 'a.amount_cents']).where('a.payment_id', '=', paymentId).orderBy('e.entry_date').orderBy('e.id').execute();
  const payer = await trx.selectFrom('unit_residents').select('full_name').where('unit_id', '=', p.unit_id).where('status', '=', 'active').executeTakeFirst();
  const allocated = allocations.reduce((s, a) => s + a.amount_cents, 0);
  return renderReceiptPdf({
    lang, managerName: p.manager_name, propertyName: p.property_name, propertyCode: p.property_code, receiptNumber: p.receipt_number, unitRef: p.ref,
    payerName: payer?.full_name ?? null, amount: p.amount_cents, paidOn: p.paid_on, method: p.method, reference: p.reference,
    allocations: allocations.map((a) => ({ label: a.description, amount: a.amount_cents })), credit: p.status === 'active' ? p.amount_cents - allocated : 0,
    issuedOn: p.created_at.toISOString().slice(0, 10), reversed: p.status === 'reversed',
  });
}

/** Payments made after the unit's last transfer of ownership (or all, if never sold). */
const paidSinceTransfer = sql<boolean>`not exists (select 1 from ownership_transfers t where t.unit_id = p.unit_id and t.transfer_date >= p.paid_on)`;

export async function paymentRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- staff: declarations to confirm (PAY-02)
  app.get('/api/t/properties/:id/declarations', async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    const { status } = parse(z.object({ status: z.enum(['pending', 'confirmed', 'rejected']).default('pending') }), req.query);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      return trx.selectFrom('payment_declarations as d').innerJoin('units as u', 'u.id', 'd.unit_id').leftJoin('users as us', 'us.id', 'd.declared_by')
        .select(['d.id', 'd.unit_id', 'u.ref', 'd.amount_cents', 'd.paid_on', 'd.method', 'd.reference', 'd.note', 'd.proof_id', 'd.status',
          'd.reject_reason', 'd.created_at', 'us.full_name as declared_by_name'])
        .where('d.property_id', '=', pid).where('d.status', '=', status).orderBy('d.created_at', status === 'pending' ? 'asc' : 'desc').limit(200).execute();
    });
  });

  app.get('/api/t/properties/:id/declarations/:did/proof', async (req, reply) => {
    const a = requireTenant(req);
    const { id: pid, did } = parse(z.object({ id, did: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const d = await trx.selectFrom('payment_declarations').select('proof_id').where('id', '=', did).where('property_id', '=', pid).executeTakeFirst();
      if (!d?.proof_id) throw new HttpError(404, 'not_found');
      return sendAttachment(trx, reply, d.proof_id);
    });
  });

  app.post('/api/t/properties/:id/declarations/:did/confirm', async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: pid, did } = parse(z.object({ id, did: id }), req.params);
    const body = parse(z.object({ amountCents: amount.optional(), paidOn: isoDate.optional() }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const d = await trx.selectFrom('payment_declarations').selectAll().where('id', '=', did).where('property_id', '=', pid).forUpdate().executeTakeFirst();
      if (!d) throw new HttpError(404, 'not_found');
      if (d.status !== 'pending') throw new HttpError(409, 'declaration_not_pending');
      const payment = await recordPayment(trx, {
        tenantId: a.tenantId, propertyId: pid, unitId: d.unit_id, amountCents: body.amountCents ?? d.amount_cents, paidOn: body.paidOn ?? d.paid_on,
        method: d.method, reference: d.reference, declarationId: d.id, userId: a.user.id,
      });
      await trx.updateTable('payment_declarations').set({ status: 'confirmed', reviewed_by: a.user.id, reviewed_at: new Date() }).where('id', '=', d.id).execute();
      const emailed = await emailReceipt(trx, a.tenantId, payment.id);
      await audit(trx, { action: 'payment.declaration_confirmed', tenantId: a.tenantId, userId: a.user.id, entityType: 'payment', entityId: payment.id, ip: clientIp(req),
        details: { declarationId: d.id, declared: d.amount_cents, confirmed: body.amountCents ?? d.amount_cents } });
      return { paymentId: payment.id, receiptNumber: payment.receipt_number, emailed };
    });
  });

  app.post('/api/t/properties/:id/declarations/:did/reject', async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: pid, did } = parse(z.object({ id, did: id }), req.params);
    const { reason } = parse(z.object({ reason: z.string().trim().min(5).max(400) }), req.body);
    return tenantTx(a, async (trx) => {
      const property = await loadProperty(trx, a.membership, pid);
      const d = await trx.selectFrom('payment_declarations').selectAll().where('id', '=', did).where('property_id', '=', pid).forUpdate().executeTakeFirst();
      if (!d) throw new HttpError(404, 'not_found');
      if (d.status !== 'pending') throw new HttpError(409, 'declaration_not_pending');
      await trx.updateTable('payment_declarations').set({ status: 'rejected', reviewed_by: a.user.id, reviewed_at: new Date(), reject_reason: reason }).where('id', '=', d.id).execute();
      const r = await activeResident(trx, d.unit_id);
      if (r?.email) {
        const mail = declarationRejectedEmail(r.language, { name: r.full_name, propertyName: property.name, amount: d.amount_cents, paidOn: d.paid_on, reason, url: `${config.APP_ORIGIN}/r/account` });
        await queueEmail(trx, { tenantId: a.tenantId, to: r.email, kind: 'declaration_rejected', entityType: 'payment_declaration', entityId: d.id, ...mail });
      }
      await audit(trx, { action: 'payment.declaration_rejected', tenantId: a.tenantId, userId: a.user.id, entityType: 'payment_declaration', entityId: d.id, ip: clientIp(req), details: { reason } });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- staff: receipts (PAY-06)
  app.get('/api/t/properties/:id/payments', async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      return trx.selectFrom('payments as p').innerJoin('units as u', 'u.id', 'p.unit_id').leftJoin('users as us', 'us.id', 'p.recorded_by')
        .select(['p.id', 'p.receipt_number', 'u.ref', 'p.unit_id', 'p.amount_cents', 'p.paid_on', 'p.method', 'p.reference', 'p.status', 'p.reverse_reason',
          'p.emailed_at', 'p.declaration_id', 'us.full_name as recorded_by_name'])
        .where('p.property_id', '=', pid).orderBy('p.receipt_number', 'desc').limit(500).execute();
    });
  });

  app.post('/api/t/properties/:id/payments', async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: pid } = parse(z.object({ id }), req.params);
    const body = parse(z.object({
      unitId: id, amountCents: amount, paidOn: isoDate, method: z.enum(PAY_METHODS), reference: z.string().trim().max(120).optional().nullable(),
    }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const payment = await recordPayment(trx, { tenantId: a.tenantId, propertyId: pid, unitId: body.unitId, amountCents: body.amountCents, paidOn: body.paidOn, method: body.method, reference: body.reference || null, userId: a.user.id });
      const emailed = await emailReceipt(trx, a.tenantId, payment.id);
      await audit(trx, { action: 'payment.recorded', tenantId: a.tenantId, userId: a.user.id, entityType: 'payment', entityId: payment.id, ip: clientIp(req), details: body });
      return { paymentId: payment.id, receiptNumber: payment.receipt_number, emailed };
    });
  });

  app.post('/api/t/properties/:id/payments/:payId/reverse', async (req) => {
    const a = requireTenant(req, ['manager_admin', 'accountant']);
    const { id: pid, payId } = parse(z.object({ id, payId: id }), req.params);
    const { reason } = parse(z.object({ reason: z.string().trim().min(5).max(400) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await reversePayment(trx, { tenantId: a.tenantId, propertyId: pid, paymentId: payId, userId: a.user.id, reason });
      await audit(trx, { action: 'payment.reversed', tenantId: a.tenantId, userId: a.user.id, entityType: 'payment', entityId: payId, ip: clientIp(req), details: { reason } });
      return { ok: true };
    });
  });

  app.get('/api/t/properties/:id/payments/:payId/receipt', async (req, reply) => {
    const a = requireTenant(req);
    const { id: pid, payId } = parse(z.object({ id, payId: id }), req.params);
    const { lang } = parse(z.object({ lang: z.enum(['en', 'fr']).optional() }), req.query);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const p = await trx.selectFrom('payments').select(['id', 'receipt_number', 'unit_id']).where('id', '=', payId).where('property_id', '=', pid).executeTakeFirst();
      if (!p) throw new HttpError(404, 'not_found');
      const r = await activeResident(trx, p.unit_id);
      return sendPdf(reply, await receiptPdf(trx, payId, lang ?? r?.language ?? 'en'), `receipt-${p.receipt_number}.pdf`);
    });
  });

  // ---------------------------------------------------------------- staff: arrears and reminders (ARR-01, ARR-09)
  app.get('/api/t/properties/:id/arrears', async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const units = await trx.selectFrom('units as u')
        .leftJoin('unit_residents as r', (j) => j.onRef('r.unit_id', '=', 'u.id').on('r.status', '=', 'active'))
        .select(['u.id', 'u.ref', 'r.full_name', 'r.email',
          (eb) => eb.selectFrom('reminders as m').select(sql<Date>`max(m.created_at)`.as('d')).whereRef('m.unit_id', '=', 'u.id').as('last_reminder')])
        .where('u.property_id', '=', pid).where('u.attached_to_unit_id', 'is', null).where('u.status', '=', 'active')
        .orderBy(sql`u.ref collate "C"`).execute();
      const s = await recoverySettings(trx, pid);
      const out = [];
      for (const u of units) {
        const age = await ageing(trx, u.id);
        // the recovery stage only matters for accounts that owe or have a procedure going
        const recovery = age.overdue > 0 || age.notDue > 0 ? await recoveryState(trx, u.id, s, age) : null;
        out.push({ unitId: u.id, ref: u.ref, residentName: u.full_name, email: u.email, lastReminder: u.last_reminder, ...age, recovery });
      }
      return out;
    });
  });

  app.post('/api/t/properties/:id/reminders', async (req) => {
    const a = requireTenant(req, FINANCE);
    const { id: pid } = parse(z.object({ id }), req.params);
    const body = parse(z.object({ unitIds: z.array(id).max(1000).optional(), allOverdue: z.boolean().optional(), minDaysOverdue: z.coerce.number().int().min(0).max(365).default(1) }), req.body);
    if (!body.unitIds?.length && !body.allOverdue) throw new HttpError(400, 'nothing_selected');
    return tenantTx(a, async (trx) => {
      const property = await loadProperty(trx, a.membership, pid);
      let q = trx.selectFrom('units').select(['id', 'ref']).where('property_id', '=', pid).where('attached_to_unit_id', 'is', null).where('status', '=', 'active');
      if (body.unitIds?.length) q = q.where('id', 'in', body.unitIds);
      const units = await q.execute();
      const pay = { bankName: property.bank_name, accountName: property.bank_account_name, accountNumber: property.bank_account_number, juiceNumber: property.juice_number };
      let sent = 0;
      const skipped: { unitId: string; reason: string }[] = [];
      for (const u of units) {
        const age = await ageing(trx, u.id);
        if (age.overdue <= 0 || age.daysOverdue < body.minDaysOverdue) { skipped.push({ unitId: u.id, reason: 'not_overdue' }); continue; }
        // graduated recovery: an account on a payment plan kept up to date, or already under formal demand, gets no reminder
        const plan = await activePlan(trx, u.id);
        if (plan && !plan.late) { skipped.push({ unitId: u.id, reason: 'payment_plan' }); continue; }
        if (body.allOverdue && (await openDemands(trx, u.id)).length) { skipped.push({ unitId: u.id, reason: 'formal_demand' }); continue; }
        const r = await activeResident(trx, u.id);
        if (!r?.email) { skipped.push({ unitId: u.id, reason: 'no_email' }); continue; }
        const recent = await trx.selectFrom('reminders').select(['created_at']).where('unit_id', '=', u.id).orderBy('created_at', 'desc').limit(3).execute();
        if (recent[0] && Date.now() - new Date(recent[0].created_at).getTime() < REMINDER_GAP_DAYS * 86_400_000) { skipped.push({ unitId: u.id, reason: 'recently_reminded' }); continue; }
        const level = Math.min(3, 1 + recent.filter((x) => Date.now() - new Date(x.created_at).getTime() < 90 * 86_400_000).length);
        const ref = await trx.selectFrom('call_notices as n').innerJoin('calls as c', 'c.id', 'n.call_id').select('n.payment_reference')
          .where('n.unit_id', '=', u.id).where('c.status', '=', 'issued').orderBy('c.due_date', 'desc').executeTakeFirst();
        const mail = reminderEmail(r.language, {
          name: r.full_name, propertyName: property.name, unitRef: u.ref, overdue: age.overdue, oldestDue: age.oldestDue!, level,
          reference: ref?.payment_reference ?? null, pay, url: `${config.APP_ORIGIN}/r/account`,
        });
        await queueEmail(trx, { tenantId: a.tenantId, to: r.email, kind: 'reminder', entityType: 'unit', entityId: u.id, ...mail });
        await trx.insertInto('reminders').values({ tenant_id: a.tenantId, property_id: pid, unit_id: u.id, level, overdue_cents: age.overdue, sent_to: r.email, sent_by: a.user.id }).execute();
        sent++;
      }
      await audit(trx, { action: 'reminders.sent', tenantId: a.tenantId, userId: a.user.id, entityType: 'property', entityId: pid, ip: clientIp(req), details: { sent, skipped: skipped.length } });
      return { sent, skipped };
    });
  });

  // ---------------------------------------------------------------- resident: "I have paid" (PAY-02, APP-03)
  app.post('/api/r/payments', { bodyLimit: 8_000_000 }, async (req) => {
    const a = requireReady(req);
    if (!a.tenantId) throw new HttpError(403, 'no_tenant_selected');
    const body = parse(z.object({
      unitId: id, amountCents: amount, paidOn: isoDate, method: z.enum(PAY_METHODS), reference: z.string().trim().max(120).optional().nullable(),
      note: z.string().trim().max(500).optional().nullable(), proof: fileInput.optional(),
    }), req.body);
    if (body.paidOn > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) throw new HttpError(400, 'date_in_future');
    return tenantTx({ user: a.user, tenantId: a.tenantId }, async (trx) => {
      const mine = await trx.selectFrom('unit_residents as r').innerJoin('units as u', 'u.id', 'r.unit_id')
        .select(['r.property_id', 'u.attached_to_unit_id']).where('r.user_id', '=', a.user.id).where('r.unit_id', '=', body.unitId).where('r.status', '=', 'active').executeTakeFirst();
      if (!mine || mine.attached_to_unit_id) throw new HttpError(404, 'not_found');
      const pending = await trx.selectFrom('payment_declarations').select(sql<number>`count(*)::int`.as('n')).where('unit_id', '=', body.unitId).where('status', '=', 'pending').executeTakeFirstOrThrow();
      if (pending.n >= 5) throw new HttpError(429, 'too_many_pending_declarations');
      const proofId = body.proof ? await saveAttachment(trx, a.tenantId!, a.user.id, body.proof) : null;
      const d = await trx.insertInto('payment_declarations').values({
        tenant_id: a.tenantId!, property_id: mine.property_id, unit_id: body.unitId, declared_by: a.user.id, amount_cents: body.amountCents,
        paid_on: body.paidOn, method: body.method, reference: body.reference || null, note: body.note || null, proof_id: proofId,
      }).returning('id').executeTakeFirstOrThrow();
      await audit(trx, { action: 'payment.declared', tenantId: a.tenantId, userId: a.user.id, entityType: 'payment_declaration', entityId: d.id, ip: clientIp(req), details: { amount: body.amountCents, method: body.method } });
      return d;
    });
  });

  app.get('/api/r/payments', async (req) => {
    const a = requireReady(req);
    if (!a.tenantId) throw new HttpError(403, 'no_tenant_selected');
    return tenantTx({ user: a.user, tenantId: a.tenantId }, async (trx) => {
      const unitIds = (await trx.selectFrom('unit_residents').select('unit_id').where('user_id', '=', a.user.id).where('status', '=', 'active').execute()).map((r) => r.unit_id);
      if (!unitIds.length) throw new HttpError(403, 'no_units');
      // after a sale, the previous owner's payments are not shown to the new owner
      const declarations = await trx.selectFrom('payment_declarations as d').select(['d.id', 'd.unit_id', 'd.amount_cents', 'd.paid_on', 'd.method', 'd.reference', 'd.status', 'd.reject_reason', 'd.created_at'])
        .where('d.unit_id', 'in', unitIds).where(({ not, exists, selectFrom }) => not(exists(selectFrom('ownership_transfers as t').select('t.id').whereRef('t.unit_id', '=', 'd.unit_id').where(sql<boolean>`t.created_at >= d.created_at`))))
        .orderBy('d.created_at', 'desc').limit(50).execute();
      const receipts = await trx.selectFrom('payments as p').select(['p.id', 'p.unit_id', 'p.receipt_number', 'p.amount_cents', 'p.paid_on', 'p.method', 'p.status'])
        .where('p.unit_id', 'in', unitIds).where(paidSinceTransfer).orderBy('p.paid_on', 'desc').limit(50).execute();
      return { declarations, receipts };
    });
  });

  app.get('/api/r/receipts/:payId/pdf', async (req, reply) => {
    const a = requireReady(req);
    if (!a.tenantId) throw new HttpError(403, 'no_tenant_selected');
    const { payId } = parse(z.object({ payId: id }), req.params);
    return tenantTx({ user: a.user, tenantId: a.tenantId }, async (trx) => {
      const p = await trx.selectFrom('payments as p').innerJoin('unit_residents as r', (j) => j.onRef('r.unit_id', '=', 'p.unit_id').on('r.status', '=', 'active'))
        .select(['p.id', 'p.receipt_number']).where('p.id', '=', payId).where('r.user_id', '=', a.user.id).where(paidSinceTransfer).executeTakeFirst();
      if (!p) throw new HttpError(404, 'not_found');
      return sendPdf(reply, await receiptPdf(trx, payId, a.user.locale), `receipt-${p.receipt_number}.pdf`);
    });
  });
}
