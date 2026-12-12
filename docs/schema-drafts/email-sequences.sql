-- Draft only. Parent applies after review. Do not run against production from the app.
-- Email sequences: prewritten, versioned templates, durable enrollment, a send ledger
-- and suppressions. Enrollment, delivery and the sales pipeline are separate: nothing
-- here writes leads.sdr_status, segment or notes.
-- Server-only, like list_passes: RLS on with no client policy and no client grants.

CREATE TABLE IF NOT EXISTS email_sequences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE CHECK (key ~ '^[a-z0-9-]{1,64}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A published version is immutable. Admins publish a new version to change copy.
CREATE TABLE IF NOT EXISTS email_sequence_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_id uuid NOT NULL REFERENCES email_sequences(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  steps jsonb NOT NULL CHECK (jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) BETWEEN 1 AND 10),
  is_current boolean NOT NULL DEFAULT false,
  published_by uuid REFERENCES profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sequence_id, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS email_sequence_versions_one_current ON email_sequence_versions (sequence_id) WHERE is_current;

-- Canonical recipient = trimmed, lowercased address.
CREATE TABLE IF NOT EXISTS email_suppressions (
  recipient text PRIMARY KEY CHECK (recipient = lower(btrim(recipient)) AND recipient LIKE '%@%'),
  reason text NOT NULL CHECK (reason IN ('opt_out', 'bounce', 'complaint')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS email_enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id text NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  enrolled_by uuid NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  version_id uuid NOT NULL REFERENCES email_sequence_versions(id) ON DELETE RESTRICT,
  recipient text NOT NULL CHECK (recipient = lower(btrim(recipient)) AND recipient LIKE '%@%'),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused', 'stopped', 'completed', 'removed')),
  stop_reason text CHECK (stop_reason IN ('reply', 'bounce', 'opt_out', 'complaint', 'send_rejected', 'lead_ineligible', 'assignment_changed')),
  -- Zero-based index of the next step to send.
  next_step integer NOT NULL DEFAULT 0 CHECK (next_step >= 0),
  next_due_at timestamptz,
  -- Delivery needs explicit activation. Rows enrolled before release stay inert until an admin activates them.
  activated_at timestamptz,
  activated_by uuid REFERENCES profiles(id) ON DELETE SET NULL,
  -- Browser-generated per click, so a retried POST cannot enroll twice.
  client_key uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- A removed enrollment keeps the reason it stopped, if any.
  CHECK (state <> 'stopped' OR stop_reason IS NOT NULL)
);
-- One live enrollment per canonical recipient across all leads.
CREATE UNIQUE INDEX IF NOT EXISTS email_enrollments_one_live_recipient ON email_enrollments (recipient) WHERE state IN ('active', 'paused');
CREATE INDEX IF NOT EXISTS email_enrollments_due_idx ON email_enrollments (next_due_at) WHERE state = 'active';
CREATE INDEX IF NOT EXISTS email_enrollments_lead_idx ON email_enrollments (lead_id);

-- One ledger row per enrollment step, claimed before any transport call.
-- sent = the provider accepted the message. unknown = outcome not known; held, never retried automatically.
CREATE TABLE IF NOT EXISTS email_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id uuid NOT NULL REFERENCES email_enrollments(id) ON DELETE CASCADE,
  step integer NOT NULL CHECK (step >= 0),
  idempotency_key text NOT NULL UNIQUE,
  state text NOT NULL DEFAULT 'claimed' CHECK (state IN ('claimed', 'sent', 'rejected', 'unknown', 'suppressed')),
  provider_message_id text,
  error_code text CHECK (error_code IS NULL OR error_code ~ '^[a-z0-9_]{1,64}$'),
  claimed_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  UNIQUE (enrollment_id, step),
  CHECK ((state = 'sent') = (provider_message_id IS NOT NULL))
);

-- Sender identity used in every email, plus the delivery release gate. Single row.
CREATE TABLE IF NOT EXISTS email_sender_profile (
  id text PRIMARY KEY DEFAULT 'primary' CHECK (id = 'primary'),
  signature_phone text CHECK (signature_phone IS NULL OR signature_phone ~ '^\([0-9]{3}\) [0-9]{3}-[0-9]{4}$'),
  postal_address text CHECK (postal_address IS NULL OR length(postal_address) BETWEEN 10 AND 200),
  -- Optional; the demo line appears in emails only when set.
  demo_phone text CHECK (demo_phone IS NULL OR demo_phone ~ '^\([0-9]{3}\) [0-9]{3}-[0-9]{4}$'),
  delivery_released_at timestamptz,
  delivery_released_by uuid REFERENCES profiles(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Admin test sends to the verified sender mailbox only. Never linked to leads or enrollments.
CREATE TABLE IF NOT EXISTS email_test_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_key uuid NOT NULL UNIQUE,
  actor_id uuid NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  version_id uuid NOT NULL REFERENCES email_sequence_versions(id) ON DELETE RESTRICT,
  step integer NOT NULL CHECK (step >= 0),
  recipient text NOT NULL CHECK (recipient = lower(btrim(recipient)) AND recipient LIKE '%@%'),
  state text NOT NULL DEFAULT 'claimed' CHECK (state IN ('claimed', 'sent', 'rejected', 'unknown', 'not_sent')),
  provider_message_id text,
  error_code text CHECK (error_code IS NULL OR error_code ~ '^[a-z0-9_]{1,64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  CHECK ((state = 'sent') = (provider_message_id IS NOT NULL))
);

-- Sender-mailbox messages already classified (idempotent by provider message id).
CREATE TABLE IF NOT EXISTS email_mailbox_events (
  provider_message_id text PRIMARY KEY CHECK (provider_message_id ~ '^[0-9]{1,30}$'),
  received_at timestamptz NOT NULL,
  from_address text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('reply', 'opt_out', 'bounce', 'needs_review', 'ignored')),
  recipient text,
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS email_mailbox_events_review_idx ON email_mailbox_events (created_at) WHERE kind = 'needs_review' AND reviewed_at IS NULL;

-- Last complete mailbox sync. Delivery holds unless a sync just completed.
CREATE TABLE IF NOT EXISTS email_mailbox_sync (
  id text PRIMARY KEY DEFAULT 'primary' CHECK (id = 'primary'),
  watermark_ms bigint NOT NULL CHECK (watermark_ms >= 0),
  synced_at timestamptz NOT NULL,
  account_id text NOT NULL,
  folders_scanned integer NOT NULL CHECK (folders_scanned > 0)
);

ALTER TABLE email_sender_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_test_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_mailbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_mailbox_sync ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE email_sender_profile, email_test_sends, email_mailbox_events, email_mailbox_sync FROM PUBLIC;
ALTER TABLE email_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_sequence_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_suppressions ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE email_sequences, email_sequence_versions, email_suppressions, email_enrollments, email_sends FROM PUBLIC;
-- Supabase client roles. Conditional so the same file runs where they do not exist.
DO $$
DECLARE role_name text;
BEGIN
  FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON TABLE email_sequences, email_sequence_versions, email_suppressions, email_enrollments, email_sends FROM %I', role_name);
    EXECUTE format('REVOKE ALL ON TABLE email_sender_profile, email_test_sends, email_mailbox_events, email_mailbox_sync FROM %I', role_name);
  END LOOP;
END $$;

-- Rollback:
-- DROP TABLE IF EXISTS email_mailbox_sync, email_mailbox_events, email_test_sends, email_sender_profile;
-- DROP TABLE IF EXISTS email_sends, email_enrollments, email_suppressions, email_sequence_versions, email_sequences;
