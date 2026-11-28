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
