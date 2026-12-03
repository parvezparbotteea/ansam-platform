import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Tx } from '../db/pool.js';
import { HttpError, parse, requireReady, tenantTx } from '../http.js';
import { noticePdf, statement } from '../finance/service.js';
import { sendDocument } from './documents.js';
import { lastTransfer } from './transfers.js';
import { sendPdf } from './finance.js';

/**
 * Residents' portal (/api/r). A resident only ever sees the units linked to their own login
 * and the shared information (documents marked "residents", announcements) of those units' properties.
 */

function requireResident(req: FastifyRequest) {
  const a = requireReady(req);
  if (!a.tenantId || !a.membership) throw new HttpError(403, 'no_tenant_selected');
  return a as typeof a & { tenantId: string };
}

async function myUnits(trx: Tx, userId: string) {
  const units = await trx.selectFrom('unit_residents as r')
    .innerJoin('units as u', 'u.id', 'r.unit_id')
    .innerJoin('properties as p', 'p.id', 'r.property_id')
    .leftJoin('buildings as b', 'b.id', 'u.building_id')
    .select(['r.id as resident_id', 'u.id as unit_id', 'u.ref', 'u.unit_type', 'u.floor', 'b.name as building_name',
      'p.id as property_id', 'p.name as property_name', 'p.address as property_address', 'r.relation'])
    .where('r.user_id', '=', userId).where('r.status', '=', 'active').where('u.status', '=', 'active').where('p.status', '=', 'active')
    .orderBy('p.name').orderBy('u.ref').execute();
  if (!units.length) throw new HttpError(403, 'no_units');
  return units;
}

export async function residentPortalRoutes(app: FastifyInstance) {
  app.get('/api/r/home', async (req) => {
    const a = requireResident(req);
    return tenantTx(a, async (trx) => {
      const units = await myUnits(trx, a.user.id);
      const propertyIds = [...new Set(units.map((u) => u.property_id))];
      const announcements = await trx.selectFrom('announcements').select(['id', 'property_id', 'title', 'body', 'published_at'])
        .where('property_id', 'in', propertyIds).where('status', '=', 'published').orderBy('published_at', 'desc').limit(5).execute();
      const documents = await trx.selectFrom('documents').select(['id', 'property_id', 'title', 'category', 'created_at'])
        .where('property_id', 'in', propertyIds).where('visibility', '=', 'residents').where('status', '=', 'active')
        .orderBy('created_at', 'desc').limit(5).execute();
      const manager = await trx.selectFrom('tenants').select(['name', 'email', 'phone']).where('id', '=', a.tenantId).executeTakeFirstOrThrow();
      return { units, announcements, documents, manager };
    });
  });

  app.get('/api/r/announcements', async (req) => {
    const a = requireResident(req);
    return tenantTx(a, async (trx) => {
      const propertyIds = [...new Set((await myUnits(trx, a.user.id)).map((u) => u.property_id))];
      return trx.selectFrom('announcements as n').innerJoin('properties as p', 'p.id', 'n.property_id')
        .select(['n.id', 'n.title', 'n.body', 'n.published_at', 'p.name as property_name'])
        .where('n.property_id', 'in', propertyIds).where('n.status', '=', 'published').orderBy('n.published_at', 'desc').limit(100).execute();
    });
  });

  app.get('/api/r/documents', async (req) => {
    const a = requireResident(req);
    return tenantTx(a, async (trx) => {
      const propertyIds = [...new Set((await myUnits(trx, a.user.id)).map((u) => u.property_id))];
      return trx.selectFrom('documents as d').innerJoin('properties as p', 'p.id', 'd.property_id')
        .select(['d.id', 'd.title', 'd.category', 'd.file_name', 'd.size_bytes', 'd.created_at', 'p.name as property_name'])
        .where('d.property_id', 'in', propertyIds).where('d.visibility', '=', 'residents').where('d.status', '=', 'active')
        .orderBy('d.created_at', 'desc').execute();
    });
  });

  app.get('/api/r/documents/:did/download', async (req, reply) => {
    const a = requireResident(req);
    const { did } = parse(z.object({ did: z.string().uuid() }), req.params);
    return tenantTx(a, async (trx) => {
      const propertyIds = [...new Set((await myUnits(trx, a.user.id)).map((u) => u.property_id))];
      const d = await trx.selectFrom('documents').select('id').where('id', '=', did).where('property_id', 'in', propertyIds)
        .where('visibility', '=', 'residents').where('status', '=', 'active').executeTakeFirst();
      if (!d) throw new HttpError(404, 'not_found');
      return sendDocument(trx, reply, did);
    });
  });

  // account statement per unit, open notices (APP-02, APP-05)
  app.get('/api/r/account', async (req) => {
    const a = requireResident(req);
    return tenantTx(a, async (trx) => {
      const units = await myUnits(trx, a.user.id);
      const out = [];
      for (const u of units) {
        // after a sale, the new owner sees the account from the transfer date, with the balance brought forward
        const transfer = await lastTransfer(trx, u.unit_id);
        const all = await statement(trx, u.unit_id);
        let entries = all;
        if (transfer) {
          const before = all.filter((e) => e.entry_date <= transfer.transfer_date);
          const carried = before.length ? before[before.length - 1]!.balance_cents : 0;
          entries = [
            { id: '0', entry_date: transfer.transfer_date, kind: 'opening', component: null, description: 'Solde reporté / Balance brought forward', amount_cents: carried, notice_id: null, payment_reference: null, balance_cents: carried },
            ...all.filter((e) => e.entry_date > transfer.transfer_date),
          ];
        }
        let nq = trx.selectFrom('call_notices as n').innerJoin('calls as c', 'c.id', 'n.call_id')
          .select(['n.id', 'n.amount_cents', 'n.payment_reference', 'c.title', 'c.due_date', 'c.number'])
          .where('n.unit_id', '=', u.unit_id).where('c.status', '=', 'issued');
        if (transfer && transfer.settlement !== 'to_buyer') nq = nq.where('c.due_date', '>', transfer.transfer_date);
        const notices = await nq.orderBy('c.number', 'desc').limit(24).execute();
        const property = await trx.selectFrom('properties').select(['bank_name', 'bank_account_name', 'bank_account_number', 'juice_number'])
          .where('id', '=', u.property_id).executeTakeFirstOrThrow();
        out.push({
          unitId: u.unit_id, ref: u.ref, propertyName: u.property_name,
          balanceCents: entries.length ? entries[entries.length - 1]!.balance_cents : 0,
          entries: entries.reverse(), notices, payTo: property,
        });
      }
      return out;
    });
  });

  app.get('/api/r/notices/:nid/pdf', async (req, reply) => {
    const a = requireResident(req);
    const { nid } = parse(z.object({ nid: z.string().uuid() }), req.params);
    return tenantTx(a, async (trx) => {
      const unitIds = (await myUnits(trx, a.user.id)).map((u) => u.unit_id);
      const n = await trx.selectFrom('call_notices as n').innerJoin('calls as c', 'c.id', 'n.call_id')
        .select(['n.id', 'n.payment_reference']).where('n.id', '=', nid).where('n.unit_id', 'in', unitIds).where('c.status', '=', 'issued').executeTakeFirst();
      if (!n) throw new HttpError(404, 'not_found');
      const lang = (await trx.selectFrom('users').select('locale').where('id', '=', a.user.id).executeTakeFirstOrThrow()).locale;
      return sendPdf(reply, await noticePdf(trx, nid, lang), `${n.payment_reference}.pdf`);
    });
  });

  app.get('/api/r/profile', async (req) => {
    const a = requireResident(req);
    return tenantTx(a, async (trx) => {
      await myUnits(trx, a.user.id);
      const r = await trx.selectFrom('unit_residents').select(['full_name', 'email', 'phone', 'language', 'country', 'postal_address'])
        .where('user_id', '=', a.user.id).where('status', '=', 'active').executeTakeFirstOrThrow();
      return r;
    });
  });

  app.patch('/api/r/profile', async (req) => {
    const a = requireResident(req);
    const body = parse(z.object({
      phone: z.string().trim().max(40).nullable().optional(),
      language: z.enum(['en', 'fr']).optional(),
      country: z.string().trim().max(80).nullable().optional(),
      postalAddress: z.string().trim().max(400).nullable().optional(),
    }), req.body);
    return tenantTx(a, async (trx) => {
      await myUnits(trx, a.user.id);
      await trx.updateTable('unit_residents').set({
        ...(body.phone !== undefined ? { phone: body.phone || null } : {}),
        ...(body.language ? { language: body.language } : {}),
        ...(body.country !== undefined ? { country: body.country || null } : {}),
        ...(body.postalAddress !== undefined ? { postal_address: body.postalAddress || null } : {}),
      }).where('user_id', '=', a.user.id).where('status', '=', 'active').execute();
      if (body.language) await trx.updateTable('users').set({ locale: body.language }).where('id', '=', a.user.id).execute();
      return { ok: true };
    });
  });
}
