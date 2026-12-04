-- 0010 S9: council space (members, discussions and opinions, council documents), syndic mandate and insurance
-- register with expiry alerts, legal alerts dashboard.
-- All additive: the running version keeps working while this deploys.

-- ---------------------------------------------------------------- alert settings of a property
ALTER TABLE properties
  ADD COLUMN alert_lead_days  integer NOT NULL DEFAULT 90 CHECK (alert_lead_days BETWEEN 7 AND 365);

-- documents can be shared with the council only (between "staff" and "residents")
ALTER TABLE documents DROP CONSTRAINT documents_visibility_check;
ALTER TABLE documents ADD CONSTRAINT documents_visibility_check CHECK (visibility IN ('staff', 'council', 'residents'));

-- ---------------------------------------------------------------- council members (conseil syndical)
CREATE TABLE council_members (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id   uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  resident_id   uuid NOT NULL REFERENCES unit_residents(id) ON DELETE CASCADE,
  role          text NOT NULL DEFAULT 'member' CHECK (role IN ('chair', 'member')),
  elected_on    date NOT NULL,
  term_ends_on  date,
  meeting_id    uuid REFERENCES meetings(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  ended_on      date,
  end_reason    text,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (term_ends_on IS NULL OR term_ends_on > elected_on)
);
CREATE UNIQUE INDEX council_members_one_active ON council_members (resident_id) WHERE status = 'active';
CREATE INDEX council_members_property_idx ON council_members (property_id, status);
CREATE TRIGGER council_members_touch BEFORE UPDATE ON council_members FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------- council discussions and requests for an opinion
CREATE TABLE council_topics (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id     uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  number          integer NOT NULL,
  kind            text NOT NULL DEFAULT 'discussion' CHECK (kind IN ('discussion', 'opinion')),
  title           text NOT NULL,
  body            text NOT NULL,
  opinion_due_on  date,
  meeting_id      uuid REFERENCES meetings(id) ON DELETE SET NULL,
  document_id     uuid REFERENCES documents(id) ON DELETE SET NULL,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  outcome         text,
  author_kind     text NOT NULL CHECK (author_kind IN ('staff', 'council')),
  author_name     text NOT NULL,
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  closed_at       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, number)
);
CREATE INDEX council_topics_property_idx ON council_topics (property_id, status, created_at DESC);
CREATE TRIGGER council_topics_touch BEFORE UPDATE ON council_topics FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE council_comments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  topic_id     uuid NOT NULL REFERENCES council_topics(id) ON DELETE CASCADE,
  author_kind  text NOT NULL CHECK (author_kind IN ('staff', 'council')),
  author_name  text NOT NULL,
  user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  body         text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX council_comments_topic_idx ON council_comments (topic_id, created_at);

-- one opinion per council member and topic (can be changed while the topic is open)
CREATE TABLE council_opinions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  topic_id    uuid NOT NULL REFERENCES council_topics(id) ON DELETE CASCADE,
  member_id   uuid NOT NULL REFERENCES council_members(id) ON DELETE CASCADE,
  opinion     text NOT NULL CHECK (opinion IN ('favourable', 'unfavourable', 'abstain')),
  comment     text,
  given_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (topic_id, member_id)
);

-- ---------------------------------------------------------------- syndic mandate (art. 664-46: 3 years at most, no tacit renewal)
CREATE TABLE syndic_mandates (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id   uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  syndic_name   text NOT NULL,
  start_on      date NOT NULL,
  end_on        date NOT NULL,
  appointed_on  date,
  meeting_id    uuid REFERENCES meetings(id) ON DELETE SET NULL,
  fee_cents     bigint CHECK (fee_cents IS NULL OR fee_cents >= 0),
  notes         text,
  document_id   uuid REFERENCES documents(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  cancel_reason text,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (end_on > start_on)
);
CREATE INDEX syndic_mandates_property_idx ON syndic_mandates (property_id, end_on DESC);
CREATE TRIGGER syndic_mandates_touch BEFORE UPDATE ON syndic_mandates FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------- insurance policies of the property
CREATE TABLE insurance_policies (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id        uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  cover              text NOT NULL DEFAULT 'multirisk' CHECK (cover IN ('multirisk', 'building', 'liability', 'lift', 'other')),
  insurer            text NOT NULL,
  policy_number      text,
  broker             text,
  start_on           date NOT NULL,
  end_on             date NOT NULL,
  sum_insured_cents  bigint CHECK (sum_insured_cents IS NULL OR sum_insured_cents >= 0),
  premium_cents      bigint CHECK (premium_cents IS NULL OR premium_cents >= 0),
  notes              text,
  document_id        uuid REFERENCES documents(id) ON DELETE SET NULL,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  cancel_reason      text,
  created_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (end_on > start_on)
);
CREATE INDEX insurance_policies_property_idx ON insurance_policies (property_id, end_on DESC);
CREATE TRIGGER insurance_policies_touch BEFORE UPDATE ON insurance_policies FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------- expiry emails already sent (one per alert and threshold)
CREATE TABLE alert_notices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id  uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  alert_key    text NOT NULL,
  threshold    text NOT NULL,
  sent_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, alert_key, threshold)
);

-- ---------------------------------------------------------------- row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['council_members', 'council_topics', 'council_comments', 'council_opinions', 'syndic_mandates', 'insurance_policies', 'alert_notices'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t || '_access', t);
  END LOOP;
END $$;
