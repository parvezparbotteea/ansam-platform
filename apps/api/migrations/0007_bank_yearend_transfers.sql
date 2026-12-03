-- 0007 S5: bank statement import with automatic matching, year-end adjustment, transfer of ownership.
-- All additive: the running version keeps working while this deploys.

-- ---------------------------------------------------------------- credits other than payments settle debts too
-- A credit adjustment (year-end refund, seller's balance moved out) is allocated oldest-first like a payment.
ALTER TABLE payment_allocations DROP CONSTRAINT payment_allocations_pkey;
ALTER TABLE payment_allocations ALTER COLUMN payment_id DROP NOT NULL;
ALTER TABLE payment_allocations ADD COLUMN credit_entry_id bigint REFERENCES ledger_entries(id);
ALTER TABLE payment_allocations ADD CONSTRAINT payment_allocations_one_source CHECK ((payment_id IS NULL) <> (credit_entry_id IS NULL));
CREATE UNIQUE INDEX payment_allocations_payment_target ON payment_allocations (payment_id, target_entry_id) WHERE payment_id IS NOT NULL;
CREATE UNIQUE INDEX payment_allocations_credit_target ON payment_allocations (credit_entry_id, target_entry_id) WHERE credit_entry_id IS NOT NULL;

-- ---------------------------------------------------------------- bank statements (PAY-01 matching)
CREATE TABLE bank_statements (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id    uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  file_name      text NOT NULL,
  imported_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  imported_at    timestamptz NOT NULL DEFAULT now(),
  credits_count  integer NOT NULL DEFAULT 0,
  skipped_count  integer NOT NULL DEFAULT 0
);
CREATE INDEX bank_statements_property_idx ON bank_statements (property_id, imported_at DESC);

-- one credit line of a statement; debits are not imported
CREATE TABLE bank_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id     uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  statement_id    uuid NOT NULL REFERENCES bank_statements(id) ON DELETE CASCADE,
  line_no         integer NOT NULL,
  booked_on       date NOT NULL,
  description     text NOT NULL,
  amount_cents    bigint NOT NULL CHECK (amount_cents > 0),
  fingerprint     text NOT NULL,
  status          text NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched', 'matched', 'recorded', 'ignored')),
  unit_id         uuid REFERENCES units(id),
  match_reason    text CHECK (match_reason IN ('reference', 'declaration', 'unit_amount', 'manual')),
  declaration_id  uuid REFERENCES payment_declarations(id),
  possible_duplicate_payment_id uuid REFERENCES payments(id),
  payment_id      uuid REFERENCES payments(id),
  UNIQUE (property_id, fingerprint)
);
CREATE INDEX bank_lines_statement_idx ON bank_lines (statement_id, line_no);

-- ---------------------------------------------------------------- year-end adjustment (BUD-08)
CREATE TABLE year_end_adjustments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id    uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  budget_id      uuid NOT NULL REFERENCES budgets(id),
  entry_date     date NOT NULL,
  budget_cents   bigint NOT NULL,
  actual_cents   bigint NOT NULL,
  status         text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'cancelled')),
  note           text,
  posted_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  posted_at      timestamptz NOT NULL DEFAULT now(),
  cancelled_at   timestamptz,
  cancel_reason  text
);
CREATE UNIQUE INDEX year_end_one_per_budget ON year_end_adjustments (budget_id) WHERE status = 'posted';

CREATE TABLE year_end_lines (
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  adjustment_id   uuid NOT NULL REFERENCES year_end_adjustments(id) ON DELETE CASCADE,
  heading         text NOT NULL,
  key_id          uuid NOT NULL REFERENCES apportionment_keys(id),
  budget_cents    bigint NOT NULL,
  actual_cents    bigint NOT NULL CHECK (actual_cents >= 0),
  position        integer NOT NULL DEFAULT 0
);
CREATE INDEX year_end_lines_adjustment_idx ON year_end_lines (adjustment_id);

ALTER TABLE ledger_entries ADD COLUMN adjustment_id uuid REFERENCES year_end_adjustments(id);

-- ---------------------------------------------------------------- transfer of ownership (PRO-05)
CREATE TABLE ownership_transfers (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id         uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  unit_id             uuid NOT NULL REFERENCES units(id),
  transfer_date       date NOT NULL,
  seller_resident_id  uuid REFERENCES unit_residents(id) ON DELETE SET NULL,
  seller_name         text NOT NULL,
  buyer_resident_id   uuid REFERENCES unit_residents(id) ON DELETE SET NULL,
  buyer_name          text NOT NULL,
  -- balance of the account at the transfer date: > 0 the seller owed, < 0 the seller was in credit
  balance_cents       bigint NOT NULL,
  settlement          text NOT NULL CHECK (settlement IN ('paid_at_sale', 'to_buyer', 'kept_by_seller')),
  payment_id          uuid REFERENCES payments(id),
  ledger_entry_id     bigint REFERENCES ledger_entries(id),
  -- for 'kept_by_seller': follow-up of the amount outside the unit's account
  seller_status       text CHECK (seller_status IN ('open', 'settled', 'written_off')),
  seller_note         text,
  note                text,
  created_by          uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ownership_transfers_unit_idx ON ownership_transfers (unit_id, transfer_date DESC);

ALTER TABLE ledger_entries ADD COLUMN transfer_id uuid REFERENCES ownership_transfers(id);

-- ---------------------------------------------------------------- row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_statements', 'bank_lines', 'year_end_adjustments', 'year_end_lines', 'ownership_transfers'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t || '_access', t);
  END LOOP;
END $$;
