CREATE TABLE project_riser_drafts (
  project_id uuid NOT NULL REFERENCES projects(id),
  version integer NOT NULL CHECK (version > 0),
  actor_id uuid NOT NULL REFERENCES users(id),
  request_id uuid NOT NULL,
  payload_hash text NOT NULL,
  draft jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project_id,version),
  UNIQUE(actor_id,request_id)
);
