CREATE TABLE project_coordination_proposal_decisions (
  project_id uuid NOT NULL REFERENCES projects(id),
  proposal_id text NOT NULL,
  source_pin text NOT NULL,
  base_version integer NOT NULL CHECK(base_version >= 0),
  proposal jsonb NOT NULL,
  decision text NOT NULL,
  reason text NOT NULL,
  applied_version integer,
  actor_id uuid NOT NULL REFERENCES users(id),
  request_id uuid NOT NULL,
  payload_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project_id,proposal_id),
  UNIQUE(actor_id,request_id),
  FOREIGN KEY(project_id,applied_version) REFERENCES project_coordination_revisions(project_id,version),
  CHECK((decision='dismiss' AND applied_version IS NULL) OR
        (decision='apply' AND applied_version IS NOT NULL AND applied_version=base_version+1))
);
--> statement-breakpoint
CREATE INDEX coordination_proposal_history_idx ON project_coordination_proposal_decisions(project_id,created_at);
--> statement-breakpoint
CREATE TRIGGER project_coordination_proposal_decisions_immutable
BEFORE UPDATE OR DELETE ON project_coordination_proposal_decisions
FOR EACH ROW EXECUTE FUNCTION refuse_immutable_change();
--> statement-breakpoint
CREATE TRIGGER project_coordination_proposal_decisions_no_truncate
BEFORE TRUNCATE ON project_coordination_proposal_decisions
FOR EACH STATEMENT EXECUTE FUNCTION refuse_immutable_change();
