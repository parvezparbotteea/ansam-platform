import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import { withScope } from '../src/db/pool.js';
import { createDemo } from '../src/demo/seed.js';
import { Client, getApp } from './helpers.js';

let demo: Awaited<ReturnType<typeof createDemo>>;
let operatorId = '';

beforeAll(async () => {
  await getApp();
  operatorId = (await withScope({ operator: true }, (trx) => trx.selectFrom('users').select('id').where('is_operator', '=', true).executeTakeFirstOrThrow())).id;
  demo = await createDemo(operatorId, 'demo.manager@test.local', 'Demo Manager');
});

describe('demo account (staging sales demos)', () => {
  it('creates a complete, consistent residence', async () => {
    const r = await withScope({ tenantId: demo.tenantId }, async (trx) => ({
      units: (await trx.selectFrom('units').select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow()).n,
      residents: (await trx.selectFrom('unit_residents').select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow()).n,
      issued: (await trx.selectFrom('calls').select(sql<number>`count(*)::int`.as('n')).where('status', '=', 'issued').executeTakeFirstOrThrow()).n,
      pending: (await trx.selectFrom('payment_declarations').select(sql<number>`count(*)::int`.as('n')).where('status', '=', 'pending').executeTakeFirstOrThrow()).n,
      incidents: (await trx.selectFrom('incidents').select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow()).n,
      docs: (await trx.selectFrom('documents').select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow()).n,
      mails: (await trx.selectFrom('email_outbox').select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow()).n,
      keys: await trx.selectFrom('apportionment_keys as k').select(['k.code', 'k.declared_total',
        sql<number>`(select coalesce(sum(s.shares), 0) from unit_shares s where s.key_id = k.id)::int`.as('allocated')]).execute(),
    }));
    expect(r).toMatchObject({ units: 50, residents: 40, issued: 4, pending: 3, incidents: 5, docs: 3, mails: 0 });
    for (const k of r.keys) expect(k.allocated).toBe(k.declared_total);
  });

  it('the demo resident signs in and sees their account; the manager admin has a temporary password', async () => {
    expect(demo.adminTemporaryPassword).toBeTruthy();
    const c = new Client(await getApp());
    expect((await c.post('/api/auth/login', { email: demo.residentEmail, password: demo.residentPassword })).status).toBe(200);
    expect((await c.get('/api/auth/me')).body).toMatchObject({ stage: 'ready', role: 'resident' });
    const acc = (await c.get('/api/r/account')).body;
    expect(acc).toHaveLength(1);
    expect(acc[0].notices).toHaveLength(4);
    expect((await c.get('/api/r/incidents')).body.length).toBe(1);
  });

  it('never emails reserved test addresses (demo owners are @example.com)', async () => {
    const { isReservedAddress } = await import('../src/email.js');
    expect(['a@example.com', 'b@demo-syndic.example', 'c@test.local'.replace('.local', '.test'), 'd@sub.example.org'].every(isReservedAddress)).toBe(true);
    expect(['parvez@digibreez.com', 'x@example.mu', 'y@gmail.com'].some(isReservedAddress)).toBe(false);
  });

  it('a new demo closes the previous one', async () => {
    const again = await createDemo(operatorId, 'demo.manager@test.local', 'Demo Manager');
    const statuses = await withScope({ operator: true }, (trx) => trx.selectFrom('tenants').select(['id', 'status']).where('id', 'in', [demo.tenantId, again.tenantId]).execute());
    expect(Object.fromEntries(statuses.map((s) => [s.id, s.status]))).toEqual({ [demo.tenantId]: 'closed', [again.tenantId]: 'active' });
  });
});
