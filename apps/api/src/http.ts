import type { FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import { ZodError, type ZodTypeAny, type z } from 'zod';
import { config } from './config.js';
import { getDb, withScope, type Tx } from './db/pool.js';
import type { MembershipRole } from './db/types.js';
import { sha256 } from './security/crypto.js';

export class HttpError extends Error {
  constructor(public status: number, public code: string, public extra?: Record<string, unknown>) {
    super(code);
  }
}

export function parse<S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  try {
    return schema.parse(data);
  } catch (err) {
    if (err instanceof ZodError) throw new HttpError(400, 'validation', { issues: err.issues });
    throw err;
  }
}

export const SESSION_COOKIE = 'sid';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  locale: 'en' | 'fr';
  isOperator: boolean;
  totpEnabled: boolean;
  mustChangePassword: boolean;
}

export interface AuthMembership {
  id: string;
  tenantId: string;
  tenantName: string;
  role: MembershipRole;
  allProperties: boolean;
}

export interface AuthContext {
  sessionId: string;
  user: AuthUser;
  mfaPassed: boolean;
  mfaRequired: boolean;
  tenantId: string | null;
  membership: AuthMembership | null;
  memberships: AuthMembership[];
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

/** Load the session from the cookie. Called once per request. */
export async function loadAuth(req: FastifyRequest): Promise<AuthContext | null> {
  const token = req.cookies[SESSION_COOKIE];
  if (!token) return null;
  const db = getDb();
  const row = await db
    .selectFrom('sessions as s')
    .innerJoin('users as u', 'u.id', 's.user_id')
    .select([
      's.id as session_id', 's.tenant_id', 's.mfa_passed', 's.last_seen_at',
      'u.id as user_id', 'u.email', 'u.full_name', 'u.locale', 'u.is_operator', 'u.totp_enabled',
      'u.must_change_password', 'u.status',
    ])
    .where('s.token_hash', '=', sha256(token))
    .where('s.expires_at', '>', new Date())
    .executeTakeFirst();
  if (!row || row.status !== 'active') return null;

  // Sliding expiry, refreshed at most every 5 minutes.
  if (Date.now() - new Date(row.last_seen_at).getTime() > 5 * 60_000) {
    await db.updateTable('sessions')
      .set({ last_seen_at: new Date(), expires_at: new Date(Date.now() + config.SESSION_HOURS * 3600_000) })
      .where('id', '=', row.session_id).execute();
  }

  const memberships = await withScope({ userId: row.user_id }, (trx) =>
    trx.selectFrom('memberships as m')
      .innerJoin('tenants as t', 't.id', 'm.tenant_id')
      .select(['m.id', 'm.tenant_id', 't.name as tenant_name', 'm.role', 'm.all_properties'])
      .where('m.user_id', '=', row.user_id)
      .where('m.status', '=', 'active')
      .where('t.status', '=', 'active')
      .orderBy('t.name')
      .execute());

  const list: AuthMembership[] = memberships.map((m) => ({
    id: m.id, tenantId: m.tenant_id, tenantName: m.tenant_name, role: m.role, allProperties: m.all_properties,
  }));
  const active = list.find((m) => m.tenantId === row.tenant_id) ?? null;
  const mfaRequired = row.is_operator || list.some((m) => m.role !== 'resident');

  return {
    sessionId: row.session_id,
    user: {
      id: row.user_id, email: row.email, fullName: row.full_name, locale: row.locale,
      isOperator: row.is_operator, totpEnabled: row.totp_enabled, mustChangePassword: row.must_change_password,
    },
    mfaPassed: row.mfa_passed,
    mfaRequired,
    tenantId: active?.tenantId ?? null,
    membership: active,
    memberships: list,
  };
}

/** Where the signed-in user is in the sign-in journey. */
export function authStage(a: AuthContext): 'mfa_setup' | 'mfa_verify' | 'change_password' | 'ready' {
  if (a.mfaRequired && !a.mfaPassed) return a.user.totpEnabled ? 'mfa_verify' : 'mfa_setup';
  if (a.user.mustChangePassword) return 'change_password';
  return 'ready';
}

export function requireLogin(req: FastifyRequest): AuthContext {
  if (!req.auth) throw new HttpError(401, 'not_signed_in');
  return req.auth;
}

export function requireReady(req: FastifyRequest): AuthContext {
  const a = requireLogin(req);
  const stage = authStage(a);
  if (stage !== 'ready') throw new HttpError(401, stage);
  return a;
}

export function requireOperator(req: FastifyRequest): AuthContext {
  const a = requireReady(req);
  if (!a.user.isOperator) throw new HttpError(403, 'operator_only');
  return a;
}

export function requireTenant(req: FastifyRequest, roles?: MembershipRole[]): AuthContext & { membership: AuthMembership; tenantId: string } {
  const a = requireReady(req);
  if (!a.membership || !a.tenantId) throw new HttpError(403, 'no_tenant_selected');
  // Staff area: residents never reach it, whatever the route's role list says.
  if (a.membership.role === 'resident') throw new HttpError(403, 'forbidden');
  if (roles && !roles.includes(a.membership.role)) throw new HttpError(403, 'forbidden');
  return a as AuthContext & { membership: AuthMembership; tenantId: string };
}

/** Run in the signed-in user's tenant scope (row-level security active). */
export function tenantTx<T>(a: { user: AuthUser; tenantId: string }, fn: (trx: Tx) => Promise<T>) {
  return withScope({ userId: a.user.id, tenantId: a.tenantId }, fn);
}

/** Run in operator scope (Digital Breez console only). */
export function operatorTx<T>(a: { user: AuthUser }, fn: (trx: Tx) => Promise<T>) {
  return withScope({ userId: a.user.id, operator: true }, fn);
}

export function clientIp(req: FastifyRequest): string {
  return req.ip;
}

export function setSessionCookie(reply: FastifyReply, token: string) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: config.SESSION_HOURS * 3600,
  });
}

export async function tenantStaffCount(trx: Tx, tenantId: string): Promise<number> {
  const r = await sql<{ n: number }>`select tenant_staff_count(${tenantId}::uuid) as n`.execute(trx);
  return Number(r.rows[0]?.n ?? 0);
}
