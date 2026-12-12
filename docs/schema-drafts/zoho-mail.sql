-- Zoho Mail OAuth connection (review-only draft; parent installs).
-- Private server-only tables: tokens are stored only as AES-256-GCM sealed values.

-- OAuth client entered by an admin in the CRM. Once a row exists it is authoritative
-- (a cleared row means no credentials; environment fallback no longer applies).
CREATE TABLE IF NOT EXISTS zoho_oauth_client (
  id text PRIMARY KEY DEFAULT 'primary' CHECK (id = 'primary'),
  client_id text CHECK (client_id IS NULL OR client_id ~ '^[A-Za-z0-9._-]{1,200}$'),
  client_secret_sealed text CHECK (client_secret_sealed IS NULL OR client_secret_sealed LIKE 'v1.%'),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((client_id IS NULL) = (client_secret_sealed IS NULL))
);

CREATE TABLE IF NOT EXISTS zoho_oauth_states (
  state_hash text PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  binding_hash text NOT NULL CHECK (binding_hash ~ '^[0-9a-f]{64}$'),
  actor_id text NOT NULL,
  client_fingerprint text NOT NULL CHECK (client_fingerprint ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS zoho_mail_connection (
  id text PRIMARY KEY DEFAULT 'primary' CHECK (id = 'primary'),
  state text NOT NULL CHECK (state IN ('connected', 'reauth_required')),
  account_id text NOT NULL CHECK (account_id ~ '^[0-9]{1,30}$'),
  mailbox text NOT NULL CHECK (mailbox = lower(mailbox)),
  scopes text NOT NULL,
  refresh_token_sealed text NOT NULL CHECK (refresh_token_sealed LIKE 'v1.%'),
  access_token_sealed text CHECK (access_token_sealed IS NULL OR access_token_sealed LIKE 'v1.%'),
  access_expires_at timestamptz,
  last_error text CHECK (last_error IS NULL OR last_error ~ '^[a-z_]{1,60}$'),
  client_fingerprint text NOT NULL CHECK (client_fingerprint ~ '^[0-9a-f]{64}$'),
  connected_by text NOT NULL,
  connected_at timestamptz NOT NULL,
  refreshed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE zoho_oauth_client ENABLE ROW LEVEL SECURITY;
ALTER TABLE zoho_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE zoho_mail_connection ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE zoho_oauth_client FROM PUBLIC;
REVOKE ALL ON TABLE zoho_oauth_states FROM PUBLIC;
REVOKE ALL ON TABLE zoho_mail_connection FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE zoho_oauth_client FROM %I', r);
      EXECUTE format('REVOKE ALL ON TABLE zoho_oauth_states FROM %I', r);
      EXECUTE format('REVOKE ALL ON TABLE zoho_mail_connection FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Rollback:
-- DROP TABLE IF EXISTS zoho_mail_connection;
-- DROP TABLE IF EXISTS zoho_oauth_states;
-- DROP TABLE IF EXISTS zoho_oauth_client;
