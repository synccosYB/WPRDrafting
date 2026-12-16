CREATE TABLE project_heating_settings (
  project_id uuid NOT NULL REFERENCES projects(id),
  version integer NOT NULL CHECK (version > 0),
  mode text NOT NULL CHECK (mode in ('central','individual')),
  actor_id uuid NOT NULL REFERENCES users(id),
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project_id,version),
  UNIQUE(actor_id,request_id)
);
