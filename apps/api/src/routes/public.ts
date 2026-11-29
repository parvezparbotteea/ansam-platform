import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../audit.js';
import { config } from '../config.js';
import { getDb, withScope } from '../db/pool.js';
import { clientIp, HttpError, parse, setSessionCookie } from '../http.js';
import { hashPassword, passwordProblem, randomToken, sha256, verifyPassword } from '../security/crypto.js';

interface Invitation {
  resident_id: string; tenant_id: string; tenant_name: string; property_name: string; unit_ref: string;
  full_name: string; email: string; language: 'en' | 'fr'; expired: boolean; user_exists: boolean;
}

async function lookup(token: string): Promise<Invitation> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new HttpError(404, 'invitation_not_found');
  const r = await sql<Invitation>`select * from invitation_lookup(${sha256(token)})`.execute(getDb());
  const inv = r.rows[0];
  if (!inv) throw new HttpError(404, 'invitation_not_found');
  if (inv.expired) throw new HttpError(410, 'invitation_expired');
  return inv;
}

async function setupUser(token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new HttpError(404, 'setup_link_invalid');
  const u = await getDb().selectFrom('users').select(['id', 'email', 'full_name', 'status', 'setup_expires_at'])
    .where('setup_token_hash', '=', sha256(token)).executeTakeFirst();
  if (!u || u.status !== 'active') throw new HttpError(404, 'setup_link_invalid');
  if (!u.setup_expires_at || u.setup_expires_at < new Date()) throw new HttpError(410, 'setup_link_expired');
  return u;
}

export async function publicRoutes(app: FastifyInstance) {
  const limit = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

  // ---------------------------------------------------------------- staff: choose your password from the emailed link
  app.get('/api/public/setup/:token', limit, async (req) => {
    const { token } = parse(z.object({ token: z.string() }), req.params);
    const u = await setupUser(token);
    return { email: u.email, fullName: u.full_name };
  });

  app.post('/api/public/setup/:token', limit, async (req, reply) => {
    const { token } = parse(z.object({ token: z.string() }), req.params);
    const { password } = parse(z.object({ password: z.string().max(200) }), req.body);
    const problem = passwordProblem(password);
    if (problem) throw new HttpError(400, problem);
    const u = await setupUser(token);
    const sessionToken = randomToken();
    const ip = clientIp(req);
    await withScope({ userId: u.id }, async (trx) => {
      const r = await trx.updateTable('users').set({
        password_hash: await hashPassword(password), must_change_password: false, setup_token_hash: null, setup_expires_at: null,
        failed_logins: 0, locked_until: null,
      }).where('id', '=', u.id).where('setup_token_hash', '=', sha256(token)).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw new HttpError(404, 'setup_link_invalid');
      const first = await trx.selectFrom('memberships as m').innerJoin('tenants as t', 't.id', 'm.tenant_id').select('m.tenant_id')
        .where('m.user_id', '=', u.id).where('m.status', '=', 'active').where('t.status', '=', 'active').orderBy('t.name').executeTakeFirst();
      await trx.insertInto('sessions').values({
        token_hash: sha256(sessionToken), user_id: u.id, tenant_id: first?.tenant_id ?? null, ip,
        user_agent: String(req.headers['user-agent'] ?? '').slice(0, 300), expires_at: new Date(Date.now() + config.SESSION_HOURS * 3600_000),
      }).execute();
      await audit(trx, { action: 'auth.password_set_from_link', userId: u.id, ip });
    });
    setSessionCookie(reply, sessionToken);
    return { ok: true };
  });

  app.get('/api/public/invitations/:token', limit, async (req) => {
    const { token } = parse(z.object({ token: z.string() }), req.params);
    const inv = await lookup(token);
    return {
      fullName: inv.full_name, email: inv.email, managerName: inv.tenant_name, propertyName: inv.property_name,
      unitRef: inv.unit_ref, language: inv.language, existingAccount: inv.user_exists,
    };
  });

  /**
   * Resident self-registration from the invitation link.
   * - New email: creates the login with the chosen password.
   * - Email that already has a login (e.g. owner of another unit): the existing password is required.
   * Residents do not need 2FA; the session starts immediately.
   */
  app.post('/api/public/invitations/:token/accept', limit, async (req, reply) => {
    const { token } = parse(z.object({ token: z.string() }), req.params);
    const body = parse(z.object({
      fullName: z.string().trim().min(2).max(160),
      phone: z.string().trim().max(40).optional().nullable(),
      password: z.string().min(1).max(200),
      language: z.enum(['en', 'fr']).default('en'),
      acceptTerms: z.literal(true),
    }), req.body);
    const inv = await lookup(token);
    const ip = clientIp(req);
    const db = getDb();

    let userId: string;
    const existing = await db.selectFrom('users').select(['id', 'password_hash', 'status']).where('email', '=', inv.email).executeTakeFirst();
    if (existing) {
      if (existing.status !== 'active' || !(await verifyPassword(existing.password_hash, body.password))) {
        throw new HttpError(401, 'invalid_credentials');
      }
      userId = existing.id;
    } else {
      const problem = passwordProblem(body.password);
      if (problem) throw new HttpError(400, problem);
      const u = await db.insertInto('users').values({
        email: inv.email, full_name: body.fullName, phone: body.phone || null, password_hash: await hashPassword(body.password), locale: body.language,
      }).returning('id').executeTakeFirstOrThrow();
      userId = u.id;
    }

    const sessionToken = randomToken();
    await withScope({ tenantId: inv.tenant_id, userId }, async (trx) => {
      // the invitation can be used once: re-check inside the transaction
      const r = await trx.selectFrom('unit_residents').select(['id', 'user_id']).where('id', '=', inv.resident_id)
        .where('invite_token_hash', '=', sha256(token)).where('status', '=', 'active').forUpdate().executeTakeFirst();
      if (!r || r.user_id) throw new HttpError(404, 'invitation_not_found');
      await trx.updateTable('unit_residents').set({
        user_id: userId, registered_at: new Date(), invite_token_hash: null, full_name: body.fullName,
        ...(body.phone ? { phone: body.phone } : {}), language: body.language,
      }).where('id', '=', r.id).execute();

      const m = await trx.selectFrom('memberships').select(['id', 'role', 'status']).where('tenant_id', '=', inv.tenant_id).where('user_id', '=', userId).executeTakeFirst();
      if (!m) {
        await trx.insertInto('memberships').values({ tenant_id: inv.tenant_id, user_id: userId, role: 'resident' }).execute();
      } else if (m.role === 'resident' && m.status !== 'active') {
        await trx.updateTable('memberships').set({ status: 'active' }).where('id', '=', m.id).execute();
      }
      await trx.insertInto('sessions').values({
        token_hash: sha256(sessionToken), user_id: userId, tenant_id: inv.tenant_id, ip,
        user_agent: String(req.headers['user-agent'] ?? '').slice(0, 300),
        expires_at: new Date(Date.now() + config.SESSION_HOURS * 3600_000),
      }).execute();
      await audit(trx, { action: 'resident.registered', tenantId: inv.tenant_id, userId, entityType: 'resident', entityId: inv.resident_id, ip, details: { existingLogin: !!existing } });
    });
    setSessionCookie(reply, sessionToken);
    return { ok: true };
  });
}
