CREATE TABLE plan_acceptance (
  floor_revision_id uuid PRIMARY KEY REFERENCES floor_revisions(id),
  version uuid NOT NULL,
  checks jsonb NOT NULL CHECK (jsonb_typeof(checks) = 'array' AND jsonb_array_length(checks) <= 50),
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT now()
);
