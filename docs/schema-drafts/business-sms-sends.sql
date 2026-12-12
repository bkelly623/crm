-- Draft only. Parent reviews and applies; the app never runs this itself.
-- Additive: one new table, nothing altered or dropped.
-- Durable idempotency ledger for MANUAL sends from the business line +16103003001.
-- A row is claimed with INSERT ... ON CONFLICT (request_id) DO NOTHING before any provider POST;
-- a repeated request_id therefore never produces a second POST. 'unknown' (timeout/5xx/network)
-- is never retried automatically and blocks re-sending the identical text to that recipient.
-- Server-only, like sms_conversations: RLS on, no client policy, no client grants.

CREATE TABLE IF NOT EXISTS business_sms_sends (
  request_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  recipient text NOT NULL CHECK (recipient ~ '^\+[1-9][0-9]{7,14}$'),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 1600),
  created_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'unknown')),
  provider_sid text CHECK (provider_sid IS NULL OR provider_sid ~ '^(SM|MM)[0-9a-fA-F]{32}$'),
  provider_error text CHECK (provider_error IS NULL OR length(provider_error) <= 500),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS business_sms_sends_recipient_idx ON business_sms_sends (recipient, created_at DESC);
CREATE INDEX IF NOT EXISTS business_sms_sends_unresolved_idx ON business_sms_sends (recipient) WHERE status IN ('pending', 'unknown');

ALTER TABLE business_sms_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE business_sms_sends FROM PUBLIC;
REVOKE ALL ON TABLE business_sms_sends FROM anon, authenticated;
