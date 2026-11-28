-- 0003 S2: residents (1 login per unit), invitations, documents, announcements, email outbox.

-- ---------------------------------------------------------------- residents register (PRO-04, PRO-07)
CREATE TABLE unit_residents (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id         uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  unit_id             uuid NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  full_name           text NOT NULL,
  email               citext,
  phone               text,
  relation            text NOT NULL DEFAULT 'owner' CHECK (relation IN ('owner', 'tenant')),
  owner_kind          text NOT NULL DEFAULT 'individual' CHECK (owner_kind IN ('individual', 'company')),
  country             text,
  language            text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'fr')),
  postal_address      text,
  user_id             uuid REFERENCES users(id) ON DELETE SET NULL,
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'former')),
  invite_token_hash   text UNIQUE,
  invite_sent_at      timestamptz,
  invite_expires_at   timestamptz,
  registered_at       timestamptz,
  ended_at            timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
-- 1 resident login per unit: at most one active resident per unit
CREATE UNIQUE INDEX unit_residents_one_active ON unit_residents (unit_id) WHERE status = 'active';
CREATE INDEX unit_residents_user_idx ON unit_residents (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX unit_residents_property_idx ON unit_residents (property_id);
CREATE TRIGGER unit_residents_touch BEFORE UPDATE ON unit_residents FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------- documents (DOC-01). Files kept in Postgres for the MVP.
CREATE TABLE documents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id   uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  category      text NOT NULL DEFAULT 'other'
                CHECK (category IN ('reglement', 'minutes', 'budget', 'accounts', 'insurance', 'contract', 'notice', 'plan', 'other')),
  title         text NOT NULL,
  file_name     text NOT NULL,
  mime_type     text NOT NULL,
  size_bytes    integer NOT NULL CHECK (size_bytes > 0),
  sha256        text NOT NULL,
  visibility    text NOT NULL DEFAULT 'residents' CHECK (visibility IN ('staff', 'residents')),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  uploaded_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_property_idx ON documents (property_id, created_at DESC);
CREATE TRIGGER documents_touch BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE document_blobs (
  document_id  uuid PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  content      bytea NOT NULL
);

-- ---------------------------------------------------------------- announcements (COM-01)
CREATE TABLE announcements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id     uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  title           text NOT NULL,
  body            text NOT NULL,
  send_email      boolean NOT NULL DEFAULT true,
  emailed_count   integer NOT NULL DEFAULT 0,
  status          text NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'archived')),
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  published_at    timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX announcements_property_idx ON announcements (property_id, published_at DESC);

-- ---------------------------------------------------------------- email outbox (sent by the app's sender loop; kept as delivery log)
CREATE TABLE email_outbox (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid REFERENCES tenants(id) ON DELETE CASCADE,
  to_email             text NOT NULL,
  subject              text NOT NULL,
  html_body            text NOT NULL,
  text_body            text NOT NULL,
  kind                 text NOT NULL,
  entity_type          text,
  entity_id            text,
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts             integer NOT NULL DEFAULT 0,
  last_error           text,
  provider_message_id  text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  sent_at              timestamptz
);
CREATE INDEX email_outbox_pending_idx ON email_outbox (created_at) WHERE status IN ('pending', 'sending');
CREATE INDEX email_outbox_tenant_idx ON email_outbox (tenant_id, created_at DESC);

-- ---------------------------------------------------------------- row-level security
ALTER TABLE unit_residents ENABLE ROW LEVEL SECURITY;
CREATE POLICY unit_residents_access ON unit_residents USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY documents_access ON documents USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
ALTER TABLE document_blobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY document_blobs_access ON document_blobs USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
ALTER TABLE announcements ENABLE ROW LEVEL SECURITY;
CREATE POLICY announcements_access ON announcements USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
ALTER TABLE email_outbox ENABLE ROW LEVEL SECURITY;
CREATE POLICY email_outbox_access ON email_outbox
  USING (tenant_id = app_tenant() OR app_is_operator())
  WITH CHECK (tenant_id IS NULL OR tenant_id = app_tenant() OR app_is_operator());

-- ---------------------------------------------------------------- public invitation lookup (before any tenant is known)
CREATE FUNCTION invitation_lookup(p_token_hash text)
RETURNS TABLE (resident_id uuid, tenant_id uuid, tenant_name text, property_name text, unit_ref text,
               full_name text, email text, language text, expired boolean, user_exists boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT r.id, r.tenant_id, t.name, p.name, u.ref, r.full_name, r.email::text, r.language,
         (r.invite_expires_at IS NULL OR r.invite_expires_at < now()),
         EXISTS (SELECT 1 FROM users x WHERE x.email = r.email)
  FROM unit_residents r
  JOIN tenants t ON t.id = r.tenant_id AND t.status = 'active'
  JOIN properties p ON p.id = r.property_id
  JOIN units u ON u.id = r.unit_id
  WHERE r.invite_token_hash = p_token_hash AND r.status = 'active' AND r.user_id IS NULL
$$;

-- ---------------------------------------------------------------- outbox sender (system job, all tenants)
CREATE FUNCTION outbox_claim(p_limit integer)
RETURNS SETOF email_outbox
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE email_outbox SET status = 'sending', attempts = attempts + 1
  WHERE id IN (
    SELECT id FROM email_outbox
    WHERE status = 'pending' OR (status = 'sending' AND attempts < 5 AND created_at < now() - interval '10 minutes')
    ORDER BY created_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
  RETURNING *
$$;

CREATE FUNCTION outbox_mark(p_id uuid, p_status text, p_error text, p_message_id text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE email_outbox SET
    status = CASE WHEN p_status = 'failed' AND attempts < 5 THEN 'pending' ELSE p_status END,
    last_error = p_error, provider_message_id = coalesce(p_message_id, provider_message_id),
    sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE sent_at END
  WHERE id = p_id
$$;
