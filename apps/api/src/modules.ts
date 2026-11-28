/**
 * Module catalogue. All modules are included in the price; the operator can
 * still switch a module off for a customer (e.g. during a trial or on request).
 * `phase` = when it is delivered; modules not yet built stay hidden in the UI.
 */
export const MODULES = [
  { code: 'properties', phase: '1', defaultOn: true },
  { code: 'residents', phase: '1', defaultOn: true },
  { code: 'finance', phase: '1', defaultOn: true },
  { code: 'incidents', phase: '1', defaultOn: true },
  { code: 'documents', phase: '1', defaultOn: true },
  { code: 'announcements', phase: '1', defaultOn: true },
  { code: 'recovery', phase: '1b', defaultOn: true },
  { code: 'meetings', phase: '1b', defaultOn: true },
  { code: 'council', phase: '1b', defaultOn: true },
  { code: 'zoho', phase: '2', defaultOn: false },
  { code: 'online_payments', phase: '2', defaultOn: false },
  { code: 'messaging', phase: '2', defaultOn: false },
  { code: 'suppliers', phase: '2', defaultOn: true },
  { code: 'maintenance', phase: '2', defaultOn: true },
  { code: 'rental', phase: '3', defaultOn: false },
  { code: 'field_service', phase: '3', defaultOn: false },
] as const;

export type ModuleCode = (typeof MODULES)[number]['code'];
export const MODULE_CODES = MODULES.map((m) => m.code) as ModuleCode[];
