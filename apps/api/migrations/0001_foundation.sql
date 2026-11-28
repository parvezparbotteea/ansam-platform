-- 0001 Foundation: identity, property managers (tenants), memberships, sessions,
-- modules, properties (minimal, extended in S1), audit log, row-level security.
--
-- Isolation model:
--   * The API connects as role ansam_app (not owner, no BYPASSRLS), so every
--     policy below is enforced by PostgreSQL itself.
--   * Each request runs in a transaction that sets:
--       app.user_id   - the signed-in user
--       app.tenant_id - the property manager the user is working in
--       app.operator  - 'on' only inside Digital Breez operator-console routes
--   * Operators can manage accounts but can NOT read a manager's property data;
--     billing figures come from the SECURITY DEFINER function operator_tenant_usage().

CREATE EXTENSION IF NOT EXISTS citext;

-- ---------------------------------------------------------------- helpers
CREATE OR REPLACE FUNCTION app_tenant() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app_user() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app_is_operator() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.operator', true), '') = 'on'
$$;

CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- users (global identity: one person, one login)
CREATE TABLE users (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                 citext NOT NULL UNIQUE,
  full_name             text NOT NULL,
  phone                 text,
  password_hash         text,
  must_change_password  boolean NOT NULL DEFAULT false,
  totp_secret_enc       text,
  totp_pending_enc      text,
  totp_enabled          boolean NOT NULL DEFAULT false,
  is_operator           boolean NOT NULL DEFAULT false,
  locale                text NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'fr')),
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  failed_logins         integer NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  last_login_at         timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------- tenants = property managers (customer accounts)
CREATE TABLE tenants (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  brn          text,
  vat_number   text,
  email        text,
  phone        text,
  address      text,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  staff_limit  integer NOT NULL DEFAULT 15 CHECK (staff_limit > 0),
  settings     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER tenants_touch BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE tenant_modules (
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  module_code  text NOT NULL,
  enabled      boolean NOT NULL DEFAULT true,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, module_code)
);

-- ---------------------------------------------------------------- memberships (user × tenant × role)
CREATE TABLE memberships (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('manager_admin', 'property_officer', 'accountant', 'read_only', 'resident')),
  all_properties  boolean NOT NULL DEFAULT true,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id)
);
CREATE INDEX memberships_user_idx ON memberships (user_id);
CREATE TRIGGER memberships_touch BEFORE UPDATE ON memberships FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------- properties (syndicats) - minimal in S0, extended in S1
CREATE TABLE properties (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name        text NOT NULL,
  code        text NOT NULL,
  address     text,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE TRIGGER properties_touch BEFORE UPDATE ON properties FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- staff limited to some properties (used when memberships.all_properties = false)
CREATE TABLE membership_properties (
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  membership_id  uuid NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  property_id    uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  PRIMARY KEY (membership_id, property_id)
);

-- ---------------------------------------------------------------- sessions (opaque token, only its SHA-256 is stored)
CREATE TABLE sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash     text NOT NULL UNIQUE,
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id      uuid REFERENCES tenants(id) ON DELETE SET NULL,
  mfa_passed     boolean NOT NULL DEFAULT false,
  ip             text,
  user_agent     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_seen_at   timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- ---------------------------------------------------------------- audit log (append-only, SHA-256 hash chain)
CREATE TABLE audit_events (
  id           bigserial PRIMARY KEY,
  tenant_id    uuid REFERENCES tenants(id) ON DELETE SET NULL,
  user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  action       text NOT NULL,
  entity_type  text,
  entity_id    text,
  ip           text,
  details      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  prev_hash    text,
  hash         text
);
CREATE INDEX audit_events_tenant_idx ON audit_events (tenant_id, id DESC);

CREATE OR REPLACE FUNCTION audit_chain() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  last_hash text;
BEGIN
  PERFORM pg_advisory_xact_lock(424242);
  SELECT hash INTO last_hash FROM audit_events ORDER BY id DESC LIMIT 1;
  NEW.prev_hash := last_hash;
  NEW.hash := encode(sha256(convert_to(
    coalesce(last_hash, '') || '|' || coalesce(NEW.tenant_id::text, '') || '|' ||
    coalesce(NEW.user_id::text, '') || '|' || NEW.action || '|' ||
    coalesce(NEW.entity_type, '') || '|' || coalesce(NEW.entity_id, '') || '|' ||
    NEW.details::text || '|' || NEW.created_at::text, 'UTF8')), 'hex');
  RETURN NEW;
END $$;
CREATE TRIGGER audit_events_chain BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_chain();

CREATE OR REPLACE FUNCTION audit_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END $$;
CREATE TRIGGER audit_events_no_update BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_immutable();

-- ---------------------------------------------------------------- row-level security
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenants_access ON tenants
  USING (id = app_tenant() OR app_is_operator()
         OR EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = tenants.id AND m.user_id = app_user()));

ALTER TABLE tenant_modules ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_modules_read ON tenant_modules FOR SELECT
  USING (tenant_id = app_tenant() OR app_is_operator());
CREATE POLICY tenant_modules_write ON tenant_modules FOR ALL
  USING (app_is_operator()) WITH CHECK (app_is_operator());

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY memberships_access ON memberships
  USING (tenant_id = app_tenant() OR user_id = app_user() OR app_is_operator())
  WITH CHECK (tenant_id = app_tenant() OR app_is_operator());

-- property data: tenant only, never the operator
ALTER TABLE properties ENABLE ROW LEVEL SECURITY;
CREATE POLICY properties_access ON properties
  USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());

ALTER TABLE membership_properties ENABLE ROW LEVEL SECURITY;
CREATE POLICY membership_properties_access ON membership_properties
  USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY audit_read ON audit_events FOR SELECT
  USING (tenant_id = app_tenant() OR app_is_operator());
CREATE POLICY audit_insert ON audit_events FOR INSERT
  WITH CHECK (tenant_id IS NULL OR tenant_id = app_tenant() OR app_is_operator());

-- ---------------------------------------------------------------- operator billing figures (no property data exposed)
CREATE OR REPLACE FUNCTION operator_tenant_usage()
RETURNS TABLE (tenant_id uuid, properties_count bigint, staff_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT app_is_operator() THEN
    RAISE EXCEPTION 'operator access required';
  END IF;
  RETURN QUERY
    SELECT t.id,
           (SELECT count(*) FROM properties p WHERE p.tenant_id = t.id AND p.status = 'active'),
           (SELECT count(*) FROM memberships m WHERE m.tenant_id = t.id AND m.role <> 'resident' AND m.status = 'active')
    FROM tenants t;
END $$;

-- staff count for the limit check, callable by a tenant for itself
CREATE OR REPLACE FUNCTION tenant_staff_count(p_tenant uuid) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM memberships m
  WHERE m.tenant_id = p_tenant AND m.role <> 'resident' AND m.status = 'active'
$$;
