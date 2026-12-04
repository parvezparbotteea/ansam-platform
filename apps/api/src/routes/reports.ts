import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../audit.js';
import { ageing } from '../finance/payments.js';
import { evaluateArrearsAlert, todayIso } from '../finance/recovery.js';
import { clientIp, parse, requireTenant, tenantTx } from '../http.js';
import { loadProperty } from './properties.js';

const rs = (cents: number) => Math.round(cents) / 100;

export async function reportRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- dashboard (RPT-01)
  app.get('/api/t/dashboard', async (req) => {
    const a = requireTenant(req);
    return tenantTx(a, async (trx) => {
      let q = trx.selectFrom('properties').select(['id', 'name', 'code']).where('status', '=', 'active').orderBy('name');
      if (!a.membership.allProperties) {
        q = q.where('id', 'in', trx.selectFrom('membership_properties').select('property_id').where('membership_id', '=', a.membership.id));
      }
      const properties = await q.execute();
      const year = new Date().getFullYear();
      const out = [];
      for (const p of properties) {
        const money = await trx.selectFrom('ledger_entries').select([
          sql<number>`coalesce(sum(amount_cents) filter (where kind in ('call', 'reversal') and notice_id is not null and extract(year from entry_date) = ${year}), 0)::bigint`.as('called'),
          sql<number>`coalesce(-sum(amount_cents) filter (where payment_id is not null and extract(year from entry_date) = ${year}), 0)::bigint`.as('collected'),
          sql<number>`coalesce(sum(amount_cents), 0)::bigint`.as('balance'),
        ]).where('property_id', '=', p.id).executeTakeFirstOrThrow();
        const units = await trx.selectFrom('units').select(['id']).where('property_id', '=', p.id).where('status', '=', 'active').where('attached_to_unit_id', 'is', null).execute();
        let overdue = 0;
        for (const u of units) overdue += (await ageing(trx, u.id)).overdue;
        const counts = await trx.selectFrom('properties as pp').select([
          (eb) => eb.selectFrom('payment_declarations').select(sql<number>`count(*)::int`.as('n')).where('property_id', '=', p.id).where('status', '=', 'pending').as('pending_payments'),
          (eb) => eb.selectFrom('incidents').select(sql<number>`count(*)::int`.as('n')).where('property_id', '=', p.id).where('status', 'in', ['new', 'acknowledged', 'in_progress']).as('open_incidents'),
          (eb) => eb.selectFrom('incidents').select(sql<number>`count(*)::int`.as('n')).where('property_id', '=', p.id).where('status', '=', 'new').as('new_incidents'),
          (eb) => eb.selectFrom('unit_residents').select(sql<number>`count(*)::int`.as('n')).where('property_id', '=', p.id).where('status', '=', 'active').as('residents'),
          (eb) => eb.selectFrom('unit_residents').select(sql<number>`count(*)::int`.as('n')).where('property_id', '=', p.id).where('status', '=', 'active').where('user_id', 'is not', null).as('registered'),
        ]).where('pp.id', '=', p.id).executeTakeFirstOrThrow();
        const alert = await evaluateArrearsAlert(trx, a.tenantId, p.id);
        const opposition = await trx.selectFrom('etats_dates').select([sql<number>`count(*)::int`.as('n'), sql<string | null>`min(opposition_deadline)::text`.as('next')])
          .where('property_id', '=', p.id).where('status', '=', 'issued').where('opposition_on', 'is', null).where('opposition_deadline', '>=', todayIso()).executeTakeFirstOrThrow();
        const called = Number(money.called);
        const collected = Number(money.collected);
        out.push({
          id: p.id, name: p.name, code: p.code, accounts: units.length,
          calledYtdCents: called, collectedYtdCents: collected, collectionRate: called > 0 ? Math.round((collected / called) * 1000) / 10 : null,
          balanceCents: Number(money.balance), overdueCents: overdue, ...counts,
          arrearsPct: alert.pct, arrearsLevel: alert.level, oppositionsDue: opposition.n, nextOppositionDeadline: opposition.next,
        });
      }
      return { year, properties: out };
    });
  });

  // ---------------------------------------------------------------- full export of a property (ACC-10, ADM-04)
  app.get('/api/t/properties/:id/export', async (req, reply) => {
    const a = requireTenant(req, ['manager_admin', 'accountant', 'property_officer']);
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    return tenantTx(a, async (trx) => {
      const p = await loadProperty(trx, a.membership, id);
      const wb = new ExcelJS.Workbook();
      wb.creator = 'Digital Breez';
      const sheet = (name: string, columns: { header: string; key: string; width?: number }[], rows: Record<string, unknown>[]) => {
        const ws = wb.addWorksheet(name);
        ws.columns = columns.map((c) => ({ ...c, width: c.width ?? 16 }));
        rows.forEach((r) => ws.addRow(r));
        ws.getRow(1).font = { bold: true };
        ws.views = [{ state: 'frozen', ySplit: 1 }];
      };

      sheet('Property', [{ header: 'Field', key: 'k', width: 24 }, { header: 'Value', key: 'v', width: 60 }], [
        { k: 'Name', v: p.name }, { k: 'Code', v: p.code }, { k: 'Address', v: p.address }, { k: 'Bank', v: p.bank_name },
        { k: 'Account name', v: p.bank_account_name }, { k: 'Account number', v: p.bank_account_number }, { k: 'Juice', v: p.juice_number },
        { k: 'Exported on', v: new Date().toISOString() },
      ]);
      const keys = await trx.selectFrom('apportionment_keys').select(['id', 'code', 'name', 'declared_total', 'status']).where('property_id', '=', id).orderBy('code').execute();
      sheet('Keys', [{ header: 'Code', key: 'code' }, { header: 'Name', key: 'name', width: 30 }, { header: 'Declared total', key: 'declared_total' }, { header: 'Status', key: 'status' }], keys);
      const units = await trx.selectFrom('units as u').leftJoin('buildings as b', 'b.id', 'u.building_id').leftJoin('units as m', 'm.id', 'u.attached_to_unit_id')
        .select(['u.id', 'u.ref', 'b.name as building', 'u.unit_type', 'u.floor', 'u.area_m2', 'u.built', 'm.ref as attached_to', 'u.status']).where('u.property_id', '=', id).orderBy('u.ref').execute();
      const shares = await trx.selectFrom('unit_shares as s').innerJoin('units as u', 'u.id', 's.unit_id').select(['s.unit_id', 's.key_id', 's.shares']).where('u.property_id', '=', id).execute();
      sheet('Units', [
        { header: 'Building', key: 'building' }, { header: 'Unit', key: 'ref' }, { header: 'Type', key: 'unit_type' }, { header: 'Floor', key: 'floor' },
        { header: 'Area m2', key: 'area_m2' }, { header: 'Built', key: 'built' }, { header: 'Attached to', key: 'attached_to' }, { header: 'Status', key: 'status' },
        ...keys.map((k) => ({ header: k.code, key: `k_${k.id}`, width: 10 })),
      ], units.map((u) => ({
        ...u, area_m2: u.area_m2 === null ? null : Number(u.area_m2), built: u.built ? 'Y' : 'N',
        ...Object.fromEntries(shares.filter((s) => s.unit_id === u.id).map((s) => [`k_${s.key_id}`, s.shares])),
      })));
      const residents = await trx.selectFrom('unit_residents as r').innerJoin('units as u', 'u.id', 'r.unit_id')
        .select(['u.ref', 'r.full_name', 'r.email', 'r.phone', 'r.relation', 'r.owner_kind', 'r.country', 'r.language', 'r.postal_address', 'r.status', 'r.registered_at', 'r.ended_at'])
        .where('r.property_id', '=', id).orderBy('u.ref').execute();
      sheet('Residents', [
        { header: 'Unit', key: 'ref' }, { header: 'Name', key: 'full_name', width: 26 }, { header: 'Email', key: 'email', width: 28 }, { header: 'Phone', key: 'phone' },
        { header: 'Owner/tenant', key: 'relation' }, { header: 'Kind', key: 'owner_kind' }, { header: 'Country', key: 'country' }, { header: 'Language', key: 'language' },
        { header: 'Postal address', key: 'postal_address', width: 30 }, { header: 'Status', key: 'status' }, { header: 'Registered', key: 'registered_at', width: 22 }, { header: 'Ended', key: 'ended_at', width: 22 },
      ], residents);
      const ledger = await trx.selectFrom('ledger_entries as e').innerJoin('units as u', 'u.id', 'e.unit_id').leftJoin('call_notices as n', 'n.id', 'e.notice_id')
        .select(['e.id', 'e.entry_date', 'u.ref', 'e.kind', 'e.component', 'e.description', 'e.amount_cents', 'n.payment_reference'])
        .where('e.property_id', '=', id).orderBy('u.ref').orderBy('e.entry_date').orderBy('e.id').execute();
      sheet('Owner ledger', [
        { header: 'Entry', key: 'id', width: 8 }, { header: 'Date', key: 'entry_date', width: 12 }, { header: 'Unit', key: 'ref' }, { header: 'Kind', key: 'kind' },
        { header: 'Component', key: 'component' }, { header: 'Description', key: 'description', width: 44 }, { header: 'Debit (Rs)', key: 'debit' }, { header: 'Credit (Rs)', key: 'credit' },
        { header: 'Reference', key: 'payment_reference', width: 18 },
      ], ledger.map((e) => ({ ...e, debit: e.amount_cents > 0 ? rs(e.amount_cents) : null, credit: e.amount_cents < 0 ? rs(-e.amount_cents) : null })));
      const accounts = [];
      for (const u of units.filter((x) => !x.attached_to)) {
        const age = await ageing(trx, u.id);
        const bal = ledger.filter((e) => e.ref === u.ref).reduce((s, e) => s + e.amount_cents, 0);
        accounts.push({ ref: u.ref, balance: rs(bal), overdue: rs(age.overdue), d0_30: rs(age.buckets.d0_30), d31_60: rs(age.buckets.d31_60), d61_90: rs(age.buckets.d61_90), d90: rs(age.buckets.d90_plus), notDue: rs(age.notDue), credit: rs(age.credit) });
      }
      sheet('Balances', [
        { header: 'Unit', key: 'ref' }, { header: 'Balance (Rs)', key: 'balance' }, { header: 'Overdue', key: 'overdue' }, { header: '0-30 days', key: 'd0_30' },
        { header: '31-60', key: 'd31_60' }, { header: '61-90', key: 'd61_90' }, { header: '90+', key: 'd90' }, { header: 'Not yet due', key: 'notDue' }, { header: 'Unallocated credit', key: 'credit' },
      ], accounts);
      const payments = await trx.selectFrom('payments as p').innerJoin('units as u', 'u.id', 'p.unit_id')
        .select(['p.receipt_number', 'p.paid_on', 'u.ref', 'p.amount_cents', 'p.method', 'p.reference', 'p.status', 'p.reverse_reason']).where('p.property_id', '=', id).orderBy('p.receipt_number').execute();
      sheet('Receipts', [
        { header: 'Receipt', key: 'receipt_number', width: 9 }, { header: 'Paid on', key: 'paid_on', width: 12 }, { header: 'Unit', key: 'ref' }, { header: 'Amount (Rs)', key: 'amount' },
        { header: 'Method', key: 'method' }, { header: 'Reference', key: 'reference', width: 20 }, { header: 'Status', key: 'status' }, { header: 'Reversal reason', key: 'reverse_reason', width: 30 },
      ], payments.map((x) => ({ ...x, amount: rs(x.amount_cents) })));
      const calls = await trx.selectFrom('calls').select(['number', 'title', 'due_date', 'status', 'total_cents', 'issued_at', 'cancel_reason']).where('property_id', '=', id).orderBy('number').execute();
      sheet('Calls', [
        { header: 'No.', key: 'number', width: 6 }, { header: 'Title', key: 'title', width: 20 }, { header: 'Due', key: 'due_date', width: 12 }, { header: 'Status', key: 'status' },
        { header: 'Total (Rs)', key: 'total' }, { header: 'Issued at', key: 'issued_at', width: 22 }, { header: 'Cancel reason', key: 'cancel_reason', width: 30 },
      ], calls.map((c) => ({ ...c, total: rs(c.total_cents) })));
      const incidents = await trx.selectFrom('incidents').select(['number', 'created_at', 'title', 'category', 'urgency', 'status', 'assigned_to', 'resolved_at']).where('property_id', '=', id).orderBy('number').execute();
      sheet('Incidents', [
        { header: 'No.', key: 'number', width: 6 }, { header: 'Reported', key: 'created_at', width: 22 }, { header: 'Title', key: 'title', width: 36 }, { header: 'Category', key: 'category' },
        { header: 'Urgency', key: 'urgency' }, { header: 'Status', key: 'status' }, { header: 'Assigned to', key: 'assigned_to', width: 20 }, { header: 'Resolved', key: 'resolved_at', width: 22 },
      ], incidents);

      await audit(trx, { action: 'property.exported', tenantId: a.tenantId, userId: a.user.id, entityType: 'property', entityId: id, ip: clientIp(req) });
      const buffer = Buffer.from(await wb.xlsx.writeBuffer());
      reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      reply.header('content-disposition', `attachment; filename="${p.code}-export-${new Date().toISOString().slice(0, 10)}.xlsx"`);
      return reply.send(buffer);
    });
  });
}
