CREATE TABLE generated_submissions (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sheet_id uuid NOT NULL REFERENCES plan_sheets(id) ON DELETE CASCADE,
  viewport text NOT NULL,
  fingerprint text NOT NULL,
  title text NOT NULL,
  snapshot jsonb NOT NULL,
  submitted_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sheet_id, viewport, fingerprint)
);
CREATE INDEX generated_submissions_project ON generated_submissions (project_id, created_at DESC);
CREATE TABLE generated_decisions (
  id uuid PRIMARY KEY,
  submission_id uuid NOT NULL UNIQUE REFERENCES generated_submissions(id) ON DELETE CASCADE,
  reviewer_id uuid NOT NULL REFERENCES users(id),
  decision text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
