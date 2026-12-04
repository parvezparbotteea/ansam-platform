import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.js';
import { config } from '../config.js';
import type { Tx } from '../db/pool.js';
import type { MembershipRole } from '../db/types.js';
import { queueEmail } from '../email.js';
import { clientIp, HttpError, parse, requireTenant, tenantTx } from '../http.js';
import { announcementEmail } from '../messages.js';
import { loadProperty } from './properties.js';

const EDITORS: MembershipRole[] = ['manager_admin', 'property_officer'];
const id = z.string().uuid();
export const DOC_CATEGORIES = ['reglement', 'minutes', 'budget', 'accounts', 'insurance', 'contract', 'notice', 'plan', 'other'] as const;
export const MAX_FILE_BYTES = 15 * 1024 * 1024;

const ALLOWED_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain', csv: 'text/csv',
};

/** File type is decided from the extension (never trusted from the browser) and checked against the content. */
export function detectType(fileName: string, buf: Buffer): string {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  const mime = ALLOWED_TYPES[ext];
  if (!mime) throw new HttpError(400, 'file_type_not_allowed');
  const head = buf.subarray(0, 8);
  const starts = (sig: number[]) => sig.every((b, i) => head[i] === b);
  const ok =
    ext === 'pdf' ? starts([0x25, 0x50, 0x44, 0x46]) :
    ext === 'png' ? starts([0x89, 0x50, 0x4e, 0x47]) :
    ext === 'jpg' || ext === 'jpeg' ? starts([0xff, 0xd8, 0xff]) :
    ext === 'webp' ? head.subarray(0, 4).toString() === 'RIFF' :
    ext === 'docx' || ext === 'xlsx' ? starts([0x50, 0x4b, 0x03, 0x04]) :
    ext === 'doc' || ext === 'xls' ? starts([0xd0, 0xcf, 0x11, 0xe0]) :
    true;
  if (!ok) throw new HttpError(400, 'file_content_mismatch');
  return mime;
}

export function safeFileName(name: string) {
  const cleaned = name.replace(/[/\\]/g, '_').replace(/[\u0000-\u001f"]/g, '').trim().slice(0, 150);
  return cleaned || 'file';
}

/** Stream a stored document as an attachment. */
export async function sendDocument(trx: Tx, reply: FastifyReply, documentId: string) {
  const doc = await trx.selectFrom('documents as d').innerJoin('document_blobs as b', 'b.document_id', 'd.id')
    .select(['d.file_name', 'd.mime_type', 'b.content']).where('d.id', '=', documentId).executeTakeFirst();
  if (!doc) throw new HttpError(404, 'not_found');
  const ascii = doc.file_name.replace(/[^\x20-\x7e]/g, '_');
  reply.header('content-type', doc.mime_type);
  reply.header('content-disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(doc.file_name)}`);
  reply.header('x-content-type-options', 'nosniff');
  reply.header('cache-control', 'private, no-store');
  return reply.send(doc.content);
}

export async function documentRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- documents (DOC-01, APP-04)
  app.get('/api/t/properties/:id/documents', async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      return trx.selectFrom('documents as d').leftJoin('users as u', 'u.id', 'd.uploaded_by')
        .select(['d.id', 'd.title', 'd.category', 'd.file_name', 'd.mime_type', 'd.size_bytes', 'd.visibility', 'd.status', 'd.created_at', 'u.full_name as uploaded_by_name'])
        .where('d.property_id', '=', pid).orderBy('d.status').orderBy('d.created_at', 'desc').execute();
    });
  });

  app.post('/api/t/properties/:id/documents', { bodyLimit: 22_000_000 }, async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid } = parse(z.object({ id }), req.params);
    const body = parse(z.object({
      title: z.string().trim().min(2).max(200),
      category: z.enum(DOC_CATEGORIES),
      visibility: z.enum(['staff', 'council', 'residents']),
      fileName: z.string().trim().min(1).max(200),
      fileBase64: z.string().min(4),
    }), req.body);
    const content = Buffer.from(body.fileBase64, 'base64');
    if (content.length === 0) throw new HttpError(400, 'empty_file');
    if (content.length > MAX_FILE_BYTES) throw new HttpError(413, 'file_too_large');
    const fileName = safeFileName(body.fileName);
    const mime = detectType(fileName, content);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const d = await trx.insertInto('documents').values({
        tenant_id: a.tenantId, property_id: pid, title: body.title, category: body.category, visibility: body.visibility,
        file_name: fileName, mime_type: mime, size_bytes: content.length, sha256: createHash('sha256').update(content).digest('hex'),
        uploaded_by: a.user.id,
      }).returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('document_blobs').values({ document_id: d.id, tenant_id: a.tenantId, content }).execute();
      await audit(trx, { action: 'document.uploaded', tenantId: a.tenantId, userId: a.user.id, entityType: 'document', entityId: d.id, ip: clientIp(req), details: { title: body.title, fileName, visibility: body.visibility, size: content.length } });
      return d;
    });
  });

  app.patch('/api/t/properties/:id/documents/:did', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, did } = parse(z.object({ id, did: id }), req.params);
    const body = parse(z.object({
      title: z.string().trim().min(2).max(200).optional(), category: z.enum(DOC_CATEGORIES).optional(),
      visibility: z.enum(['staff', 'council', 'residents']).optional(), status: z.enum(['active', 'archived']).optional(),
    }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const r = await trx.updateTable('documents').set(body).where('id', '=', did).where('property_id', '=', pid).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw new HttpError(404, 'not_found');
      await audit(trx, { action: 'document.updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'document', entityId: did, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  app.get('/api/t/properties/:id/documents/:did/download', async (req, reply) => {
    const a = requireTenant(req);
    const { id: pid, did } = parse(z.object({ id, did: id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const d = await trx.selectFrom('documents').select('id').where('id', '=', did).where('property_id', '=', pid).executeTakeFirst();
      if (!d) throw new HttpError(404, 'not_found');
      return sendDocument(trx, reply, did);
    });
  });

  // ---------------------------------------------------------------- announcements (COM-01)
  app.get('/api/t/properties/:id/announcements', async (req) => {
    const a = requireTenant(req);
    const { id: pid } = parse(z.object({ id }), req.params);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      return trx.selectFrom('announcements as n').leftJoin('users as u', 'u.id', 'n.created_by')
        .select(['n.id', 'n.title', 'n.body', 'n.send_email', 'n.emailed_count', 'n.status', 'n.published_at', 'u.full_name as author'])
        .where('n.property_id', '=', pid).orderBy('n.published_at', 'desc').limit(200).execute();
    });
  });

  app.post('/api/t/properties/:id/announcements', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid } = parse(z.object({ id }), req.params);
    const body = parse(z.object({ title: z.string().trim().min(2).max(160), body: z.string().trim().min(2).max(8000), sendEmail: z.boolean().default(true) }), req.body);
    return tenantTx(a, async (trx) => {
      const property = await loadProperty(trx, a.membership, pid);
      const n = await trx.insertInto('announcements').values({
        tenant_id: a.tenantId, property_id: pid, title: body.title, body: body.body, send_email: body.sendEmail, created_by: a.user.id,
      }).returning('id').executeTakeFirstOrThrow();
      let emailed = 0;
      if (body.sendEmail) {
        const recipients = await trx.selectFrom('unit_residents as r').innerJoin('units as u', 'u.id', 'r.unit_id')
          .select(['r.email', 'r.full_name', 'r.language'])
          .where('r.property_id', '=', pid).where('r.status', '=', 'active').where('u.status', '=', 'active').where('r.email', 'is not', null)
          .execute();
        // one email per address, even if the person has several units
        const seen = new Set<string>();
        for (const r of recipients) {
          const key = r.email!.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          const mail = announcementEmail(r.language, { name: r.full_name, propertyName: property.name, title: body.title, body: body.body, url: `${config.APP_ORIGIN}/r` });
          await queueEmail(trx, { tenantId: a.tenantId, to: r.email!, kind: 'announcement', entityType: 'announcement', entityId: n.id, ...mail });
          emailed++;
        }
        await trx.updateTable('announcements').set({ emailed_count: emailed }).where('id', '=', n.id).execute();
      }
      await audit(trx, { action: 'announcement.published', tenantId: a.tenantId, userId: a.user.id, entityType: 'announcement', entityId: n.id, ip: clientIp(req), details: { title: body.title, emailed } });
      return { id: n.id, emailed };
    });
  });

  app.patch('/api/t/properties/:id/announcements/:nid', async (req) => {
    const a = requireTenant(req, EDITORS);
    const { id: pid, nid } = parse(z.object({ id, nid: id }), req.params);
    const body = parse(z.object({ status: z.enum(['published', 'archived']) }), req.body);
    return tenantTx(a, async (trx) => {
      await loadProperty(trx, a.membership, pid);
      const r = await trx.updateTable('announcements').set({ status: body.status }).where('id', '=', nid).where('property_id', '=', pid).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw new HttpError(404, 'not_found');
      await audit(trx, { action: 'announcement.updated', tenantId: a.tenantId, userId: a.user.id, entityType: 'announcement', entityId: nid, ip: clientIp(req), details: body });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- email delivery log (per property manager)
  app.get('/api/t/emails', async (req) => {
    const a = requireTenant(req, ['manager_admin']);
    return tenantTx(a, (trx) => trx.selectFrom('email_outbox')
      .select(['id', 'to_email', 'subject', 'kind', 'status', 'attempts', 'last_error', 'created_at', 'sent_at'])
      .orderBy('created_at', 'desc').limit(300).execute());
  });
}
