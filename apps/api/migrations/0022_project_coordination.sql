CREATE TABLE project_coordination_revisions (
  project_id uuid NOT NULL REFERENCES projects(id),
  version integer NOT NULL CHECK (version > 0),
  source_snapshot_key text NOT NULL,
  draft jsonb NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  request_id uuid NOT NULL,
  payload_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project_id,version),
  UNIQUE(actor_id,request_id)
);
--> statement-breakpoint
CREATE TRIGGER project_coordination_revisions_immutable
BEFORE UPDATE OR DELETE ON project_coordination_revisions
FOR EACH ROW EXECUTE FUNCTION refuse_immutable_change();
--> statement-breakpoint
CREATE TRIGGER project_coordination_revisions_no_truncate
BEFORE TRUNCATE ON project_coordination_revisions
FOR EACH STATEMENT EXECUTE FUNCTION refuse_immutable_change();
