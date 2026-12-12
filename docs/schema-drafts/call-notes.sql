-- Draft only. Parent applies after review. Do not run against production from the app.
-- User-authored call notes. Do not copy leads.notes into this column.

ALTER TABLE leads ADD COLUMN IF NOT EXISTS call_notes text;
