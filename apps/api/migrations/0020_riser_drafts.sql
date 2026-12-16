CREATE TABLE project_riser_drafts (
  id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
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

ALTER TABLE floor_revisions ADD COLUMN riser_draft_id uuid REFERENCES project_riser_drafts(id);
