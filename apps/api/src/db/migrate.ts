import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/** Find the migrations folder both in dev (src/db) and in the bundle (dist). */
function migrationsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '../../migrations'),
    resolve(here, '../migrations'),
    resolve(process.cwd(), 'migrations'),
    resolve(process.cwd(), 'apps/api/migrations'),
  ];
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('migrations folder not found');
  return found;
}

/**
 * Apply pending SQL migrations in order, as the database owner.
 * - Each file runs in its own transaction; an advisory lock prevents two
 *   instances migrating at once (zero-downtime deploys on Railway).
 * - Then (re)creates the restricted runtime role ansam_app and its grants.
 */
export async function migrate(ownerUrl: string, appPassword: string, log: (m: string) => void = console.log) {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock(918273645)');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name as string));
    const dir = migrationsDir();
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      log(`migrating ${file}`);
      const sqlText = readFileSync(join(dir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sqlText);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }

    // Runtime role: login, no superuser, no BYPASSRLS.
    const exists = await client.query(`SELECT 1 FROM pg_roles WHERE rolname = 'ansam_app'`);
    const pw = client.escapeLiteral(appPassword);
    if (exists.rowCount === 0) {
      await client.query(`CREATE ROLE ansam_app LOGIN PASSWORD ${pw} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
    } else {
      await client.query(`ALTER ROLE ansam_app LOGIN PASSWORD ${pw} NOSUPERUSER NOBYPASSRLS`);
    }
    const dbName = (await client.query('SELECT current_database() AS d')).rows[0].d as string;
    await client.query(`GRANT CONNECT ON DATABASE ${client.escapeIdentifier(dbName)} TO ansam_app`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ansam_app`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ansam_app`);
    await client.query(`REVOKE UPDATE, DELETE ON audit_events FROM ansam_app`);
    await client.query(`DO $$ BEGIN IF to_regclass('ledger_entries') IS NOT NULL THEN REVOKE UPDATE, DELETE ON ledger_entries FROM ansam_app; END IF; END $$`);
    await client.query(`REVOKE ALL ON schema_migrations FROM ansam_app`);
    await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ansam_app`);
    await client.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ansam_app`);
  } finally {
    await client.query('SELECT pg_advisory_unlock(918273645)').catch(() => undefined);
    await client.end();
  }
}
