import type { FastifyInstance } from 'fastify';
import { authenticator } from 'otplib';
import { buildApp } from '../src/app.js';
import { config } from '../src/config.js';
import { migrate } from '../src/db/migrate.js';
import { ensureSuperAdmin } from '../src/seed.js';

let app: FastifyInstance | null = null;

export async function getApp() {
  if (!app) {
    await migrate(config.ownerDatabaseUrl, config.APP_DB_PASSWORD, () => undefined);
    await ensureSuperAdmin(config.SUPERADMIN_EMAIL, config.SUPERADMIN_PASSWORD, () => undefined);
    app = await buildApp();
  }
  return app;
}

/** Create a property manager + its admin directly (as the operator would), signed in and ready. */
export async function newTenant(name: string) {
  const app = await getApp();
  const { withScope } = await import('../src/db/pool.js');
  const { addMembership, findOrCreateUser } = await import('../src/routes/users.js');
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '.');
  const email = `admin.${slug}@test.local`;
  const created = await withScope({ operator: true }, async (trx) => {
    const t = await trx.insertInto('tenants').values({ name }).returning('id').executeTakeFirstOrThrow();
    const u = await findOrCreateUser(trx, email, `Admin ${name}`, 'temporary');
    await addMembership(trx, t.id, u.userId, 'manager_admin');
    return { tenantId: t.id, temp: u.temporaryPassword! };
  });
  const admin = new Client(app);
  await admin.firstSignIn(email, created.temp);
  return { tenantId: created.tenantId, admin, email };
}

/** A signed-in browser: keeps the session cookie between calls. */
export class Client {
  cookie = '';
  totpSecret = '';
  constructor(private app: FastifyInstance) {}

  async call(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await this.app.inject({
      method, url, payload: body as never,
      headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
    });
    const set = res.cookies.find((c) => c.name === 'sid');
    if (set) this.cookie = `sid=${set.value}`;
    let json: any = null;
    try { json = res.json(); } catch { /* not json */ }
    return { status: res.statusCode, body: json };
  }

  get(url: string) { return this.call('GET', url); }
  post(url: string, body?: unknown) { return this.call('POST', url, body ?? {}); }
  patch(url: string, body?: unknown) { return this.call('PATCH', url, body ?? {}); }
  put(url: string, body?: unknown) { return this.call('PUT', url, body ?? {}); }

  /** First sign-in from the emailed link: choose a password → enrol 2FA. */
  async setupFromLink(setupLink: string, password = 'Permanent-Pass-99') {
    const token = new URL(setupLink).searchParams.get('token');
    let r = await this.post(`/api/public/setup/${token}`, { password });
    if (r.status !== 200) throw new Error(`setup failed ${r.status} ${JSON.stringify(r.body)}`);
    r = await this.post('/api/auth/mfa/setup');
    this.totpSecret = r.body.secret;
    r = await this.post('/api/auth/mfa/enable', { code: authenticator.generate(this.totpSecret) });
    if (r.status !== 200) throw new Error(`mfa enable failed ${JSON.stringify(r.body)}`);
    return password;
  }

  /** Full first sign-in: password → enrol 2FA → set a permanent password. */
  async firstSignIn(email: string, tempPassword: string, newPassword = 'Permanent-Pass-99') {
    let r = await this.post('/api/auth/login', { email, password: tempPassword });
    if (r.status !== 200) throw new Error(`login failed ${r.status} ${JSON.stringify(r.body)}`);
    r = await this.post('/api/auth/mfa/setup');
    this.totpSecret = r.body.secret;
    r = await this.post('/api/auth/mfa/enable', { code: authenticator.generate(this.totpSecret) });
    if (r.status !== 200) throw new Error(`mfa enable failed ${JSON.stringify(r.body)}`);
    r = await this.post('/api/auth/password', { currentPassword: tempPassword, newPassword });
    if (r.status !== 200) throw new Error(`password change failed ${JSON.stringify(r.body)}`);
    return newPassword;
  }
}
