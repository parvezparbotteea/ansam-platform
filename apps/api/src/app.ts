import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { config } from './config.js';
import { HttpError, loadAuth } from './http.js';
import { authRoutes } from './routes/auth.js';
import { operatorRoutes } from './routes/operator.js';
import { documentRoutes } from './routes/documents.js';
import { financeRoutes } from './routes/finance.js';
import { incidentRoutes } from './routes/incidents.js';
import { paymentRoutes } from './routes/payments.js';
import { bankRoutes } from './routes/bank.js';
import { yearEndRoutes } from './routes/yearend.js';
import { transferRoutes } from './routes/transfers.js';
import { recoveryRoutes } from './routes/recovery.js';
import { meetingRoutes } from './routes/meetings.js';
import { councilRoutes } from './routes/council.js';
import { reportRoutes } from './routes/reports.js';
import { propertyRoutes } from './routes/properties.js';
import { publicRoutes } from './routes/public.js';
import { residentPortalRoutes } from './routes/resident.js';
import { residentRoutes } from './routes/residents.js';
import { tenantRoutes } from './routes/tenant.js';

function webDist(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [resolve(here, '../../web/dist'), resolve(here, '../web'), resolve(process.cwd(), 'apps/web/dist')];
  return candidates.find((p) => existsSync(resolve(p, 'index.html'))) ?? null;
}

export async function buildApp(opts: { logger?: boolean } = {}) {
  const app = Fastify({
    logger: opts.logger ?? false,
    trustProxy: true, // Railway sits behind a proxy: use X-Forwarded-For for client IP
    bodyLimit: 1_000_000,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
      },
    },
  });
  await app.register(cookie);
  if (config.NODE_ENV !== 'test') {
    await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  }

  app.decorateRequest('auth', null);

  // Reject cross-site state-changing requests (defence in depth on top of SameSite cookies).
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.origin;
      if (origin && origin !== config.APP_ORIGIN) throw new HttpError(403, 'bad_origin');
    }
    req.auth = await loadAuth(req);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.status).send({ error: err.code, ...err.extra });
    }
    const e = err as { statusCode?: number; code?: string; message?: string };
    if (e.statusCode && e.statusCode < 500) {
      return reply.status(e.statusCode).send({ error: e.code ?? 'bad_request', message: e.message });
    }
    req.log.error(err);
    return reply.status(500).send({ error: 'server_error' });
  });

  app.get('/api/health', async () => ({ ok: true, app: config.APP_NAME }));

  await app.register(authRoutes);
  await app.register(operatorRoutes);
  await app.register(tenantRoutes);
  await app.register(propertyRoutes);
  await app.register(residentRoutes);
  await app.register(documentRoutes);
  await app.register(publicRoutes);
  await app.register(residentPortalRoutes);
  await app.register(financeRoutes);
  await app.register(paymentRoutes);
  await app.register(bankRoutes);
  await app.register(yearEndRoutes);
  await app.register(transferRoutes);
  await app.register(recoveryRoutes);
  await app.register(meetingRoutes);
  await app.register(councilRoutes);
  await app.register(incidentRoutes);
  await app.register(reportRoutes);

  // Single-page web app (built by apps/web) served from the same origin.
  const dist = webDist();
  if (dist) {
    await app.register(fastifyStatic, { root: dist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'not_found' });
      return reply.sendFile('index.html');
    });
  }

  return app;
}
