CREATE TABLE wpr_rules (
  id uuid PRIMARY KEY,
  title text NOT NULL,
  discipline text NOT NULL CHECK (discipline IN ('Plumbing', 'Mechanical', 'Sprinkler', 'Electrical', 'BIM')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE wpr_rule_versions (
  id uuid PRIMARY KEY,
  rule_id uuid NOT NULL REFERENCES wpr_rules(id),
  version integer NOT NULL CHECK (version > 0),
  instruction text NOT NULL,
  sheet_id uuid NOT NULL REFERENCES plan_sheets(id),
  source jsonb NOT NULL,
  authored_by uuid NOT NULL REFERENCES users(id),
  request_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_id, version)
);
--> statement-breakpoint
CREATE TRIGGER wpr_rule_versions_immutable
BEFORE UPDATE OR DELETE ON wpr_rule_versions
FOR EACH ROW EXECUTE FUNCTION refuse_immutable_change();
