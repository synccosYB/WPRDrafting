CREATE TABLE room_engineering (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sheet_id uuid NOT NULL REFERENCES plan_sheets(id) ON DELETE CASCADE,
  source text NOT NULL,
  viewport text NOT NULL,
  handle text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  basis jsonb NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id,sheet_id,source,viewport,handle,version),
  UNIQUE (actor_id,request_id)
);
