import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';
import { config } from '../config.js';
import type { DB } from './types.js';

// bigint/count come back as strings by default; parse int8 as number (counts are small).
pg.types.setTypeParser(20, (v) => Number(v));
// DATE columns stay plain 'YYYY-MM-DD' strings (no time-zone shifts).
pg.types.setTypeParser(1082, (v) => v);

export type Db = Kysely<DB>;
export type Tx = Transaction<DB>;

let appDb: Db | null = null;

/** Runtime connection as the restricted role ansam_app: row-level security applies. */
export function getDb(): Db {
  if (!appDb) {
    appDb = new Kysely<DB>({
      dialect: new PostgresDialect({
        pool: new pg.Pool({ connectionString: config.appDatabaseUrl, max: 10 }),
      }),
    });
  }
  return appDb;
}

export async function closeDb() {
  await appDb?.destroy();
  appDb = null;
}

export interface DbScope {
  userId?: string | null;
  tenantId?: string | null;
  operator?: boolean;
}

/**
 * Run work in a transaction with the isolation settings applied.
 * Every request that touches tenant data must go through here.
 */
export async function withScope<T>(scope: DbScope, fn: (trx: Tx) => Promise<T>, db: Db = getDb()): Promise<T> {
  return db.transaction().execute(async (trx) => {
    await sql`select
      set_config('app.user_id', ${scope.userId ?? ''}, true),
      set_config('app.tenant_id', ${scope.tenantId ?? ''}, true),
      set_config('app.operator', ${scope.operator ? 'on' : ''}, true)`.execute(trx);
    return fn(trx);
  });
}
