-- Draft only. Parent applies after review. Do not run against production from the app.
-- Actor + named-list pass. Visits are canonical E.164 phones so duplicate leads are not redialed.
-- Client roles have no grants. RLS is enabled with no client policy.

CREATE TABLE IF NOT EXISTS list_passes (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  list_id text NOT NULL REFERENCES lead_lists(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz,
  UNIQUE (user_id, list_id, version)
);

CREATE UNIQUE INDEX IF NOT EXISTS list_passes_one_open
  ON list_passes (user_id, list_id) WHERE closed_at IS NULL;

CREATE TABLE IF NOT EXISTS list_pass_visits (
  pass_id uuid NOT NULL REFERENCES list_passes(id) ON DELETE CASCADE,
  phone text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  lead_id text NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (reason IN ('attempt', 'skip')),
  intent_id uuid REFERENCES call_intents(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (pass_id, phone)
);

CREATE INDEX IF NOT EXISTS list_pass_visits_lead ON list_pass_visits (lead_id);

ALTER TABLE list_passes ENABLE ROW LEVEL SECURITY;
ALTER TABLE list_pass_visits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE list_passes FROM anon, authenticated;
REVOKE ALL ON TABLE list_pass_visits FROM anon, authenticated;
