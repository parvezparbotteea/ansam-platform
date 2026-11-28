import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import { audit } from '../audit.js';
import { config } from '../config.js';
import { getDb, withScope } from '../db/pool.js';
import {
  authStage, clientIp, HttpError, parse, requireLogin, requireReady, SESSION_COOKIE, setSessionCookie,
} from '../http.js';
import {
  decrypt, encrypt, hashPassword, passwordProblem, randomToken, sha256, totp, verifyPassword,
} from '../security/crypto.js';

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

function meResponse(req: Parameters<typeof requireLogin>[0]) {
  const a = requireLogin(req);
  return {
    stage: authStage(a),
    user: {
      id: a.user.id, email: a.user.email, fullName: a.user.fullName, locale: a.user.locale,
      isOperator: a.user.isOperator,
    },
    tenantId: a.tenantId,
    role: a.membership?.role ?? null,
    memberships: a.memberships.map((m) => ({ tenantId: m.tenantId, tenantName: m.tenantName, role: m.role })),
  };
}

export async function authRoutes(app: FastifyInstance) {
  app.post('/api/auth/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = parse(z.object({ email: z.string().email(), password: z.string().min(1).max(200) }), req.body);
    const db = getDb();
    const user = await db.selectFrom('users').selectAll().where('email', '=', body.email.trim()).executeTakeFirst();
    const ip = clientIp(req);

    if (user?.locked_until && user.locked_until > new Date()) {
      throw new HttpError(423, 'account_locked', { minutes: LOCK_MINUTES });
    }
    const ok = user && user.status === 'active' && (await verifyPassword(user.password_hash, body.password));
    if (!ok) {
      if (user) {
        const failed = user.failed_logins + 1;
        await withScope({ userId: user.id }, async (trx) => {
          await trx.updateTable('users').set({
            failed_logins: failed,
            locked_until: failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null,
          }).where('id', '=', user.id).execute();
          await audit(trx, { action: 'auth.login_failed', userId: user.id, ip, details: { failed } });
        });
      }
      throw new HttpError(401, 'invalid_credentials');
    }

    const token = randomToken();
    await withScope({ userId: user.id }, async (trx) => {
      // Default tenant = first active membership.
      const first = await trx.selectFrom('memberships as m').innerJoin('tenants as t', 't.id', 'm.tenant_id')
        .select('m.tenant_id').where('m.user_id', '=', user.id).where('m.status', '=', 'active')
        .where('t.status', '=', 'active').orderBy('t.name').executeTakeFirst();
      await trx.insertInto('sessions').values({
        token_hash: sha256(token),
        user_id: user.id,
        tenant_id: first?.tenant_id ?? null,
        ip,
        user_agent: String(req.headers['user-agent'] ?? '').slice(0, 300),
        expires_at: new Date(Date.now() + config.SESSION_HOURS * 3600_000),
      }).execute();
      await trx.updateTable('users').set({ failed_logins: 0, locked_until: null, last_login_at: new Date() })
        .where('id', '=', user.id).execute();
      await audit(trx, { action: 'auth.login', userId: user.id, ip });
    });
    setSessionCookie(reply, token);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await getDb().deleteFrom('sessions').where('token_hash', '=', sha256(token)).execute();
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => meResponse(req));

  // ----- two-factor authentication (TOTP, e.g. Google/Microsoft Authenticator)
  app.post('/api/auth/mfa/setup', async (req) => {
    const a = requireLogin(req);
    if (a.user.totpEnabled) throw new HttpError(409, 'mfa_already_enabled');
    const secret = totp.newSecret();
    await getDb().updateTable('users').set({ totp_pending_enc: encrypt(secret) }).where('id', '=', a.user.id).execute();
    const uri = totp.uri(a.user.email, secret);
    return { secret, otpauthUrl: uri, qrDataUrl: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) };
  });

  app.post('/api/auth/mfa/enable', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const a = requireLogin(req);
    const { code } = parse(z.object({ code: z.string().min(6).max(8) }), req.body);
    const db = getDb();
    const u = await db.selectFrom('users').select(['totp_pending_enc', 'totp_enabled']).where('id', '=', a.user.id).executeTakeFirstOrThrow();
    if (u.totp_enabled) throw new HttpError(409, 'mfa_already_enabled');
    if (!u.totp_pending_enc) throw new HttpError(400, 'mfa_setup_first');
    if (!totp.verify(decrypt(u.totp_pending_enc), code)) throw new HttpError(400, 'invalid_code');
    await withScope({ userId: a.user.id }, async (trx) => {
      await trx.updateTable('users').set({ totp_secret_enc: u.totp_pending_enc, totp_pending_enc: null, totp_enabled: true })
        .where('id', '=', a.user.id).execute();
      await trx.updateTable('sessions').set({ mfa_passed: true }).where('id', '=', a.sessionId).execute();
      await audit(trx, { action: 'auth.mfa_enabled', userId: a.user.id, ip: clientIp(req) });
    });
    return { ok: true };
  });

  app.post('/api/auth/mfa/verify', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const a = requireLogin(req);
    const { code } = parse(z.object({ code: z.string().min(6).max(8) }), req.body);
    const u = await getDb().selectFrom('users').select(['totp_secret_enc']).where('id', '=', a.user.id).executeTakeFirstOrThrow();
    if (!u.totp_secret_enc) throw new HttpError(400, 'mfa_setup_first');
    const valid = totp.verify(decrypt(u.totp_secret_enc), code);
    await withScope({ userId: a.user.id }, async (trx) => {
      if (valid) await trx.updateTable('sessions').set({ mfa_passed: true }).where('id', '=', a.sessionId).execute();
      await audit(trx, { action: valid ? 'auth.mfa_passed' : 'auth.mfa_failed', userId: a.user.id, ip: clientIp(req) });
    });
    if (!valid) throw new HttpError(400, 'invalid_code');
    return { ok: true };
  });

  // ----- password change (also the forced change after a temporary password)
  app.post('/api/auth/password', async (req) => {
    const a = requireLogin(req);
    if (a.mfaRequired && !a.mfaPassed) throw new HttpError(401, 'mfa_required');
    const body = parse(z.object({ currentPassword: z.string().min(1), newPassword: z.string().max(200) }), req.body);
    const problem = passwordProblem(body.newPassword);
    if (problem) throw new HttpError(400, problem);
    if (body.newPassword === body.currentPassword) throw new HttpError(400, 'password_must_differ');
    const u = await getDb().selectFrom('users').select('password_hash').where('id', '=', a.user.id).executeTakeFirstOrThrow();
    if (!(await verifyPassword(u.password_hash, body.currentPassword))) throw new HttpError(400, 'wrong_current_password');
    const hash = await hashPassword(body.newPassword);
    await withScope({ userId: a.user.id }, async (trx) => {
      await trx.updateTable('users').set({ password_hash: hash, must_change_password: false }).where('id', '=', a.user.id).execute();
      // sign out every other session of this user
      await trx.deleteFrom('sessions').where('user_id', '=', a.user.id).where('id', '<>', a.sessionId).execute();
      await audit(trx, { action: 'auth.password_changed', userId: a.user.id, ip: clientIp(req) });
    });
    return { ok: true };
  });

  app.post('/api/auth/tenant', async (req) => {
    const a = requireReady(req);
    const { tenantId } = parse(z.object({ tenantId: z.string().uuid() }), req.body);
    if (!a.memberships.some((m) => m.tenantId === tenantId)) throw new HttpError(403, 'not_a_member');
    await getDb().updateTable('sessions').set({ tenant_id: tenantId }).where('id', '=', a.sessionId).execute();
    return { ok: true };
  });

  app.patch('/api/auth/profile', async (req) => {
    const a = requireReady(req);
    const body = parse(z.object({
      fullName: z.string().trim().min(2).max(120).optional(),
      locale: z.enum(['en', 'fr']).optional(),
    }), req.body);
    await getDb().updateTable('users').set({
      ...(body.fullName ? { full_name: body.fullName } : {}),
      ...(body.locale ? { locale: body.locale } : {}),
    }).where('id', '=', a.user.id).execute();
    return { ok: true };
  });
}
