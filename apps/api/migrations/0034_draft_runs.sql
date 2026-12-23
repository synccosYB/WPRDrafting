CREATE TABLE draft_runs (
  sheet_id uuid NOT NULL REFERENCES plan_sheets(id) ON DELETE CASCADE,
  viewport text NOT NULL,
  fingerprint text NOT NULL,
  stages jsonb NOT NULL,
  PRIMARY KEY (sheet_id, viewport)
);
