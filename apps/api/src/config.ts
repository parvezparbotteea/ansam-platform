import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

// Load apps/api/.env in development (Railway injects variables directly).
const envFile = resolve(process.cwd(), '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]!] === undefined) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
  }
}

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().min(1),
  DATABASE_APP_URL: z.string().optional(),
  APP_DB_PASSWORD: z.string().min(8),
  APP_SECRET: z.string().min(32, 'APP_SECRET must be at least 32 characters'),
  APP_ORIGIN: z.string().default('http://localhost:5173'),
  COOKIE_SECURE: z.string().optional(),
  SUPERADMIN_EMAIL: z.string().email().optional(),
  SUPERADMIN_PASSWORD: z.string().min(12).optional(),
  APP_NAME: z.string().default('Ansam'),
  // Email through Brevo's HTTP API (Railway blocks SMTP ports). Without a key, emails are logged, not sent.
  BREVO_API_KEY: z.string().optional(),
  // Staging only: lets the Digital Breez console create a demo account with sample data.
  DEMO_TOOLS: z.string().optional(),
  EMAIL_FROM: z.string().email().optional(),
  EMAIL_FROM_NAME: z.string().optional(),
  SESSION_HOURS: z.coerce.number().default(12),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
const env = parsed.data;

function appUrl(): string {
  if (env.DATABASE_APP_URL) return env.DATABASE_APP_URL;
  const url = new URL(env.DATABASE_URL);
  url.username = 'ansam_app';
  url.password = env.APP_DB_PASSWORD;
  return url.toString();
}

export const config = {
  ...env,
  isProd: env.NODE_ENV === 'production',
  cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : env.NODE_ENV === 'production',
  ownerDatabaseUrl: env.DATABASE_URL,
  appDatabaseUrl: appUrl(),
};
