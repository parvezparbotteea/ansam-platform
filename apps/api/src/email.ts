import { sql } from 'kysely';
import { config } from './config.js';
import { getDb, type Tx } from './db/pool.js';

/**
 * Emails are written to the email_outbox table inside the business transaction
 * (so nothing is sent if the transaction fails), then a background loop sends them
 * through Brevo. The outbox is also the delivery log (who, what, when, provider id).
 */

export interface OutboundEmail {
  tenantId: string | null;
  to: string;
  subject: string;
  html: string;
  text: string;
  kind: string;
  entityType?: string;
  entityId?: string;
}

export async function queueEmail(trx: Tx, e: OutboundEmail) {
  await trx.insertInto('email_outbox').values({
    tenant_id: e.tenantId, to_email: e.to, subject: e.subject, html_body: e.html, text_body: e.text,
    kind: e.kind, entity_type: e.entityType ?? null, entity_id: e.entityId ?? null,
  }).execute();
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Simple branded layout. Paragraphs are plain text (escaped); one optional button. */
export function layout(opts: { heading: string; paragraphs: string[]; button?: { label: string; url: string }; footer: string }) {
  const paras = opts.paragraphs.map((p) => `<p style="margin:0 0 14px;line-height:1.5">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
  const button = opts.button
    ? `<p style="margin:22px 0"><a href="${escapeHtml(opts.button.url)}" style="background:#0b6e4f;color:#fff;padding:12px 22px;border-radius:6px;text-decoration:none;font-weight:600">${escapeHtml(opts.button.label)}</a></p>`
    : '';
  const html = `<!doctype html><html><body style="margin:0;background:#f4f6f5;font-family:Segoe UI,Arial,sans-serif;color:#1f2933">
<div style="max-width:560px;margin:24px auto;background:#fff;border-radius:8px;padding:28px;border:1px solid #e3e8e6">
<div style="font-size:20px;font-weight:700;color:#0b6e4f;margin-bottom:18px">${escapeHtml(config.APP_NAME)}</div>
<h2 style="font-size:18px;margin:0 0 16px">${escapeHtml(opts.heading)}</h2>${paras}${button}
<p style="font-size:12px;color:#7b8794;margin-top:28px">${escapeHtml(opts.footer)}</p></div></body></html>`;
  const text = [opts.heading, '', ...opts.paragraphs, ...(opts.button ? ['', `${opts.button.label}: ${opts.button.url}`] : []), '', opts.footer].join('\n');
  return { html, text };
}

async function sendViaBrevo(to: string, subject: string, html: string, text: string): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'api-key': config.BREVO_API_KEY! },
    body: JSON.stringify({
      sender: { email: config.EMAIL_FROM, name: config.EMAIL_FROM_NAME ?? config.APP_NAME },
      to: [{ email: to }], subject, htmlContent: html, textContent: text,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.text();
  if (!res.ok) return { ok: false, error: `${res.status} ${body.slice(0, 300)}` };
  try {
    return { ok: true, messageId: (JSON.parse(body) as { messageId?: string }).messageId };
  } catch {
    return { ok: true };
  }
}

/** example.com/.org/.net and the .example, .test, .invalid, .localhost top-level domains are reserved for tests. */
export function isReservedAddress(email: string) {
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  return /(^|\.)example\.(com|org|net)$/.test(domain) || /\.(example|test|invalid|localhost)$/.test(domain);
}

/** Send up to `limit` pending emails. Returns how many were processed. */
export async function processOutbox(limit = 20, log: (m: string) => void = console.log): Promise<number> {
  const db = getDb();
  const batch = await sql<{ id: string; to_email: string; subject: string; html_body: string; text_body: string }>`
    select id, to_email, subject, html_body, text_body from outbox_claim(${limit})`.execute(db);
  for (const e of batch.rows) {
    let status: 'sent' | 'failed' | 'skipped';
    let error: string | null = null;
    let messageId: string | null = null;
    if (isReservedAddress(e.to_email)) {
      // demo and test data use reserved domains (RFC 2606): never send, so bounces do not harm the sender reputation
      status = 'skipped';
      error = 'reserved test address (example/test domain): not sent';
    } else if (!config.BREVO_API_KEY || !config.EMAIL_FROM) {
      status = 'skipped';
      error = 'email not configured (BREVO_API_KEY / EMAIL_FROM)';
      log(`[email not sent - not configured] to=${e.to_email} subject="${e.subject}"\n${e.text_body}`);
    } else {
      try {
        const r = await sendViaBrevo(e.to_email, e.subject, e.html_body, e.text_body);
        status = r.ok ? 'sent' : 'failed';
        error = r.error ?? null;
        messageId = r.messageId ?? null;
      } catch (err) {
        status = 'failed';
        error = (err as Error).message;
      }
      if (status === 'failed') log(`[email failed] to=${e.to_email}: ${error}`);
    }
    await sql`select outbox_mark(${e.id}::uuid, ${status}, ${error}, ${messageId})`.execute(db);
  }
  return batch.rows.length;
}

let timer: NodeJS.Timeout | null = null;
export function startOutboxLoop(intervalMs = 10_000) {
  if (timer) return;
  let running = false;
  timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      while ((await processOutbox()) > 0) { /* drain */ }
    } catch (err) {
      console.error('[email] outbox loop error', err);
    } finally {
      running = false;
    }
  }, intervalMs);
}

export function stopOutboxLoop() {
  if (timer) clearInterval(timer);
  timer = null;
}
