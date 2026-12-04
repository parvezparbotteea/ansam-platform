-- 0009 S7–S8: general meetings — agenda and resolutions with their majority, notice with the 15-day check and proof of receipt,
-- meeting pack, electronic proxies, remote voting before the meeting (one-time code), attendance, majority engine
-- (second vote, suspended votes), minutes, notification to those opposing or absent.
-- All additive: the running version keeps working while this deploys.

-- ---------------------------------------------------------------- meeting rules of a property (Code Civil defaults, overridable)
ALTER TABLE properties
  ADD COLUMN remote_voting_enabled   boolean NOT NULL DEFAULT false,
  ADD COLUMN remote_voting_basis     text,            -- règlement clause or AGM decision that allows remote voting
  ADD COLUMN remote_voting_basis_on  date,
  ADD COLUMN notice_days             integer NOT NULL DEFAULT 15 CHECK (notice_days BETWEEN 1 AND 90),          -- art. 664-26
  ADD COLUMN proxy_max               integer NOT NULL DEFAULT 3 CHECK (proxy_max BETWEEN 1 AND 50),             -- art. 664-32
  ADD COLUMN proxy_free_pct          integer NOT NULL DEFAULT 20 CHECK (proxy_free_pct BETWEEN 1 AND 100),      -- art. 664-32
  ADD COLUMN vote_suspension_days    integer NOT NULL DEFAULT 365 CHECK (vote_suspension_days BETWEEN 30 AND 3650); -- arrears > 1 year

CREATE TABLE meetings (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id       uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  number            integer NOT NULL,
  kind              text NOT NULL DEFAULT 'ordinary' CHECK (kind IN ('ordinary', 'extraordinary')),
  title             text NOT NULL,
  starts_at         timestamptz NOT NULL,
  location          text,
  video_url         text,
  remote_voting     boolean NOT NULL DEFAULT false,
  remote_cutoff_at  timestamptz,
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'convened', 'in_progress', 'closed', 'cancelled')),
  convened_at       timestamptz,
  opened_at         timestamptz,
  closed_at         timestamptz,
  chair_name        text,
  secretary_name    text,
  scrutineers       text,
  minutes_notes     text,
  minutes_document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  cancel_reason     text,
  created_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (property_id, number)
);
CREATE INDEX meetings_property_idx ON meetings (property_id, starts_at DESC);

-- resolutions (and information items, majority 'none')
CREATE TABLE meeting_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  meeting_id  uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  position    integer NOT NULL,
  title       text NOT NULL,
  body        text,
  majority    text NOT NULL DEFAULT 'simple' CHECK (majority IN ('none', 'simple', 'absolute', 'double', 'unanimity')),
  key_id      uuid REFERENCES apportionment_keys(id),   -- null = general key; only the owners of this key vote (e.g. lift works)
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'adopted', 'rejected', 'second_vote', 'not_voted')),
  amended     boolean NOT NULL DEFAULT false,           -- changed in the meeting: remote ballots on it no longer count
  amended_text text,
  result1     jsonb,
  result2     jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX meeting_items_meeting_idx ON meeting_items (meeting_id, position);

-- meeting pack
CREATE TABLE meeting_documents (
  meeting_id   uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  PRIMARY KEY (meeting_id, document_id)
);

-- the owners convened (snapshot when the notice is sent): notice, proof of receipt, suspension, attendance, notification
CREATE TABLE meeting_voters (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  meeting_id          uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  unit_id             uuid NOT NULL REFERENCES units(id),
  resident_id         uuid REFERENCES unit_residents(id) ON DELETE SET NULL,
  name                text NOT NULL,
  email               citext,
  language            text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'fr')),
  postal_address      text,
  weight              integer NOT NULL DEFAULT 0,          -- general-key votes (unit + attached units)
  suspended           boolean NOT NULL DEFAULT false,
  suspended_reason    text,
  suspension_override text,                                -- reason a suspension was lifted by staff
  notice_channel      text CHECK (notice_channel IN ('email', 'post', 'hand')),
  notice_sent_at      timestamptz,
  notice_ref          text,                                -- registered post number / signature of receipt
  notice_ack_at       timestamptz,                         -- owner confirmed receipt in the portal
  attendance          text NOT NULL DEFAULT 'absent' CHECK (attendance IN ('absent', 'present', 'represented', 'remote')),
  notified_at         timestamptz,                         -- decisions notified (opposing / absent)
  notified_channel    text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (meeting_id, unit_id)
);

CREATE TABLE meeting_proxies (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  meeting_id       uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  grantor_id       uuid NOT NULL REFERENCES meeting_voters(id) ON DELETE CASCADE,
  holder_voter_id  uuid REFERENCES meeting_voters(id) ON DELETE CASCADE,  -- another owner, or
  holder_name      text NOT NULL,                                          -- any other person (name as written on the proxy)
  instructions     jsonb NOT NULL DEFAULT '{}'::jsonb,                     -- { itemId: 'for' | 'against' | 'abstain' }, missing = holder decides
  source           text NOT NULL CHECK (source IN ('portal', 'paper')),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  revoked_at       timestamptz
);
CREATE UNIQUE INDEX meeting_proxies_one_active ON meeting_proxies (grantor_id) WHERE status = 'active';

CREATE TABLE meeting_votes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  meeting_id   uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  item_id      uuid NOT NULL REFERENCES meeting_items(id) ON DELETE CASCADE,
  voter_id     uuid NOT NULL REFERENCES meeting_voters(id) ON DELETE CASCADE,
  round        smallint NOT NULL DEFAULT 1 CHECK (round IN (1, 2)),
  choice       text NOT NULL CHECK (choice IN ('for', 'against', 'abstain')),
  source       text NOT NULL CHECK (source IN ('remote', 'proxy', 'room')),
  receipt_code text,
  time_zone    text,
  cast_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  cast_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, voter_id, round)
);

-- one-time codes confirming a remote ballot or an electronic proxy
CREATE TABLE meeting_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  voter_id    uuid NOT NULL REFERENCES meeting_voters(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash   text NOT NULL,
  expires_at  timestamptz NOT NULL,
  attempts    integer NOT NULL DEFAULT 0,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX meeting_codes_voter_idx ON meeting_codes (voter_id, created_at DESC);

-- ---------------------------------------------------------------- row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['meetings', 'meeting_items', 'meeting_documents', 'meeting_voters', 'meeting_proxies', 'meeting_votes', 'meeting_codes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t || '_access', t);
  END LOOP;
END $$;
