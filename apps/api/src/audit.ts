import type { Tx } from './db/pool.js';

export interface AuditInput {
  action: string;
  tenantId?: string | null;
  userId?: string | null;
  entityType?: string;
  entityId?: string;
  ip?: string | null;
  details?: Record<string, unknown>;
}

/** Write an audit event inside the caller's transaction (ADM-03). */
export async function audit(trx: Tx, e: AuditInput) {
  await trx
    .insertInto('audit_events')
    .values({
      action: e.action,
      tenant_id: e.tenantId ?? null,
      user_id: e.userId ?? null,
      entity_type: e.entityType ?? null,
      entity_id: e.entityId ?? null,
      ip: e.ip ?? null,
      details: JSON.stringify(e.details ?? {}),
    })
    .execute();
}
