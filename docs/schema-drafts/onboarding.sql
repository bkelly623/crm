-- Draft only. Parent applies after review. Do not run against production from the app.
-- Client onboarding record, one per lead (lead_id is the key, so saves are an upsert).
-- Business and service setup facts only. Never passwords, card data, full EIN, or document
-- uploads; website access is a STATUS, not a credential. Trial dates are entered by an operator;
-- nothing here bills anyone.
-- Server-only, like lead_activities: RLS on, no policies, no client grants. The app reads and
-- writes through its privileged Prisma connection and enforces the lead's current sales scope.

CREATE TABLE IF NOT EXISTS lead_onboarding (
  lead_id text PRIMARY KEY REFERENCES leads(id) ON DELETE CASCADE,
  legal_name text CHECK (length(legal_name) <= 200),
  public_name text CHECK (length(public_name) <= 200),
  postal_address text CHECK (length(postal_address) <= 300),
  timezone text CHECK (length(timezone) <= 64),
  website text CHECK (length(website) <= 300),
  owner_name text CHECK (length(owner_name) <= 120),
  owner_phone text CHECK (owner_phone ~ '^\+1[0-9]{10}$'),
  owner_email text CHECK (length(owner_email) <= 254),
  existing_phone text CHECK (existing_phone ~ '^\+1[0-9]{10}$'),
  phone_provider text CHECK (length(phone_provider) <= 120),
  phone_type text CHECK (phone_type IN ('landline', 'voip', 'cellular', 'unknown')),
  route_plan text CHECK (route_plan IN ('existing_hosted_sms', 'forward_to_dedicated', 'new_advertised', 'port_later')),
  response_number text CHECK (response_number ~ '^\+1[0-9]{10}$'),
  voicemail_setup text CHECK (length(voicemail_setup) <= 1000),
  business_hours text CHECK (length(business_hours) <= 1000),
  inbox_recipient text CHECK (length(inbox_recipient) <= 200),
  reply_copy text CHECK (length(reply_copy) <= 1000),
  reply_copy_approved boolean NOT NULL DEFAULT false,
  services text[] NOT NULL DEFAULT '{}' CHECK (services <@ ARRAY['mctb', 'ai_voice', 'webform', 'reviews', 'custom']::text[]),
  custom_service text CHECK (length(custom_service) <= 500),
  website_platform text CHECK (length(website_platform) <= 120),
  website_access text NOT NULL DEFAULT 'not_needed' CHECK (website_access IN ('not_needed', 'requested', 'invited', 'accepted', 'removed')),
  registration_status text NOT NULL DEFAULT 'not_started' CHECK (registration_status IN ('not_started', 'brand_submitted', 'campaign_submitted', 'approved', 'rejected', 'not_required')),
  registration_reference text CHECK (registration_reference ~ '^[A-Za-z0-9_-]{1,64}$'),
  setup_meeting_at timestamptz,
  tests_passed text[] NOT NULL DEFAULT '{}' CHECK (tests_passed <@ ARRAY['caller_id', 'missed_call_text', 'voicemail_order', 'reply_routing', 'opt_out', 'ai_answer', 'webform', 'reviews']::text[]),
  go_live_status text NOT NULL DEFAULT 'not_live' CHECK (go_live_status IN ('not_live', 'live', 'paused')),
  went_live_on date,
  trial_start date,
  trial_end date,
  CHECK (trial_end IS NULL OR trial_start IS NULL OR trial_end >= trial_start),
  CHECK (go_live_status <> 'live' OR went_live_on IS NOT NULL),
  -- Optimistic concurrency: every save names the version it edited.
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL REFERENCES profiles(id),
  updated_by uuid NOT NULL REFERENCES profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS lead_onboarding_updated_idx ON lead_onboarding (updated_at DESC);

ALTER TABLE lead_onboarding ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE lead_onboarding FROM PUBLIC;
-- Supabase client roles. Conditional so the same file runs where they do not exist.
DO $$
DECLARE role_name text;
BEGIN
  FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON TABLE lead_onboarding FROM %I', role_name);
  END LOOP;
END $$;

-- Rollback:
-- DROP TABLE IF EXISTS lead_onboarding;
