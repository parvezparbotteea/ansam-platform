-- 0004 S3: budgets, calls for funds, notices per unit, owner sub-ledger (immutable).
-- Amounts are integer cents of a rupee (bigint), never floating point.

-- ---------------------------------------------------------------- budgets (BUD-01, BUD-02, BUD-04)
CREATE TABLE budgets (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id      uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  label            text NOT NULL,
  year_start       date NOT NULL CHECK (extract(day FROM year_start) = 1),
  schedule         text NOT NULL DEFAULT 'quarterly' CHECK (schedule IN ('monthly', 'quarterly', 'half_yearly', 'yearly')),
  reserve_cents    bigint NOT NULL DEFAULT 0 CHECK (reserve_cents >= 0),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'closed')),
  approved_at      date,
  approval_note    text,
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, year_start)
);
CREATE TRIGGER budgets_touch BEFORE UPDATE ON budgets FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE budget_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  budget_id     uuid NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
  heading       text NOT NULL,
  key_id        uuid NOT NULL REFERENCES apportionment_keys(id),
  amount_cents  bigint NOT NULL CHECK (amount_cents >= 0),
  position      integer NOT NULL DEFAULT 0
);
CREATE INDEX budget_lines_budget_idx ON budget_lines (budget_id);

-- ---------------------------------------------------------------- calls for funds (BUD-06)
CREATE TABLE calls (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id    uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  budget_id      uuid REFERENCES budgets(id),
  period_index   integer,
  number         integer NOT NULL,
  title          text NOT NULL,
  period_start   date,
  period_end     date,
  due_date       date NOT NULL,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'cancelled')),
  total_cents    bigint NOT NULL DEFAULT 0,
  issued_at      timestamptz,
  issued_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  cancelled_at   timestamptz,
  cancel_reason  text,
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, number)
);
-- one live call per budget period
CREATE UNIQUE INDEX calls_one_per_period ON calls (budget_id, period_index) WHERE status <> 'cancelled' AND budget_id IS NOT NULL;

-- one notice per account (main unit; attached parkings/store rooms are billed to their main unit)
CREATE TABLE call_notices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  call_id            uuid NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  unit_id            uuid NOT NULL REFERENCES units(id),
  amount_cents       bigint NOT NULL,
  payment_reference  text NOT NULL,
  resident_id        uuid REFERENCES unit_residents(id) ON DELETE SET NULL,
  resident_name      text,
  emailed_at         timestamptz,
  UNIQUE (call_id, unit_id),
  UNIQUE (tenant_id, payment_reference)
);
CREATE INDEX call_notices_unit_idx ON call_notices (unit_id);

CREATE TABLE call_lines (
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  notice_id     uuid NOT NULL REFERENCES call_notices(id) ON DELETE CASCADE,
  unit_id       uuid NOT NULL REFERENCES units(id),
  key_id        uuid NOT NULL REFERENCES apportionment_keys(id),
  component     text NOT NULL CHECK (component IN ('operating', 'reserve')),
  amount_cents  bigint NOT NULL
);
CREATE INDEX call_lines_notice_idx ON call_lines (notice_id);

-- ---------------------------------------------------------------- owner sub-ledger (ACC-04, ACC-09)
-- amount_cents > 0: the owner owes (call); < 0: credit (payment, reversal of a call).
CREATE TABLE ledger_entries (
  id                 bigserial PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id        uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  unit_id            uuid NOT NULL REFERENCES units(id),
  entry_date         date NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('opening', 'call', 'payment', 'reversal', 'adjustment')),
  component          text CHECK (component IN ('operating', 'reserve')),
  description        text NOT NULL,
  amount_cents       bigint NOT NULL CHECK (amount_cents <> 0),
  notice_id          uuid REFERENCES call_notices(id),
  reverses_entry_id  bigint REFERENCES ledger_entries(id),
  created_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_entries_unit_idx ON ledger_entries (unit_id, entry_date, id);
CREATE INDEX ledger_entries_property_idx ON ledger_entries (property_id);
CREATE UNIQUE INDEX ledger_entries_reversed_once ON ledger_entries (reverses_entry_id) WHERE reverses_entry_id IS NOT NULL;

-- validated entries are never changed: correction by reversal only
CREATE FUNCTION ledger_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger entries are immutable: correct by reversal';
END $$;
CREATE TRIGGER ledger_entries_no_update BEFORE UPDATE OR DELETE ON ledger_entries FOR EACH ROW EXECUTE FUNCTION ledger_immutable();

-- an issued call's notices and lines are frozen too
-- (only the delivery fields of a notice, e.g. emailed_at, may change after issue)
CREATE FUNCTION call_notice_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  SELECT c.status INTO s FROM calls c WHERE c.id = OLD.call_id;
  IF s IS NOT NULL AND s <> 'draft' AND (TG_OP = 'DELETE' OR NEW.amount_cents <> OLD.amount_cents
      OR NEW.payment_reference <> OLD.payment_reference OR NEW.unit_id <> OLD.unit_id OR NEW.call_id <> OLD.call_id) THEN
    RAISE EXCEPTION 'an issued call cannot be modified';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER call_notices_frozen BEFORE UPDATE OR DELETE ON call_notices FOR EACH ROW EXECUTE FUNCTION call_notice_frozen();

CREATE FUNCTION call_line_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  SELECT c.status INTO s FROM call_notices n JOIN calls c ON c.id = n.call_id WHERE n.id = OLD.notice_id;
  IF s IS NOT NULL AND s <> 'draft' THEN
    RAISE EXCEPTION 'an issued call cannot be modified';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER call_lines_frozen BEFORE UPDATE OR DELETE ON call_lines FOR EACH ROW EXECUTE FUNCTION call_line_frozen();

-- ---------------------------------------------------------------- row-level security
ALTER TABLE budgets ENABLE ROW LEVEL SECURITY;
CREATE POLICY budgets_access ON budgets USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
ALTER TABLE budget_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY budget_lines_access ON budget_lines USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
ALTER TABLE calls ENABLE ROW LEVEL SECURITY;
CREATE POLICY calls_access ON calls USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
ALTER TABLE call_notices ENABLE ROW LEVEL SECURITY;
CREATE POLICY call_notices_access ON call_notices USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
ALTER TABLE call_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY call_lines_access ON call_lines USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY ledger_entries_access ON ledger_entries USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
