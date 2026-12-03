import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { Tx } from '../db/pool.js';
import type { MembershipRole } from '../db/types.js';
import { PAY_METHODS, reallocateAccount, recordPayment } from '../finance/payments.js';
import { today } from '../finance/service.js';
import { clientIp, HttpError, parse, requireTenant, tenantTx } from '../http.js';
import { loadProperty } from './properties.js';
import { residentFields, unlinkLogin } from './residents.js';

const EDITORS: MembershipRole[] = ['manager_admin', 'property_officer', 'accountant'];
const id = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Balance of an account at the end of a day (> 0 owed, < 0 in credit). */
async function balanceAt(trx: Tx, unitId: string, date: string) {
  const r = await trx.selectFrom('ledger_entries').select(sql<number>`coalesce(sum(amount_cents), 0)::bigint`.as('b'))
    .where('unit_id', '=', unitId).where('entry_date', '<=', date).executeTakeFirstOrThrow();
  return Number(r.b);
}

async function loadAccount(trx: Tx, propertyId: string, unitId: string) {
  const u = await trx.selectFrom('units').select(['id', 'ref', 'attached_to_unit_id', 'status']).where('id', '=', unitId).where('property_id', '=', propertyId).executeTakeFirst();
  if (!u || u.status !== 'active') throw new HttpError(404, 'not_found');
  if (u.attached_to_unit_id) throw new HttpError(400, 'transfer_attached_unit');
  return u;
}

/** Latest transfer of a unit: the new owner's statement starts after it. */
export async function lastTransfer(trx: Tx, unitId: string) {
  return trx.selectFrom('ownership_transfers').select(['id', 'transfer_date', 'balance_cents', 'settlement'])
    .where('unit_id', '=', unitId).orderBy('transfer_date', 'desc').orderBy('created_at', 'desc').executeTakeFirst();
}

/** Transfer of ownership with the seller's balance (PRO-05). */
export async function transferRoutes(app: FastifyInstance) {
  app.get('/api/t/properties/:id/units/:uid/transfer-preview', async (req) => {
    const a = requireTenant(req);
    const { id: pid, uid } = parse(z.object({ id, uid: id }), req.params);
    const { date } = parse(z.object({ date: isoDate.default(today()) }), req.query);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const u = await loadAccount(trx, pid, uid);
      const resident = await trx.selectFrom('unit_residents').select(['id', 'full_name', 'relation', 'email']).where('unit_id', '=', uid).where('status', '=', 'active').executeTakeFirst();
      const later = await trx.selectFrom('ledger_entries').select(sql<number>`count(*)::int`.as('n')).where('unit_id', '=', uid).where('entry_date', '>', date).executeTakeFirstOrThrow();
      return { unitRef: u.ref, balanceCents: await balanceAt(trx, uid, date), currentBalanceCents: await balanceAt(trx, uid, '9999-12-31'), laterEntries: later.n, resident: resident ?? null };
    });
  });

  app.post('/api/t/properties/:id/units/:uid/transfer', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, uid } = parse(z.object({ id, uid: id }), req.params);
    const body = parse(z.object({
      transferDate: isoDate,
      settlement: z.enum(['paid_at_sale', 'to_buyer', 'kept_by_seller']),
      payment: z.object({ method: z.enum(PAY_METHODS), reference: z.string().trim().max(120).optional().nullable() }).optional(),
      sellerName: z.string().trim().min(2).max(160).optional(),
      buyer: residentFields,
      replaceResident: z.boolean().default(true),
      note: z.string().trim().max(400).optional().nullable(),
    }), req.body);
    if (body.transferDate > today()) throw new HttpError(400, 'transfer_date_future');
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      await loadAccount(trx, pid, uid);
      await sql`select pg_advisory_xact_lock(hashtext(${`transfer:${uid}`}))`.execute(trx);
      const previous = await lastTransfer(trx, uid);
      if (previous && previous.transfer_date >= body.transferDate) throw new HttpError(409, 'transfer_not_chronological');

      const current = await trx.selectFrom('unit_residents').selectAll().where('unit_id', '=', uid).where('status', '=', 'active').executeTakeFirst();
      const sellerName = body.sellerName || (current?.relation === 'owner' ? current.full_name : null);
      if (!sellerName) throw new HttpError(400, 'transfer_seller_required');
      const balance = await balanceAt(trx, uid, body.transferDate);

      const t = await trx.insertInto('ownership_transfers').values({
        tenant_id: a.tenantId, property_id: pid, unit_id: uid, transfer_date: body.transferDate,
        seller_resident_id: current?.relation === 'owner' ? current.id : null, seller_name: sellerName, buyer_name: body.buyer.fullName,
        balance_cents: balance, settlement: body.settlement, seller_status: body.settlement === 'kept_by_seller' && balance !== 0 ? 'open' : null,
        note: body.note || null, created_by: a.user.id,
      }).returning('id').executeTakeFirstOrThrow();

      // the seller's balance at the transfer date
      let paymentId: string | null = null;
      let entryId: string | null = null;
      if (balance > 0 && body.settlement === 'paid_at_sale') {
        const p = await recordPayment(trx, {
          tenantId: a.tenantId, propertyId: pid, unitId: uid, amountCents: balance, paidOn: body.transferDate, method: body.payment?.method ?? 'bank_transfer',
          reference: body.payment?.reference || `Vente / sale — ${sellerName}`, userId: a.user.id,
        });
        paymentId = p.id;
      } else if (balance !== 0 && (body.settlement === 'kept_by_seller' || (body.settlement === 'paid_at_sale' && balance < 0))) {
        // moved out of the unit's account: the debt (or credit) is followed up with the seller, not the buyer
        const e = await trx.insertInto('ledger_entries').values({
          tenant_id: a.tenantId, property_id: pid, unit_id: uid, entry_date: body.transferDate, kind: 'adjustment',
          description: balance > 0
            ? `Solde dû par le vendeur (${sellerName}) sorti du compte / Seller's debt moved out of the account`
            : body.settlement === 'paid_at_sale'
              ? `Crédit du vendeur (${sellerName}) remboursé à la vente / Seller's credit refunded at sale`
              : `Crédit du vendeur (${sellerName}) sorti du compte / Seller's credit moved out of the account`,
          amount_cents: -balance, transfer_id: t.id, created_by: a.user.id,
        }).returning('id').executeTakeFirstOrThrow();
        entryId = e.id;
        await reallocateAccount(trx, a.tenantId, uid);
      }
      if (paymentId || entryId) await trx.updateTable('ownership_transfers').set({ payment_id: paymentId, ledger_entry_id: entryId }).where('id', '=', t.id).execute();

      // residents: the seller leaves (portal access removed), the buyer becomes the unit's resident
      let buyerResidentId: string | null = null;
      if (body.replaceResident) {
        if (current) {
          if (current.user_id) await unlinkLogin(trx, a.tenantId, current.id, current.user_id);
          await trx.updateTable('unit_residents').set({ status: 'former', ended_at: new Date(`${body.transferDate}T12:00:00Z`), invite_token_hash: null }).where('id', '=', current.id).execute();
        }
        const b = body.buyer;
        const r = await trx.insertInto('unit_residents').values({
          tenant_id: a.tenantId, property_id: pid, unit_id: uid, full_name: b.fullName, email: b.email ?? null, phone: b.phone || null,
          relation: 'owner', owner_kind: b.ownerKind ?? 'individual', country: b.country || null, language: b.language ?? 'en', postal_address: b.postalAddress || null,
        }).returning('id').executeTakeFirstOrThrow();
        buyerResidentId = r.id;
        await trx.updateTable('ownership_transfers').set({ buyer_resident_id: r.id }).where('id', '=', t.id).execute();
      }

      await audit(trx, {
        action: 'unit.ownership_transferred', tenantId: a.tenantId, userId: a.user.id, entityType: 'unit', entityId: uid, ip: clientIp(req),
        details: { transferId: t.id, date: body.transferDate, seller: sellerName, buyer: body.buyer.fullName, balance, settlement: body.settlement, paymentId, replaceResident: body.replaceResident },
      });
      return { transferId: t.id, balanceCents: balance, paymentId, buyerResidentId };
    });
  });

  app.get('/api/t/properties/:id/transfers', async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      return trx.selectFrom('ownership_transfers as t').innerJoin('units as u', 'u.id', 't.unit_id').leftJoin('payments as p', 'p.id', 't.payment_id')
        .select(['t.id', 't.unit_id', 'u.ref', 't.transfer_date', 't.seller_name', 't.buyer_name', 't.balance_cents', 't.settlement',
          't.seller_status', 't.seller_note', 't.note', 'p.receipt_number', 't.created_at'])
        .where('t.property_id', '=', pid).orderBy('t.transfer_date', 'desc').execute();
    });
  });

  // follow-up of a balance kept by the seller (recovered by the notary / lawyer, or written off)
  app.patch('/api/t/properties/:id/transfers/:tid', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, tid } = parse(z.object({ id, tid: id }), req.params);
    const body = parse(z.object({ sellerStatus: z.enum(['open', 'settled', 'written_off']), sellerNote: z.string().trim().max(400).optional().nullable() }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const t = await trx.selectFrom('ownership_transfers').select(['id', 'seller_status']).where('id', '=', tid).where('property_id', '=', pid).executeTakeFirst();
      if (!t) throw new HttpError(404, 'not_found');
      if (!t.seller_status) throw new HttpError(409, 'transfer_nothing_to_follow');
      await trx.updateTable('ownership_transfers').set({ seller_status: body.sellerStatus, seller_note: body.sellerNote || null }).where('id', '=', tid).execute();
      await audit(trx, { action: 'unit.seller_balance_updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'ownership_transfer', entityId: tid, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });
}
