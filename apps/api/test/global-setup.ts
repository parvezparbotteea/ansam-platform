import pg from 'pg';

/** Recreate a throwaway test database before the suite (never touches the dev database). */
export default async function setup() {
  const url = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5434/ansam_test');
  const dbName = url.pathname.slice(1);
  if (!dbName.endsWith('_test')) throw new Error('Refusing to reset a database whose name does not end with _test');
  const admin = new URL(url);
  admin.pathname = '/postgres';
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await client.query(`CREATE DATABASE ${dbName}`);
  await client.end();
}
