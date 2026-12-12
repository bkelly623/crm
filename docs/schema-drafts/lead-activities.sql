-- Draft only. Parent applies after review. Do not run against production from the app.
-- Human-asserted lead activity. A row records that a person says they emailed the
-- lead outside the CRM; the CRM sends nothing and never rewrites calls or call_intents.
-- Server-only, like list_passes: RLS on with no client policy and no client grants.
-- The app reads and writes through its privileged Prisma connection (table owner).

CREATE TABLE IF NOT EXISTS lead_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id text NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('email_sent_manual')),
  -- Browser-generated per click, so a retried POST after a timeout cannot write twice.
  client_key uuid NOT NULL UNIQUE,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS lead_activities_lead_occurred_idx ON lead_activities (lead_id, occurred_at DESC, id);

ALTER TABLE lead_activities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE lead_activities FROM PUBLIC;
-- Supabase client roles. Conditional so the same file runs where they do not exist.
DO $$
DECLARE role_name text;
BEGIN
  FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON TABLE lead_activities FROM %I', role_name);
  END LOOP;
END $$;

-- Rollback:
-- DROP TABLE IF EXISTS lead_activities;
