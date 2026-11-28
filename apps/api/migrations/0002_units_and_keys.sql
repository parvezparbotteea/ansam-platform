-- 0002 S1: property file, buildings, units, apportionment keys (tantièmes), billing unit count.
-- All additive: the running version keeps working while this deploys.

-- ---------------------------------------------------------------- property file (PRO-11)
ALTER TABLE properties
  ADD COLUMN kind                 text NOT NULL DEFAULT 'copropriete'
                                  CHECK (kind IN ('copropriete', 'association_fonciere', 'single_owner')),
  ADD COLUMN district             text,
  ADD COLUMN year_start_month     integer NOT NULL DEFAULT 1 CHECK (year_start_month BETWEEN 1 AND 12),
  ADD COLUMN bank_name            text,
  ADD COLUMN bank_account_name    text,
  ADD COLUMN bank_account_number  text,
  ADD COLUMN juice_number         text,
  ADD COLUMN reglement_reference  text,
  ADD COLUMN insurance_details    text,
  ADD COLUMN emergency_contacts   text,
  ADD COLUMN notes                text;

-- ---------------------------------------------------------------- buildings (optional level)
CREATE TABLE buildings (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id  uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  name         text NOT NULL,
  floors       integer CHECK (floors IS NULL OR floors BETWEEN 0 AND 200),
  notes        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, name)
);
CREATE TRIGGER buildings_touch BEFORE UPDATE ON buildings FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------- units (lots) (PRO-01, PRO-02, PRO-08)
CREATE TABLE units (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id          uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  building_id          uuid REFERENCES buildings(id) ON DELETE SET NULL,
  ref                  text NOT NULL,
  unit_type            text NOT NULL DEFAULT 'apartment'
                       CHECK (unit_type IN ('apartment', 'villa', 'shop', 'office', 'parking', 'storage', 'plot', 'other')),
  floor                text,
  area_m2              numeric(10, 2) CHECK (area_m2 IS NULL OR area_m2 >= 0),
  built                boolean NOT NULL DEFAULT true,
  attached_to_unit_id  uuid REFERENCES units(id) ON DELETE SET NULL,
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  notes                text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, ref),
  CHECK (attached_to_unit_id IS NULL OR attached_to_unit_id <> id)
);
CREATE INDEX units_property_idx ON units (property_id);
CREATE TRIGGER units_touch BEFORE UPDATE ON units FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------- apportionment keys and tantièmes (PRO-03)
CREATE TABLE apportionment_keys (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id     uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  code            text NOT NULL,
  name            text NOT NULL,
  declared_total  integer NOT NULL CHECK (declared_total > 0),
  is_general      boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, code)
);
-- exactly one general key per property (by tantièmes, used for general charges)
CREATE UNIQUE INDEX apportionment_keys_one_general ON apportionment_keys (property_id) WHERE is_general;
CREATE TRIGGER apportionment_keys_touch BEFORE UPDATE ON apportionment_keys FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE unit_shares (
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key_id      uuid NOT NULL REFERENCES apportionment_keys(id) ON DELETE CASCADE,
  unit_id     uuid NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  shares      integer NOT NULL CHECK (shares >= 0),
  PRIMARY KEY (key_id, unit_id)
);
CREATE INDEX unit_shares_unit_idx ON unit_shares (unit_id);

-- ---------------------------------------------------------------- row-level security
ALTER TABLE buildings ENABLE ROW LEVEL SECURITY;
CREATE POLICY buildings_access ON buildings USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
ALTER TABLE units ENABLE ROW LEVEL SECURITY;
CREATE POLICY units_access ON units USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
ALTER TABLE apportionment_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY keys_access ON apportionment_keys USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
ALTER TABLE unit_shares ENABLE ROW LEVEL SECURITY;
CREATE POLICY unit_shares_access ON unit_shares USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());

-- ---------------------------------------------------------------- billing: counted units
-- A counted unit = an active unit, not attached to another unit (parking/store room of an apartment),
-- in an active property. (Refined in S3: unit with an active call or resident login in the month.)
DROP FUNCTION operator_tenant_usage();
CREATE FUNCTION operator_tenant_usage()
RETURNS TABLE (tenant_id uuid, properties_count bigint, staff_count bigint, units_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT app_is_operator() THEN
    RAISE EXCEPTION 'operator access required';
  END IF;
  RETURN QUERY
    SELECT t.id,
           (SELECT count(*) FROM properties p WHERE p.tenant_id = t.id AND p.status = 'active'),
           (SELECT count(*) FROM memberships m WHERE m.tenant_id = t.id AND m.role <> 'resident' AND m.status = 'active'),
           (SELECT count(*) FROM units u JOIN properties p ON p.id = u.property_id
             WHERE u.tenant_id = t.id AND u.status = 'active' AND u.attached_to_unit_id IS NULL AND p.status = 'active')
    FROM tenants t;
END $$;

-- Does this login also belong to another property manager (or is it an operator)?
-- Needed because row-level security hides other managers' memberships from a tenant.
CREATE FUNCTION user_is_shared(p_user uuid, p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM memberships WHERE user_id = p_user AND tenant_id <> p_tenant)
      OR EXISTS (SELECT 1 FROM users WHERE id = p_user AND is_operator)
$$;

-- existing properties get their general key
INSERT INTO apportionment_keys (tenant_id, property_id, code, name, declared_total, is_general)
SELECT p.tenant_id, p.id, 'GEN', 'Charges générales', 10000, true FROM properties p
ON CONFLICT DO NOTHING;
