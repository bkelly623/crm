-- REVIEW ONLY. Draft for the parent to apply after telnyx-voice-review-only.sql.
-- Do not apply from the application, CI, Prisma, or an agent. Additive only:
-- two nullable call_intents columns and one new server-only table.
-- Applying this file does not enable recording. Recording stays off until the parent
-- sets TELNYX_RECORDING_SCHEMA_READY=true and TELNYX_RECORDING_ENABLED=true.
--
-- telnyx_child_answered_at / telnyx_child_ended_at hold the signed provider
-- occurred_at of the recipient (child) leg call.answered|call.bridged and call.hangup.
-- Their difference is the recipient-connected duration; ringing is never included.
--
-- call_recordings is both the per-call recording record and the durable retention
-- queue. One operator-started recording per call (intent_id UNIQUE). A row is created
-- only by the consent-acknowledged Record button on a live, owned, connected call.
-- Provider media URLs are never stored here.

BEGIN;
SET LOCAL statement_timeout = '20s';

ALTER TABLE call_intents ADD COLUMN IF NOT EXISTS telnyx_child_answered_at timestamptz;
ALTER TABLE call_intents ADD COLUMN IF NOT EXISTS telnyx_child_ended_at timestamptz;

CREATE TABLE IF NOT EXISTS call_recordings (
  id uuid PRIMARY KEY,
  intent_id uuid NOT NULL UNIQUE,
  user_id uuid NOT NULL,
  lead_id text NOT NULL,
  call_control_id text NOT NULL,
  call_leg_id text NOT NULL UNIQUE,
  call_session_id text NOT NULL,
  consent_acknowledged_at timestamptz NOT NULL,
  command_state text NOT NULL DEFAULT 'starting',
  retention text NOT NULL DEFAULT 'pending',
  saved_at timestamptz,
  provider_error text,
  provider_recording_id text UNIQUE,
  connected_ms integer,
  attempts integer NOT NULL DEFAULT 0,
  -- Validated, exactly filtered empty provider listings since the last reopen.
  absent_checks integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at timestamptz,
  FOREIGN KEY (intent_id, user_id, lead_id) REFERENCES call_intents (id, user_id, lead_id) ON DELETE RESTRICT,
  CONSTRAINT call_recordings_command_check CHECK (command_state IN (
    'starting', 'recording', 'start_uncertain', 'start_rejected', 'stopping', 'stop_uncertain', 'stopped'
  )),
  CONSTRAINT call_recordings_retention_check CHECK (retention IN (
    'pending', 'delete_pending', 'retained', 'deleted', 'none', 'review'
  )),
  CONSTRAINT call_recordings_id_shape CHECK (
    call_control_id ~ '^(v3:[A-Za-z0-9_-]{16,220}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$'
    AND call_leg_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND call_session_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND (provider_recording_id IS NULL OR provider_recording_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  ),
  CONSTRAINT call_recordings_connected_check CHECK (connected_ms IS NULL OR (connected_ms >= 0 AND connected_ms <= 14400000)),
  -- Strictly more than 60 seconds of recipient-connected time to retain. Every
  -- operand is explicitly non-NULL so an unknown value cannot satisfy the CHECK.
  CONSTRAINT call_recordings_retained_shape CHECK (
    retention <> 'retained' OR (provider_recording_id IS NOT NULL AND connected_ms IS NOT NULL AND connected_ms > 60000 AND settled_at IS NOT NULL)
  ),
  CONSTRAINT call_recordings_deleted_shape CHECK (
    retention <> 'deleted' OR (connected_ms IS NOT NULL AND connected_ms <= 60000 AND settled_at IS NOT NULL)
  ),
  CONSTRAINT call_recordings_attempts_check CHECK (attempts >= 0 AND absent_checks >= 0)
);

CREATE INDEX IF NOT EXISTS call_recordings_due_idx
  ON call_recordings (next_attempt_at) WHERE retention IN ('pending', 'delete_pending');
CREATE INDEX IF NOT EXISTS call_recordings_lead_retained_idx
  ON call_recordings (lead_id, created_at DESC, id) WHERE retention = 'retained';

ALTER TABLE call_recordings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE call_recordings FROM PUBLIC;
DO $$
DECLARE role_name text;
BEGIN
  FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON TABLE call_recordings FROM %I', role_name);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE call_recordings TO service_role;
  END IF;
END $$;

COMMIT;
