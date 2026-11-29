import { config } from '../config.js';
import type { Tx } from '../db/pool.js';
import type { MembershipRole } from '../db/types.js';
import { queueEmail } from '../email.js';
import { HttpError } from '../http.js';
import { staffAccessEmail, staffInviteEmail } from '../messages.js';
import { hashPassword, randomToken, sha256, temporaryPassword } from '../security/crypto.js';

export const SETUP_DAYS = 7;

/** Create a "choose your password" link for a user (new login or access reset). */
async function issueSetupLink(trx: Tx, userId: string) {
  const token = randomToken(24);
  await trx.updateTable('users').set({
    setup_token_hash: sha256(token), setup_expires_at: new Date(Date.now() + SETUP_DAYS * 86_400_000),
  }).where('id', '=', userId).execute();
  return `${config.APP_ORIGIN}/setup?token=${token}`;
}

/**
 * Find a user by email or create one.
 * - mode 'invite' (default): a new login gets no password, only a personal setup link (emailed by the caller).
 * - mode 'temporary': a new login gets a temporary password shown once (demo accounts, tests).
 */
export async function findOrCreateUser(trx: Tx, email: string, fullName: string, mode: 'invite' | 'temporary' = 'invite') {
  const existing = await trx.selectFrom('users').select(['id', 'is_operator']).where('email', '=', email).executeTakeFirst();
  if (existing) return { userId: existing.id, isOperator: existing.is_operator, isNew: false, temporaryPassword: null as string | null, setupLink: null as string | null };
  const temp = mode === 'temporary' ? temporaryPassword() : null;
  const created = await trx.insertInto('users').values({
    email, full_name: fullName, password_hash: temp ? await hashPassword(temp) : null, must_change_password: !!temp,
  }).returning('id').executeTakeFirstOrThrow();
  const setupLink = mode === 'invite' ? await issueSetupLink(trx, created.id) : null;
  return { userId: created.id, isOperator: false, isNew: true, temporaryPassword: temp, setupLink };
}

/** Add a membership; fails if the person is already a member of this property manager. */
export async function addMembership(trx: Tx, tenantId: string, userId: string, role: MembershipRole) {
  const already = await trx.selectFrom('memberships').select('id')
    .where('tenant_id', '=', tenantId).where('user_id', '=', userId).executeTakeFirst();
  if (already) throw new HttpError(409, 'already_a_member');
  return trx.insertInto('memberships').values({ tenant_id: tenantId, user_id: userId, role })
    .returning('id').executeTakeFirstOrThrow();
}

/**
 * Email a staff member: a new login gets the "choose your password" link,
 * an existing login is told it now has access to this property manager.
 */
export async function emailStaffAccess(trx: Tx, opts: { tenantId: string | null; tenantName: string; email: string; name: string; role: MembershipRole; setupLink: string | null; reset?: boolean }) {
  const mail = opts.setupLink
    ? staffInviteEmail({ name: opts.name, managerName: opts.tenantName, role: opts.role, url: opts.setupLink, days: SETUP_DAYS, reset: !!opts.reset })
    : staffAccessEmail({ name: opts.name, managerName: opts.tenantName, role: opts.role, url: `${config.APP_ORIGIN}/login` });
  await queueEmail(trx, { tenantId: opts.tenantId, to: opts.email, kind: opts.setupLink ? 'staff_invitation' : 'staff_access', entityType: 'user', ...mail });
}

/** Reset access: password and 2FA cleared, signed out everywhere, new "choose your password" link. */
export async function resetAccess(trx: Tx, userId: string) {
  await trx.updateTable('users').set({
    password_hash: null,
    must_change_password: false,
    totp_enabled: false,
    totp_secret_enc: null,
    totp_pending_enc: null,
    failed_logins: 0,
    locked_until: null,
  }).where('id', '=', userId).execute();
  await trx.deleteFrom('sessions').where('user_id', '=', userId).execute();
  return issueSetupLink(trx, userId);
}
