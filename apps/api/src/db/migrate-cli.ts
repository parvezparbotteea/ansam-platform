import { config } from '../config.js';
import { migrate } from './migrate.js';

await migrate(config.ownerDatabaseUrl, config.APP_DB_PASSWORD);
console.log('migrations complete');
