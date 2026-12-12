-- Draft only. Parent applies after review. Do not run against production from the app.
-- Receive-first SMS inbox for Telnyx dialer numbers. Inbound only: no outbound rows.
-- Server-only, like list_passes: RLS on with no client policy and no client grants.

-- One conversation per owned number + remote number (both canonical E.164).
CREATE TABLE IF NOT EXISTS sms_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owned_number text NOT NULL CHECK (owned_number ~ '^\+[1-9][0-9]{7,14}$'),
  remote_number text NOT NULL CHECK (remote_number ~ '^\+[1-9][0-9]{7,14}$'),
  -- Set only when exactly one lead has this canonical phone.
  lead_id text REFERENCES leads(id) ON DELETE SET NULL,
  link_state text NOT NULL CHECK (link_state IN ('linked', 'unlinked', 'ambiguous')),
  last_message_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owned_number, remote_number),
  CHECK ((link_state = 'linked') = (lead_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS sms_conversations_recent_idx ON sms_conversations (last_message_at DESC, id);
CREATE INDEX IF NOT EXISTS sms_conversations_lead_idx ON sms_conversations (lead_id);

CREATE TABLE IF NOT EXISTS sms_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES sms_conversations(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction = 'inbound'),
  -- Telnyx data.payload.id; one row per provider message across redeliveries.
  provider_message_id text NOT NULL UNIQUE CHECK (length(provider_message_id) BETWEEN 1 AND 128),
  body text NOT NULL CHECK (length(body) <= 20000),
  -- Media URLs expire and are not stored; only the count is kept.
  media_count integer NOT NULL DEFAULT 0 CHECK (media_count >= 0),
  received_at timestamptz NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sms_messages_thread_idx ON sms_messages (conversation_id, received_at DESC, id);
CREATE INDEX IF NOT EXISTS sms_messages_unread_idx ON sms_messages (conversation_id) WHERE read_at IS NULL;

-- Signed webhook event ids (data.id); a replayed or redelivered event is a no-op.
CREATE TABLE IF NOT EXISTS sms_provider_events (
  event_id text PRIMARY KEY CHECK (length(event_id) BETWEEN 1 AND 128),
  event_type text NOT NULL,
  occurred_at timestamptz NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

-- Exact STOP/START keywords per owned + remote number. Updated only by a newer event.
CREATE TABLE IF NOT EXISTS sms_consent (
  owned_number text NOT NULL CHECK (owned_number ~ '^\+[1-9][0-9]{7,14}$'),
  remote_number text NOT NULL CHECK (remote_number ~ '^\+[1-9][0-9]{7,14}$'),
  state text NOT NULL CHECK (state IN ('opted_out', 'opted_in')),
  keyword text NOT NULL CHECK (keyword ~ '^[A-Z]{1,20}$'),
  occurred_at timestamptz NOT NULL,
  provider_message_id text NOT NULL,
  PRIMARY KEY (owned_number, remote_number)
);

ALTER TABLE sms_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE sms_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE sms_provider_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE sms_consent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE sms_conversations, sms_messages, sms_provider_events, sms_consent FROM PUBLIC;
-- Supabase client roles. Conditional so the same file runs where they do not exist.
DO $$
DECLARE role_name text;
BEGIN
  FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON TABLE sms_conversations, sms_messages, sms_provider_events, sms_consent FROM %I', role_name);
  END LOOP;
END $$;

-- Rollback:
-- DROP TABLE IF EXISTS sms_consent, sms_provider_events, sms_messages, sms_conversations;
