-- 0005 S4: payments ("I have paid" + confirmation), receipts, allocation, reminders, incidents.

-- ---------------------------------------------------------------- uploaded files of S4 (proof of payment, incident photos)
CREATE TABLE attachments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  file_name    text NOT NULL,
  mime_type    text NOT NULL,
  size_bytes   integer NOT NULL CHECK (size_bytes > 0),
  content      bytea NOT NULL,
  uploaded_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- "I have paid" declared by a resident (PAY-02)
CREATE TABLE payment_declarations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id     uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  unit_id         uuid NOT NULL REFERENCES units(id),
  declared_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  amount_cents    bigint NOT NULL CHECK (amount_cents > 0),
  paid_on         date NOT NULL,
  method          text NOT NULL CHECK (method IN ('bank_transfer', 'juice', 'cheque', 'cash', 'other')),
  reference       text,
  note            text,
  proof_id        uuid REFERENCES attachments(id) ON DELETE SET NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
  reviewed_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at     timestamptz,
  reject_reason   text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payment_declarations_pending_idx ON payment_declarations (property_id, status);

-- ---------------------------------------------------------------- confirmed payments = receipts (PAY-06, PAY-08)
CREATE TABLE payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id      uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  unit_id          uuid NOT NULL REFERENCES units(id),
  receipt_number   integer NOT NULL,
  amount_cents     bigint NOT NULL CHECK (amount_cents > 0),
  paid_on          date NOT NULL,
  method           text NOT NULL CHECK (method IN ('bank_transfer', 'juice', 'cheque', 'cash', 'other')),
  reference        text,
  declaration_id   uuid REFERENCES payment_declarations(id),
  ledger_entry_id  bigint REFERENCES ledger_entries(id),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
  reversed_at      timestamptz,
  reverse_reason   text,
  recorded_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  emailed_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, receipt_number)
);
CREATE INDEX payments_unit_idx ON payments (unit_id);
CREATE UNIQUE INDEX payments_one_per_declaration ON payments (declaration_id) WHERE declaration_id IS NOT NULL;

ALTER TABLE ledger_entries ADD COLUMN payment_id uuid REFERENCES payments(id);

-- which amounts a payment settles, oldest first (PAY-07). target = a debit entry (call or opening balance).
CREATE TABLE payment_allocations (
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  payment_id       uuid NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  target_entry_id  bigint NOT NULL REFERENCES ledger_entries(id),
  amount_cents     bigint NOT NULL CHECK (amount_cents > 0),
  PRIMARY KEY (payment_id, target_entry_id)
);
CREATE INDEX payment_allocations_target_idx ON payment_allocations (target_entry_id);

-- ---------------------------------------------------------------- reminders sent (ARR-01)
CREATE TABLE reminders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id     uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  unit_id         uuid NOT NULL REFERENCES units(id),
  level           integer NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 3),
  overdue_cents   bigint NOT NULL,
  sent_to         text,
  sent_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reminders_unit_idx ON reminders (unit_id, created_at DESC);

-- ---------------------------------------------------------------- incidents (MNT-01, MNT-02, MNT-04)
CREATE TABLE incidents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id   uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  unit_id       uuid REFERENCES units(id),
  number        integer NOT NULL,
  reported_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  reporter_name text,
  title         text NOT NULL,
  description   text NOT NULL,
  category      text NOT NULL DEFAULT 'other'
                CHECK (category IN ('plumbing', 'electricity', 'lift', 'security', 'cleaning', 'garden', 'common_areas', 'noise', 'other')),
  location      text,
  urgency       text NOT NULL DEFAULT 'normal' CHECK (urgency IN ('low', 'normal', 'high', 'emergency')),
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'acknowledged', 'in_progress', 'resolved', 'closed', 'rejected')),
  assigned_to   text,
  acknowledged_at timestamptz,
  resolved_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, number)
);
CREATE INDEX incidents_property_idx ON incidents (property_id, status);
CREATE TRIGGER incidents_touch BEFORE UPDATE ON incidents FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE incident_updates (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  incident_id    uuid NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  author_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  author_name    text,
  from_staff     boolean NOT NULL DEFAULT false,
  message        text,
  status_change  text,
  attachment_id  uuid REFERENCES attachments(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX incident_updates_incident_idx ON incident_updates (incident_id, created_at);

-- ---------------------------------------------------------------- row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['attachments', 'payment_declarations', 'payments', 'payment_allocations', 'reminders', 'incidents', 'incident_updates'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t || '_access', t);
  END LOOP;
END $$;
