import type { Tx } from '../db/pool.js';
import type { MembershipRole } from '../db/types.js';
import { HttpError } from '../http.js';
import { hashPassword, temporaryPassword } from '../security/crypto.js';

/**
 * Find a user by email or create one with a temporary password.
 * Returns the temporary password only when the account is new (shown once).
 */
export async function findOrCreateUser(trx: Tx, email: string, fullName: string) {
  const existing = await trx.selectFrom('users').select(['id', 'is_operator']).where('email', '=', email).executeTakeFirst();
  if (existing) return { userId: existing.id, isOperator: existing.is_operator, temporaryPassword: null as string | null };
  const temp = temporaryPassword();
  const created = await trx.insertInto('users').values({
    email,
    full_name: fullName,
    password_hash: await hashPassword(temp),
    must_change_password: true,
  }).returning('id').executeTakeFirstOrThrow();
  return { userId: created.id, isOperator: false, temporaryPassword: temp };
}

/** Add a membership; fails if the person is already a member of this property manager. */
export async function addMembership(trx: Tx, tenantId: string, userId: string, role: MembershipRole) {
  const already = await trx.selectFrom('memberships').select('id')
    .where('tenant_id', '=', tenantId).where('user_id', '=', userId).executeTakeFirst();
  if (already) throw new HttpError(409, 'already_a_member');
  return trx.insertInto('memberships').values({ tenant_id: tenantId, user_id: userId, role })
    .returning('id').executeTakeFirstOrThrow();
}

/** Reset password (temporary) and 2FA, and sign the user out everywhere. */
export async function resetAccess(trx: Tx, userId: string) {
  const temp = temporaryPassword();
  await trx.updateTable('users').set({
    password_hash: await hashPassword(temp),
    must_change_password: true,
    totp_enabled: false,
    totp_secret_enc: null,
    totp_pending_enc: null,
    failed_logins: 0,
    locked_until: null,
  }).where('id', '=', userId).execute();
  await trx.deleteFrom('sessions').where('user_id', '=', userId).execute();
  return temp;
}
