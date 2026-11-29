import { defineConfig } from 'vitest/config';

const ownerUrl = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5434/ansam_test';

export default defineConfig({
  test: {
    globalSetup: ['test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: ownerUrl,
      APP_DB_PASSWORD: 'local-app-password',
      APP_SECRET: 'test-secret-0123456789abcdef0123456789abcdef',
      APP_ORIGIN: 'http://localhost:5173',
      SUPERADMIN_EMAIL: 'sa@test.local',
      SUPERADMIN_PASSWORD: 'SuperAdmin-Test-1',
      DEMO_TOOLS: 'true',
    },
  },
});
