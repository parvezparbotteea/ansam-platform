import { buildApp } from './app.js';
import { config } from './config.js';
import { closeDb, withScope } from './db/pool.js';
import { migrate } from './db/migrate.js';
import { startOutboxLoop, stopOutboxLoop } from './email.js';
import { startArrearsWatch } from './finance/recovery.js';
import { startLegalWatch } from './council/alerts.js';
import { ensureSuperAdmin } from './seed.js';

// Migrations run on every start (safe: already-applied files are skipped, a lock prevents races).
await migrate(config.ownerDatabaseUrl, config.APP_DB_PASSWORD);
await ensureSuperAdmin(config.SUPERADMIN_EMAIL, config.SUPERADMIN_PASSWORD, console.log);

const app = await buildApp({ logger: true });
await app.listen({ port: config.PORT, host: '0.0.0.0' });
startOutboxLoop();
const arrearsWatch = startArrearsWatch(withScope);
const legalWatch = startLegalWatch(withScope);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    stopOutboxLoop();
    clearInterval(arrearsWatch);
    clearInterval(legalWatch);
    await app.close();
    await closeDb();
    process.exit(0);
  });
}
