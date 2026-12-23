CREATE TABLE symbol_reviews (
  sheet_id uuid NOT NULL REFERENCES plan_sheets(id) ON DELETE CASCADE,
  source text NOT NULL,
  viewport text NOT NULL,
  handle text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  code text NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(sheet_id,source,viewport,handle,version)
);
