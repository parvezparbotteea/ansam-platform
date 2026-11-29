-- 0006 Staff invitations by email: a new staff login (or an access reset) gets a personal link
-- to choose its own password, instead of a temporary password passed by hand.
ALTER TABLE users
  ADD COLUMN setup_token_hash  text UNIQUE,
  ADD COLUMN setup_expires_at  timestamptz;

-- ---------------------------------------------------------------- deleting a property manager (operator only)
-- The audit log keeps the history of a deleted manager: its tenant/user ids stay as plain values
-- (no foreign key), so deleting never rewrites an audit row and the hash chain stays intact.
ALTER TABLE audit_events DROP CONSTRAINT IF EXISTS audit_events_tenant_id_fkey;
ALTER TABLE audit_events DROP CONSTRAINT IF EXISTS audit_events_user_id_fkey;

-- Immutable financial rows may only disappear inside operator_purge_tenant, and only for that manager.
CREATE OR REPLACE FUNCTION ledger_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.purge', true) = OLD.tenant_id::text THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ledger entries are immutable: correct by reversal';
END $$;

CREATE OR REPLACE FUNCTION call_notice_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  IF current_setting('app.purge', true) = OLD.tenant_id::text THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  SELECT c.status INTO s FROM calls c WHERE c.id = OLD.call_id;
  IF s IS NOT NULL AND s <> 'draft' AND (TG_OP = 'DELETE' OR NEW.amount_cents <> OLD.amount_cents
      OR NEW.payment_reference <> OLD.payment_reference OR NEW.unit_id <> OLD.unit_id OR NEW.call_id <> OLD.call_id) THEN
    RAISE EXCEPTION 'an issued call cannot be modified';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION call_line_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  IF current_setting('app.purge', true) = OLD.tenant_id::text THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  SELECT c.status INTO s FROM call_notices n JOIN calls c ON c.id = n.call_id WHERE n.id = OLD.notice_id;
  IF s IS NOT NULL AND s <> 'draft' THEN
    RAISE EXCEPTION 'an issued call cannot be modified';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

-- Delete a property manager with all its data, then the logins that no longer belong anywhere.
-- Refused when the manager has financial records, unless p_allow_financial (test/demo environments).
-- Returns the number of logins removed.
CREATE FUNCTION operator_purge_tenant(p_tenant uuid, p_allow_financial boolean) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  members uuid[];
  u uuid;
  removed integer := 0;
BEGIN
  IF NOT app_is_operator() THEN RAISE EXCEPTION 'operator only'; END IF;
  IF NOT p_allow_financial AND EXISTS (SELECT 1 FROM ledger_entries WHERE tenant_id = p_tenant) THEN
    RAISE EXCEPTION 'has_financial_records';
  END IF;
  SELECT array_agg(user_id) INTO members FROM memberships WHERE tenant_id = p_tenant;
  PERFORM set_config('app.purge', p_tenant::text, true);
  DELETE FROM tenants WHERE id = p_tenant;
  PERFORM set_config('app.purge', '', true);
  FOREACH u IN ARRAY coalesce(members, '{}') LOOP
    IF NOT EXISTS (SELECT 1 FROM memberships WHERE user_id = u)
       AND NOT EXISTS (SELECT 1 FROM users WHERE id = u AND is_operator) THEN
      BEGIN
        DELETE FROM users WHERE id = u;
        removed := removed + 1;
      EXCEPTION WHEN OTHERS THEN
        NULL; -- still referenced by another manager's immutable records: keep the login
      END;
    END IF;
  END LOOP;
  RETURN removed;
END $$;
