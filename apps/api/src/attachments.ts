import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Tx } from './db/pool.js';
import { HttpError } from './http.js';
import { detectType, safeFileName } from './routes/documents.js';

export const fileInput = z.object({ fileName: z.string().trim().min(1).max(200), fileBase64: z.string().min(4) });
const PHOTO_OR_PDF = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

/** Store a small upload (photo of an incident, proof of payment). Max 5 MB, images or PDF only. */
export async function saveAttachment(trx: Tx, tenantId: string, userId: string, f: z.infer<typeof fileInput>) {
  const content = Buffer.from(f.fileBase64, 'base64');
  if (!content.length) throw new HttpError(400, 'empty_file');
  if (content.length > 5 * 1024 * 1024) throw new HttpError(413, 'file_too_large');
  const fileName = safeFileName(f.fileName);
  const mime = detectType(fileName, content);
  if (!PHOTO_OR_PDF.includes(mime)) throw new HttpError(400, 'file_type_not_allowed');
  const a = await trx.insertInto('attachments').values({ tenant_id: tenantId, file_name: fileName, mime_type: mime, size_bytes: content.length, content, uploaded_by: userId })
    .returning('id').executeTakeFirstOrThrow();
  return a.id;
}

export async function sendAttachment(trx: Tx, reply: FastifyReply, id: string) {
  const a = await trx.selectFrom('attachments').select(['file_name', 'mime_type', 'content']).where('id', '=', id).executeTakeFirst();
  if (!a) throw new HttpError(404, 'not_found');
  reply.header('content-type', a.mime_type);
  reply.header('content-disposition', `inline; filename="${a.file_name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"`);
  reply.header('x-content-type-options', 'nosniff');
  reply.header('cache-control', 'private, no-store');
  return reply.send(a.content);
}
