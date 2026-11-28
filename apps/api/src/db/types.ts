import type { ColumnType, Generated } from 'kysely';

type Timestamp = ColumnType<Date, Date | string, Date | string>;
type GenTimestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type GenJson = ColumnType<Record<string, unknown>, string | undefined, string>;

export type MembershipRole = 'manager_admin' | 'property_officer' | 'accountant' | 'read_only' | 'resident';

export interface UsersTable {
  id: Generated<string>;
  email: string;
  full_name: string;
  phone: string | null;
  password_hash: string | null;
  must_change_password: Generated<boolean>;
  totp_secret_enc: string | null;
  totp_pending_enc: string | null;
  totp_enabled: Generated<boolean>;
  is_operator: Generated<boolean>;
  locale: Generated<'en' | 'fr'>;
  status: Generated<'active' | 'disabled'>;
  failed_logins: Generated<number>;
  locked_until: Date | null;
  last_login_at: Date | null;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export interface TenantsTable {
  id: Generated<string>;
  name: string;
  brn: string | null;
  vat_number: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  status: Generated<'active' | 'suspended' | 'closed'>;
  staff_limit: Generated<number>;
  settings: GenJson;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export interface TenantModulesTable {
  tenant_id: string;
  module_code: string;
  enabled: Generated<boolean>;
  updated_at: GenTimestamp;
}

export interface MembershipsTable {
  id: Generated<string>;
  tenant_id: string;
  user_id: string;
  role: MembershipRole;
  all_properties: Generated<boolean>;
  status: Generated<'active' | 'disabled'>;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export interface PropertiesTable {
  id: Generated<string>;
  tenant_id: string;
  name: string;
  code: string;
  address: string | null;
  status: Generated<'active' | 'archived'>;
  kind: Generated<'copropriete' | 'association_fonciere' | 'single_owner'>;
  district: string | null;
  year_start_month: Generated<number>;
  bank_name: string | null;
  bank_account_name: string | null;
  bank_account_number: string | null;
  juice_number: string | null;
  reglement_reference: string | null;
  insurance_details: string | null;
  emergency_contacts: string | null;
  notes: string | null;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export type UnitType = 'apartment' | 'villa' | 'shop' | 'office' | 'parking' | 'storage' | 'plot' | 'other';

export interface BuildingsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  name: string;
  floors: number | null;
  notes: string | null;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export interface UnitsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  building_id: string | null;
  ref: string;
  unit_type: Generated<UnitType>;
  floor: string | null;
  area_m2: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  built: Generated<boolean>;
  attached_to_unit_id: string | null;
  status: Generated<'active' | 'archived'>;
  notes: string | null;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export interface ApportionmentKeysTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  code: string;
  name: string;
  declared_total: number;
  is_general: Generated<boolean>;
  status: Generated<'active' | 'archived'>;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export interface UnitSharesTable {
  tenant_id: string;
  key_id: string;
  unit_id: string;
  shares: number;
}

export interface MembershipPropertiesTable {
  tenant_id: string;
  membership_id: string;
  property_id: string;
}

export interface SessionsTable {
  id: Generated<string>;
  token_hash: string;
  user_id: string;
  tenant_id: string | null;
  mfa_passed: Generated<boolean>;
  ip: string | null;
  user_agent: string | null;
  created_at: GenTimestamp;
  last_seen_at: GenTimestamp;
  expires_at: Timestamp;
}

export interface AuditEventsTable {
  id: Generated<string>;
  tenant_id: string | null;
  user_id: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  ip: string | null;
  details: GenJson;
  created_at: GenTimestamp;
  prev_hash: Generated<string | null>;
  hash: Generated<string | null>;
}

export interface DB {
  users: UsersTable;
  tenants: TenantsTable;
  tenant_modules: TenantModulesTable;
  memberships: MembershipsTable;
  properties: PropertiesTable;
  buildings: BuildingsTable;
  units: UnitsTable;
  apportionment_keys: ApportionmentKeysTable;
  unit_shares: UnitSharesTable;
  membership_properties: MembershipPropertiesTable;
  sessions: SessionsTable;
  audit_events: AuditEventsTable;
}
