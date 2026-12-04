-- 0008 S6: legal recovery — formal demand (mise en demeure), late interest, payment plans, état daté, 25% arrears alert.
-- All additive: the running version keeps working while this deploys.

-- ---------------------------------------------------------------- recovery settings of a property (from the règlement / AGM)
ALTER TABLE properties
  ADD COLUMN interest_rate_bp      integer NOT NULL DEFAULT 0 CHECK (interest_rate_bp BETWEEN 0 AND 5000),  -- yearly rate, 1 bp = 0.01 %; 0 = no interest
  ADD COLUMN interest_from         text NOT NULL DEFAULT 'formal_demand' CHECK (interest_from IN ('formal_demand', 'due_date')),
  ADD COLUMN interest_grace_days   integer NOT NULL DEFAULT 0 CHECK (interest_grace_days BETWEEN 0 AND 365),
  ADD COLUMN demand_deadline_days  integer NOT NULL DEFAULT 15 CHECK (demand_deadline_days BETWEEN 1 AND 90),
  ADD COLUMN demand_fee_cents      bigint NOT NULL DEFAULT 0 CHECK (demand_fee_cents >= 0),
  ADD COLUMN demand_after_days     integer NOT NULL DEFAULT 60 CHECK (demand_after_days BETWEEN 1 AND 365),
  ADD COLUMN arrears_warning_pct   integer NOT NULL DEFAULT 20 CHECK (arrears_warning_pct BETWEEN 1 AND 25),
  ADD COLUMN arrears_alert_level   text NOT NULL DEFAULT 'ok' CHECK (arrears_alert_level IN ('ok', 'warning', 'critical')),
  ADD COLUMN arrears_alert_at      timestamptz;

-- interest and recovery fees are charges on the owner account, settled like calls
ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_kind_check;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_kind_check CHECK (kind IN ('opening', 'call', 'payment', 'reversal', 'adjustment', 'interest', 'fee'));

-- ---------------------------------------------------------------- formal demand (mise en demeure, ARR-02)
CREATE TABLE formal_demands (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id        uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  unit_id            uuid NOT NULL REFERENCES units(id),
  number             integer NOT NULL,
  issued_on          date NOT NULL,
  deadline_on        date NOT NULL,
  amount_cents       bigint NOT NULL CHECK (amount_cents > 0),
  fee_cents          bigint NOT NULL DEFAULT 0,
  fee_entry_id       bigint REFERENCES ledger_entries(id),
  addressee          text NOT NULL,
  address            text,
  language           text NOT NULL DEFAULT 'fr' CHECK (language IN ('en', 'fr')),
  emailed_to         text,
  registered_post_ref text,
  posted_on          date,
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'lawyer', 'withdrawn')),
  lawyer             text,
  note               text,
  created_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  closed_at          timestamptz,
  UNIQUE (property_id, number)
);
CREATE INDEX formal_demands_unit_idx ON formal_demands (unit_id, issued_on DESC);

-- the unpaid items the demand covers (interest runs on them from the demand, art. 664-77)
CREATE TABLE formal_demand_items (
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  demand_id        uuid NOT NULL REFERENCES formal_demands(id) ON DELETE CASCADE,
  target_entry_id  bigint NOT NULL REFERENCES ledger_entries(id),
  description      text NOT NULL,
  due_on           date NOT NULL,
  outstanding_cents bigint NOT NULL CHECK (outstanding_cents > 0),
  PRIMARY KEY (demand_id, target_entry_id)
);

-- ---------------------------------------------------------------- late interest (ARR-03)
CREATE TABLE interest_runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id    uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  as_of          date NOT NULL,
  rate_bp        integer NOT NULL,
  total_cents    bigint NOT NULL,
  accounts       integer NOT NULL,
  status         text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'cancelled')),
  posted_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  posted_at      timestamptz NOT NULL DEFAULT now(),
  cancelled_at   timestamptz,
  cancel_reason  text
);
CREATE INDEX interest_runs_property_idx ON interest_runs (property_id, as_of DESC);

-- one line per unpaid item: interest from_date (excluded) to to_date (included)
CREATE TABLE interest_lines (
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id           uuid NOT NULL REFERENCES interest_runs(id) ON DELETE CASCADE,
  unit_id          uuid NOT NULL REFERENCES units(id),
  target_entry_id  bigint NOT NULL REFERENCES ledger_entries(id),
  from_date        date NOT NULL,
  to_date          date NOT NULL,
  interest_cents   bigint NOT NULL,
  PRIMARY KEY (run_id, target_entry_id)
);
CREATE INDEX interest_lines_target_idx ON interest_lines (target_entry_id, to_date DESC);

ALTER TABLE ledger_entries ADD COLUMN interest_run_id uuid REFERENCES interest_runs(id);

-- ---------------------------------------------------------------- payment plans (ARR-04)
CREATE TABLE payment_plans (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id      uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  unit_id          uuid NOT NULL REFERENCES units(id),
  starts_on        date NOT NULL,
  total_cents      bigint NOT NULL CHECK (total_cents > 0),
  freeze_interest  boolean NOT NULL DEFAULT true,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'broken', 'cancelled')),
  note             text,
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  closed_at        timestamptz,
  close_reason     text
);
CREATE UNIQUE INDEX payment_plans_one_active ON payment_plans (unit_id) WHERE status = 'active';

CREATE TABLE payment_plan_instalments (
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_id       uuid NOT NULL REFERENCES payment_plans(id) ON DELETE CASCADE,
  no            integer NOT NULL,
  due_on        date NOT NULL,
  amount_cents  bigint NOT NULL CHECK (amount_cents > 0),
  PRIMARY KEY (plan_id, no)
);

-- ---------------------------------------------------------------- état daté for a sale (ARR-07) and opposition (ARR-08)
CREATE TABLE etats_dates (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id            uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  unit_id                uuid NOT NULL REFERENCES units(id),
  number                 integer NOT NULL,
  as_of                  date NOT NULL,
  requested_by           text NOT NULL,          -- notary
  seller_name            text NOT NULL,
  buyer_name             text,
  sale_date              date,
  data                   jsonb NOT NULL,         -- frozen figures printed on the document
  language               text NOT NULL DEFAULT 'fr' CHECK (language IN ('en', 'fr')),
  sale_notified_on       date,                   -- notice of the sale received from the notary
  opposition_deadline    date,
  opposition_on          date,
  opposition_cents       bigint,
  status                 text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'opposed', 'closed')),
  note                   text,
  created_by             uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, number)
);
CREATE INDEX etats_dates_unit_idx ON etats_dates (unit_id, created_at DESC);

-- ---------------------------------------------------------------- row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['formal_demands', 'formal_demand_items', 'interest_runs', 'interest_lines', 'payment_plans', 'payment_plan_instalments', 'etats_dates'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t || '_access', t);
  END LOOP;
END $$;
