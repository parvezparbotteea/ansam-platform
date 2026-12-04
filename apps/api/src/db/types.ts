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
  setup_token_hash: string | null;
  setup_expires_at: Date | null;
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
  interest_rate_bp: Generated<number>;
  interest_from: Generated<'formal_demand' | 'due_date'>;
  interest_grace_days: Generated<number>;
  demand_deadline_days: Generated<number>;
  demand_fee_cents: Generated<number>;
  demand_after_days: Generated<number>;
  arrears_warning_pct: Generated<number>;
  arrears_alert_level: Generated<'ok' | 'warning' | 'critical'>;
  arrears_alert_at: Date | null;
  remote_voting_enabled: Generated<boolean>;
  remote_voting_basis: string | null;
  remote_voting_basis_on: DateCol | null;
  notice_days: Generated<number>;
  proxy_max: Generated<number>;
  proxy_free_pct: Generated<number>;
  vote_suspension_days: Generated<number>;
  alert_lead_days: Generated<number>;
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

export interface UnitResidentsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  unit_id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  relation: Generated<'owner' | 'tenant'>;
  owner_kind: Generated<'individual' | 'company'>;
  country: string | null;
  language: Generated<'en' | 'fr'>;
  postal_address: string | null;
  user_id: string | null;
  status: Generated<'active' | 'former'>;
  invite_token_hash: string | null;
  invite_sent_at: Date | null;
  invite_expires_at: Date | null;
  registered_at: Date | null;
  ended_at: Date | null;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export type DocumentCategory = 'reglement' | 'minutes' | 'budget' | 'accounts' | 'insurance' | 'contract' | 'notice' | 'plan' | 'other';

export interface DocumentsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  category: Generated<DocumentCategory>;
  title: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  visibility: Generated<'staff' | 'council' | 'residents'>;
  status: Generated<'active' | 'archived'>;
  uploaded_by: string | null;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export interface DocumentBlobsTable {
  document_id: string;
  tenant_id: string;
  content: Buffer;
}

export interface AnnouncementsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  title: string;
  body: string;
  send_email: Generated<boolean>;
  emailed_count: Generated<number>;
  status: Generated<'published' | 'archived'>;
  created_by: string | null;
  published_at: GenTimestamp;
  created_at: GenTimestamp;
}

export interface EmailOutboxTable {
  id: Generated<string>;
  tenant_id: string | null;
  to_email: string;
  subject: string;
  html_body: string;
  text_body: string;
  kind: string;
  entity_type: string | null;
  entity_id: string | null;
  status: Generated<'pending' | 'sending' | 'sent' | 'failed' | 'skipped'>;
  attempts: Generated<number>;
  last_error: string | null;
  provider_message_id: string | null;
  created_at: GenTimestamp;
  sent_at: Date | null;
}

export type ScheduleType = 'monthly' | 'quarterly' | 'half_yearly' | 'yearly';
type DateCol = ColumnType<string, string, string>;

export interface BudgetsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  label: string;
  year_start: DateCol;
  schedule: Generated<ScheduleType>;
  reserve_cents: Generated<number>;
  status: Generated<'draft' | 'approved' | 'closed'>;
  approved_at: ColumnType<string | null, string | null | undefined, string | null>;
  approval_note: string | null;
  created_by: string | null;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export interface BudgetLinesTable {
  id: Generated<string>;
  tenant_id: string;
  budget_id: string;
  heading: string;
  key_id: string;
  amount_cents: number;
  position: Generated<number>;
}

export interface CallsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  budget_id: string | null;
  period_index: number | null;
  number: number;
  title: string;
  period_start: ColumnType<string | null, string | null | undefined, string | null>;
  period_end: ColumnType<string | null, string | null | undefined, string | null>;
  due_date: DateCol;
  status: Generated<'draft' | 'issued' | 'cancelled'>;
  total_cents: Generated<number>;
  issued_at: Date | null;
  issued_by: string | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
  created_by: string | null;
  created_at: GenTimestamp;
}

export interface CallNoticesTable {
  id: Generated<string>;
  tenant_id: string;
  call_id: string;
  unit_id: string;
  amount_cents: number;
  payment_reference: string;
  resident_id: string | null;
  resident_name: string | null;
  emailed_at: Date | null;
}

export interface CallLinesTable {
  tenant_id: string;
  notice_id: string;
  unit_id: string;
  key_id: string;
  component: 'operating' | 'reserve';
  amount_cents: number;
}

export interface LedgerEntriesTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  unit_id: string;
  entry_date: DateCol;
  kind: 'opening' | 'call' | 'payment' | 'reversal' | 'adjustment' | 'interest' | 'fee';
  component: 'operating' | 'reserve' | null;
  description: string;
  amount_cents: number;
  notice_id: string | null;
  reverses_entry_id: string | null;
  payment_id: string | null;
  adjustment_id: string | null;
  transfer_id: string | null;
  interest_run_id: Generated<string | null>;
  created_by: string | null;
  created_at: GenTimestamp;
}

export type PayMethod = 'bank_transfer' | 'juice' | 'cheque' | 'cash' | 'other';

export interface AttachmentsTable {
  id: Generated<string>;
  tenant_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  content: Buffer;
  uploaded_by: string | null;
  created_at: GenTimestamp;
}

export interface PaymentDeclarationsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  unit_id: string;
  declared_by: string | null;
  amount_cents: number;
  paid_on: DateCol;
  method: PayMethod;
  reference: string | null;
  note: string | null;
  proof_id: string | null;
  status: Generated<'pending' | 'confirmed' | 'rejected'>;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  reject_reason: string | null;
  created_at: GenTimestamp;
}

export interface PaymentsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  unit_id: string;
  receipt_number: number;
  amount_cents: number;
  paid_on: DateCol;
  method: PayMethod;
  reference: string | null;
  declaration_id: string | null;
  ledger_entry_id: string | null;
  status: Generated<'active' | 'reversed'>;
  reversed_at: Date | null;
  reverse_reason: string | null;
  recorded_by: string | null;
  emailed_at: Date | null;
  created_at: GenTimestamp;
}

export interface PaymentAllocationsTable {
  tenant_id: string;
  /** exactly one source: a payment, or a credit ledger entry (year-end refund, seller's balance moved out) */
  payment_id: string | null;
  credit_entry_id: string | null;
  target_entry_id: string;
  amount_cents: number;
}

export interface BankStatementsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  file_name: string;
  imported_by: string | null;
  imported_at: GenTimestamp;
  credits_count: Generated<number>;
  skipped_count: Generated<number>;
}

export type BankLineStatus = 'unmatched' | 'matched' | 'recorded' | 'ignored';
export type MatchReason = 'reference' | 'declaration' | 'unit_amount' | 'manual';

export interface BankLinesTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  statement_id: string;
  line_no: number;
  booked_on: DateCol;
  description: string;
  amount_cents: number;
  fingerprint: string;
  status: Generated<BankLineStatus>;
  unit_id: string | null;
  match_reason: MatchReason | null;
  declaration_id: string | null;
  possible_duplicate_payment_id: string | null;
  payment_id: string | null;
}

export interface YearEndAdjustmentsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  budget_id: string;
  entry_date: DateCol;
  budget_cents: number;
  actual_cents: number;
  status: Generated<'posted' | 'cancelled'>;
  note: string | null;
  posted_by: string | null;
  posted_at: GenTimestamp;
  cancelled_at: Date | null;
  cancel_reason: string | null;
}

export interface YearEndLinesTable {
  tenant_id: string;
  adjustment_id: string;
  heading: string;
  key_id: string;
  budget_cents: number;
  actual_cents: number;
  position: Generated<number>;
}

export type Settlement = 'paid_at_sale' | 'to_buyer' | 'kept_by_seller';

export interface OwnershipTransfersTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  unit_id: string;
  transfer_date: DateCol;
  seller_resident_id: string | null;
  seller_name: string;
  buyer_resident_id: string | null;
  buyer_name: string;
  balance_cents: number;
  settlement: Settlement;
  payment_id: string | null;
  ledger_entry_id: string | null;
  seller_status: 'open' | 'settled' | 'written_off' | null;
  seller_note: string | null;
  note: string | null;
  created_by: string | null;
  created_at: GenTimestamp;
}

export interface FormalDemandsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  unit_id: string;
  number: number;
  issued_on: DateCol;
  deadline_on: DateCol;
  amount_cents: number;
  fee_cents: Generated<number>;
  fee_entry_id: string | null;
  addressee: string;
  address: string | null;
  language: 'en' | 'fr';
  emailed_to: string | null;
  registered_post_ref: string | null;
  posted_on: DateCol | null;
  status: Generated<'open' | 'settled' | 'lawyer' | 'withdrawn'>;
  lawyer: string | null;
  note: string | null;
  created_by: string | null;
  created_at: GenTimestamp;
  closed_at: Date | null;
}

export interface FormalDemandItemsTable {
  tenant_id: string;
  demand_id: string;
  target_entry_id: string;
  description: string;
  due_on: DateCol;
  outstanding_cents: number;
}

export interface InterestRunsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  as_of: DateCol;
  rate_bp: number;
  total_cents: number;
  accounts: number;
  status: Generated<'posted' | 'cancelled'>;
  posted_by: string | null;
  posted_at: GenTimestamp;
  cancelled_at: Date | null;
  cancel_reason: string | null;
}

export interface InterestLinesTable {
  tenant_id: string;
  run_id: string;
  unit_id: string;
  target_entry_id: string;
  from_date: DateCol;
  to_date: DateCol;
  interest_cents: number;
}

export interface PaymentPlansTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  unit_id: string;
  starts_on: DateCol;
  total_cents: number;
  freeze_interest: Generated<boolean>;
  status: Generated<'active' | 'completed' | 'broken' | 'cancelled'>;
  note: string | null;
  created_by: string | null;
  created_at: GenTimestamp;
  closed_at: Date | null;
  close_reason: string | null;
}

export interface PaymentPlanInstalmentsTable {
  tenant_id: string;
  plan_id: string;
  no: number;
  due_on: DateCol;
  amount_cents: number;
}

export interface EtatsDatesTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  unit_id: string;
  number: number;
  as_of: DateCol;
  requested_by: string;
  seller_name: string;
  buyer_name: string | null;
  sale_date: DateCol | null;
  data: ColumnType<unknown, string, string>;
  language: 'en' | 'fr';
  sale_notified_on: DateCol | null;
  opposition_deadline: DateCol | null;
  opposition_on: DateCol | null;
  opposition_cents: number | null;
  status: Generated<'issued' | 'opposed' | 'closed'>;
  note: string | null;
  created_by: string | null;
  created_at: GenTimestamp;
}

export interface RemindersTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  unit_id: string;
  level: Generated<number>;
  overdue_cents: number;
  sent_to: string | null;
  sent_by: string | null;
  created_at: GenTimestamp;
}

export type IncidentStatus = 'new' | 'acknowledged' | 'in_progress' | 'resolved' | 'closed' | 'rejected';

export interface IncidentsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  unit_id: string | null;
  number: number;
  reported_by: string | null;
  reporter_name: string | null;
  title: string;
  description: string;
  category: Generated<string>;
  location: string | null;
  urgency: Generated<'low' | 'normal' | 'high' | 'emergency'>;
  status: Generated<IncidentStatus>;
  assigned_to: string | null;
  acknowledged_at: Date | null;
  resolved_at: Date | null;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export interface IncidentUpdatesTable {
  id: Generated<string>;
  tenant_id: string;
  incident_id: string;
  author_id: string | null;
  author_name: string | null;
  from_staff: Generated<boolean>;
  message: string | null;
  status_change: string | null;
  attachment_id: string | null;
  created_at: GenTimestamp;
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

export type Majority = 'none' | 'simple' | 'absolute' | 'double' | 'unanimity';
export type VoteChoice = 'for' | 'against' | 'abstain';
export type Attendance = 'absent' | 'present' | 'represented' | 'remote';

export interface MeetingsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  number: number;
  kind: Generated<'ordinary' | 'extraordinary'>;
  title: string;
  starts_at: Timestamp;
  location: string | null;
  video_url: string | null;
  remote_voting: Generated<boolean>;
  remote_cutoff_at: Timestamp | null;
  status: Generated<'draft' | 'convened' | 'in_progress' | 'closed' | 'cancelled'>;
  convened_at: Timestamp | null;
  opened_at: Timestamp | null;
  closed_at: Timestamp | null;
  chair_name: string | null;
  secretary_name: string | null;
  scrutineers: string | null;
  minutes_notes: string | null;
  minutes_document_id: string | null;
  cancel_reason: string | null;
  created_by: string | null;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export interface MeetingItemsTable {
  id: Generated<string>;
  tenant_id: string;
  meeting_id: string;
  position: number;
  title: string;
  body: string | null;
  majority: Generated<Majority>;
  key_id: string | null;
  status: Generated<'pending' | 'adopted' | 'rejected' | 'second_vote' | 'not_voted'>;
  amended: Generated<boolean>;
  amended_text: string | null;
  result1: ColumnType<unknown, string | null, string | null> | null;
  result2: ColumnType<unknown, string | null, string | null> | null;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export interface MeetingDocumentsTable {
  meeting_id: string;
  document_id: string;
  tenant_id: string;
}

export interface MeetingVotersTable {
  id: Generated<string>;
  tenant_id: string;
  meeting_id: string;
  unit_id: string;
  resident_id: string | null;
  name: string;
  email: string | null;
  language: Generated<'en' | 'fr'>;
  postal_address: string | null;
  weight: Generated<number>;
  suspended: Generated<boolean>;
  suspended_reason: string | null;
  suspension_override: string | null;
  notice_channel: 'email' | 'post' | 'hand' | null;
  notice_sent_at: Timestamp | null;
  notice_ref: string | null;
  notice_ack_at: Timestamp | null;
  attendance: Generated<Attendance>;
  notified_at: Timestamp | null;
  notified_channel: string | null;
  created_at: GenTimestamp;
}

export interface MeetingProxiesTable {
  id: Generated<string>;
  tenant_id: string;
  meeting_id: string;
  grantor_id: string;
  holder_voter_id: string | null;
  holder_name: string;
  instructions: ColumnType<Record<string, VoteChoice>, string | undefined, string>;
  source: 'portal' | 'paper';
  status: Generated<'active' | 'revoked'>;
  created_by: string | null;
  created_at: GenTimestamp;
  revoked_at: Timestamp | null;
}

export interface MeetingVotesTable {
  id: Generated<string>;
  tenant_id: string;
  meeting_id: string;
  item_id: string;
  voter_id: string;
  round: Generated<number>;
  choice: VoteChoice;
  source: 'remote' | 'proxy' | 'room';
  receipt_code: string | null;
  time_zone: string | null;
  cast_by: string | null;
  cast_at: GenTimestamp;
}

export interface MeetingCodesTable {
  id: Generated<string>;
  tenant_id: string;
  voter_id: string;
  user_id: string;
  code_hash: string;
  expires_at: Timestamp;
  attempts: Generated<number>;
  used_at: Timestamp | null;
  created_at: GenTimestamp;
}

export interface CouncilMembersTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  resident_id: string;
  role: Generated<'chair' | 'member'>;
  elected_on: DateCol;
  term_ends_on: DateCol | null;
  meeting_id: string | null;
  status: Generated<'active' | 'ended'>;
  ended_on: DateCol | null;
  end_reason: string | null;
  created_by: string | null;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export interface CouncilTopicsTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  number: number;
  kind: Generated<'discussion' | 'opinion'>;
  title: string;
  body: string;
  opinion_due_on: DateCol | null;
  meeting_id: string | null;
  document_id: string | null;
  status: Generated<'open' | 'closed'>;
  outcome: string | null;
  author_kind: 'staff' | 'council';
  author_name: string;
  created_by: string | null;
  closed_at: Timestamp | null;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export interface CouncilCommentsTable {
  id: Generated<string>;
  tenant_id: string;
  topic_id: string;
  author_kind: 'staff' | 'council';
  author_name: string;
  user_id: string | null;
  body: string;
  created_at: GenTimestamp;
}

export type Opinion = 'favourable' | 'unfavourable' | 'abstain';

export interface CouncilOpinionsTable {
  id: Generated<string>;
  tenant_id: string;
  topic_id: string;
  member_id: string;
  opinion: Opinion;
  comment: string | null;
  given_at: GenTimestamp;
}

export interface SyndicMandatesTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  syndic_name: string;
  start_on: DateCol;
  end_on: DateCol;
  appointed_on: DateCol | null;
  meeting_id: string | null;
  fee_cents: number | null;
  notes: string | null;
  document_id: string | null;
  status: Generated<'active' | 'cancelled'>;
  cancel_reason: string | null;
  created_by: string | null;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export type InsuranceCover = 'multirisk' | 'building' | 'liability' | 'lift' | 'other';

export interface InsurancePoliciesTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  cover: Generated<InsuranceCover>;
  insurer: string;
  policy_number: string | null;
  broker: string | null;
  start_on: DateCol;
  end_on: DateCol;
  sum_insured_cents: number | null;
  premium_cents: number | null;
  notes: string | null;
  document_id: string | null;
  status: Generated<'active' | 'cancelled'>;
  cancel_reason: string | null;
  created_by: string | null;
  created_at: GenTimestamp;
  updated_at: GenTimestamp;
}

export interface AlertNoticesTable {
  id: Generated<string>;
  tenant_id: string;
  property_id: string;
  alert_key: string;
  threshold: string;
  sent_at: GenTimestamp;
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
  unit_residents: UnitResidentsTable;
  documents: DocumentsTable;
  document_blobs: DocumentBlobsTable;
  announcements: AnnouncementsTable;
  email_outbox: EmailOutboxTable;
  budgets: BudgetsTable;
  budget_lines: BudgetLinesTable;
  calls: CallsTable;
  call_notices: CallNoticesTable;
  call_lines: CallLinesTable;
  ledger_entries: LedgerEntriesTable;
  attachments: AttachmentsTable;
  payment_declarations: PaymentDeclarationsTable;
  payments: PaymentsTable;
  payment_allocations: PaymentAllocationsTable;
  bank_statements: BankStatementsTable;
  bank_lines: BankLinesTable;
  year_end_adjustments: YearEndAdjustmentsTable;
  year_end_lines: YearEndLinesTable;
  ownership_transfers: OwnershipTransfersTable;
  formal_demands: FormalDemandsTable;
  formal_demand_items: FormalDemandItemsTable;
  interest_runs: InterestRunsTable;
  interest_lines: InterestLinesTable;
  payment_plans: PaymentPlansTable;
  payment_plan_instalments: PaymentPlanInstalmentsTable;
  etats_dates: EtatsDatesTable;
  meetings: MeetingsTable;
  meeting_items: MeetingItemsTable;
  meeting_documents: MeetingDocumentsTable;
  meeting_voters: MeetingVotersTable;
  meeting_proxies: MeetingProxiesTable;
  meeting_votes: MeetingVotesTable;
  meeting_codes: MeetingCodesTable;
  council_members: CouncilMembersTable;
  council_topics: CouncilTopicsTable;
  council_comments: CouncilCommentsTable;
  council_opinions: CouncilOpinionsTable;
  syndic_mandates: SyndicMandatesTable;
  insurance_policies: InsurancePoliciesTable;
  alert_notices: AlertNoticesTable;
  reminders: RemindersTable;
  incidents: IncidentsTable;
  incident_updates: IncidentUpdatesTable;
  membership_properties: MembershipPropertiesTable;
  sessions: SessionsTable;
  audit_events: AuditEventsTable;
}
