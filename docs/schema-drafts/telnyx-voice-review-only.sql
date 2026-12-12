-- REVIEW ONLY. Do not apply from the application, CI, Prisma, or an agent.
-- Not referenced by package.json. Parent validates this on a backup, then applies it
-- before setting TELNYX_SCHEMA_READY=true. Applying this file does not enable calling.
--
-- Existing call_intents checks require Twilio AC/PN/CA SIDs and treat a bound row as
-- parent_call_sid IS NOT NULL. Telnyx call_control_id values (UUID or v3: tokens)
-- cannot be stored there without failing those checks or pretending to be Twilio SIDs.
-- Twilio rows stay on the original SID checks. Telnyx rows keep those SID columns NULL
-- and use telnyx_* columns. calls.twilio_call_sid stays NULL for Telnyx; provider_call_id
-- holds the child call_control_id.

BEGIN;
SET LOCAL statement_timeout = '20s';

ALTER TABLE call_intents ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'twilio';
ALTER TABLE call_intents ADD COLUMN IF NOT EXISTS telnyx_connection_id text;
ALTER TABLE call_intents ADD COLUMN IF NOT EXISTS telnyx_phone_number_id text;
ALTER TABLE call_intents ADD COLUMN IF NOT EXISTS telnyx_parent_call_control_id text;
ALTER TABLE call_intents ADD COLUMN IF NOT EXISTS telnyx_child_call_control_id text;
ALTER TABLE call_intents ADD COLUMN IF NOT EXISTS telnyx_call_session_id text;
ALTER TABLE call_intents ADD COLUMN IF NOT EXISTS telnyx_child_call_session_id text;
ALTER TABLE call_intents ADD COLUMN IF NOT EXISTS telnyx_parent_leg_id text;
ALTER TABLE call_intents ADD COLUMN IF NOT EXISTS telnyx_child_leg_id text;
ALTER TABLE call_intents ADD COLUMN IF NOT EXISTS telnyx_parent_hangup_cause text;
ALTER TABLE call_intents ADD COLUMN IF NOT EXISTS telnyx_child_hangup_cause text;
ALTER TABLE call_intents ADD COLUMN IF NOT EXISTS telnyx_dispatch_state text;

ALTER TABLE call_intents ALTER COLUMN account_sid DROP NOT NULL;
ALTER TABLE call_intents ALTER COLUMN caller_id_sid DROP NOT NULL;

-- Inline CHECKs were created without stable names. Drop only definitions that force
-- every row through the Twilio SID patterns or the Twilio-only bound/terminal proof.
DO $$
DECLARE constraint_row record;
BEGIN
  FOR constraint_row IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public' AND rel.relname = 'call_intents' AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ~ 'AC\[0-9a-fA-F\]\{32\}|PN\[0-9a-fA-F\]\{32\}|CA\[0-9a-fA-F\]\{32\}|parent_call_sid IS NOT NULL|child_call_sid IS NOT NULL'
  LOOP
    EXECUTE format('ALTER TABLE call_intents DROP CONSTRAINT %I', constraint_row.conname);
  END LOOP;
END $$;

ALTER TABLE call_intents DROP CONSTRAINT IF EXISTS call_intents_provider_check;
ALTER TABLE call_intents ADD CONSTRAINT call_intents_provider_check CHECK (provider IN ('twilio', 'telnyx'));

ALTER TABLE call_intents DROP CONSTRAINT IF EXISTS call_intents_twilio_sid_shape;
ALTER TABLE call_intents ADD CONSTRAINT call_intents_twilio_sid_shape CHECK (
  provider <> 'twilio' OR (
    account_sid ~ '^AC[0-9a-fA-F]{32}$'
    AND caller_id_sid ~ '^PN[0-9a-fA-F]{32}$'
    AND (parent_call_sid IS NULL OR parent_call_sid ~ '^CA[0-9a-fA-F]{32}$')
    AND (child_call_sid IS NULL OR child_call_sid ~ '^CA[0-9a-fA-F]{32}$')
    AND telnyx_connection_id IS NULL
    AND telnyx_phone_number_id IS NULL
    AND telnyx_parent_call_control_id IS NULL
    AND telnyx_child_call_control_id IS NULL
  )
);

ALTER TABLE call_intents DROP CONSTRAINT IF EXISTS call_intents_telnyx_id_shape;
ALTER TABLE call_intents ADD CONSTRAINT call_intents_telnyx_id_shape CHECK (
  provider <> 'telnyx' OR (
    account_sid IS NULL
    AND caller_id_sid IS NULL
    AND parent_call_sid IS NULL
    AND child_call_sid IS NULL
    AND telnyx_connection_id ~ '^[0-9]{8,32}$'
    AND telnyx_phone_number_id ~ '^[0-9]{8,32}$'
    AND (telnyx_parent_call_control_id IS NULL OR telnyx_parent_call_control_id ~ '^(v3:[A-Za-z0-9_-]{16,220}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$')
    AND (telnyx_child_call_control_id IS NULL OR telnyx_child_call_control_id ~ '^(v3:[A-Za-z0-9_-]{16,220}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$')
    AND (telnyx_call_session_id IS NULL OR telnyx_call_session_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    AND (telnyx_child_call_session_id IS NULL OR telnyx_child_call_session_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  )
);

ALTER TABLE call_intents DROP CONSTRAINT IF EXISTS call_intents_bound_by_provider;
ALTER TABLE call_intents ADD CONSTRAINT call_intents_bound_by_provider CHECK (
  (provider = 'twilio' AND ((state = 'bound') = (parent_call_sid IS NOT NULL)))
  OR (provider = 'telnyx' AND ((state = 'bound') = (telnyx_parent_call_control_id IS NOT NULL)))
);

ALTER TABLE call_intents DROP CONSTRAINT IF EXISTS call_intents_child_by_provider;
ALTER TABLE call_intents ADD CONSTRAINT call_intents_child_by_provider CHECK (
  (provider = 'twilio' AND (child_call_sid IS NULL OR (state = 'bound' AND child_call_sid <> parent_call_sid)))
  OR (provider = 'telnyx' AND (telnyx_child_call_control_id IS NULL OR (state = 'bound' AND telnyx_child_call_control_id <> telnyx_parent_call_control_id)))
);

ALTER TABLE call_intents DROP CONSTRAINT IF EXISTS call_intents_telnyx_dispatch_check;
ALTER TABLE call_intents ADD CONSTRAINT call_intents_telnyx_dispatch_check CHECK (
  provider <> 'telnyx' OR telnyx_dispatch_state IS NULL OR (
    state = 'bound' AND telnyx_dispatch_state IN ('claimed', 'uncertain', 'accepted', 'rejected')
  )
);

ALTER TABLE call_intents DROP CONSTRAINT IF EXISTS call_intents_terminal_by_provider;
ALTER TABLE call_intents ADD CONSTRAINT call_intents_terminal_by_provider CHECK (
  finished_at IS NULL OR (
    parent_status IN ('completed', 'busy', 'no-answer', 'failed', 'canceled')
    AND child_status IN ('completed', 'busy', 'no-answer', 'failed', 'canceled')
    AND (
      (provider = 'twilio' AND child_call_sid IS NOT NULL)
      OR (provider = 'telnyx' AND telnyx_child_call_control_id IS NOT NULL)
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS call_intents_telnyx_parent_control_key
  ON call_intents (telnyx_parent_call_control_id) WHERE telnyx_parent_call_control_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS call_intents_telnyx_child_control_key
  ON call_intents (telnyx_child_call_control_id) WHERE telnyx_child_call_control_id IS NOT NULL;

ALTER TABLE calls ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'twilio';
ALTER TABLE calls ADD COLUMN IF NOT EXISTS provider_call_id text;
ALTER TABLE calls DROP CONSTRAINT IF EXISTS calls_provider_check;
ALTER TABLE calls ADD CONSTRAINT calls_provider_check CHECK (provider IN ('twilio', 'telnyx'));
ALTER TABLE calls DROP CONSTRAINT IF EXISTS calls_provider_id_shape;
ALTER TABLE calls ADD CONSTRAINT calls_provider_id_shape CHECK (
  (provider = 'twilio' AND provider_call_id IS NULL)
  OR (provider = 'telnyx' AND twilio_call_sid IS NULL AND provider_call_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS calls_provider_call_id_key ON calls (provider, provider_call_id) WHERE provider_call_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS telnyx_webhook_events (
  id uuid PRIMARY KEY,
  event_type text NOT NULL,
  occurred_at timestamptz,
  intent_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE telnyx_webhook_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON telnyx_webhook_events FROM PUBLIC, anon, authenticated;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE telnyx_webhook_events TO service_role;
  END IF;
END $$;

COMMIT;
