import { withScope } from './db/pool.js';
import { audit } from './audit.js';
import { hashPassword } from './security/crypto.js';

/** Create the first Digital Breez super admin if no operator exists yet. */
export async function ensureSuperAdmin(email: string | undefined, password: string | undefined, log: (m: string) => void) {
  if (!email || !password) return;
  await withScope({ operator: true }, async (trx) => {
    const existing = await trx.selectFrom('users').select('id').where('is_operator', '=', true).executeTakeFirst();
    if (existing) return;
    const u = await trx.insertInto('users').values({
      email: email.toLowerCase(),
      full_name: 'Digital Breez Super Admin',
      password_hash: await hashPassword(password),
      must_change_password: true,
      is_operator: true,
    }).returning('id').executeTakeFirstOrThrow();
    await audit(trx, { action: 'operator.superadmin_created', userId: u.id });
    log(`super admin created: ${email}`);
  });
}
