CREATE TABLE drawing_clarifications (
 project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 sheet_id uuid NOT NULL REFERENCES plan_sheets(id) ON DELETE CASCADE,
 source text NOT NULL,
 version integer NOT NULL CHECK (version > 0),
 question text NOT NULL,
 decision jsonb,
 actor_id uuid NOT NULL REFERENCES users(id),
 request_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (project_id,sheet_id,source,version),
 UNIQUE (actor_id,request_id)
);
