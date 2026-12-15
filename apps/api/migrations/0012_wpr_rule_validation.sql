CREATE TABLE wpr_validation_cases (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  prompt text NOT NULL,
  baseline_id uuid NOT NULL REFERENCES floor_revisions(id),
  reference_id uuid NOT NULL REFERENCES floor_revisions(id),
  sheet_id uuid NOT NULL REFERENCES plan_sheets(id),
  checksum text NOT NULL,
  page integer NOT NULL CHECK (page > 0),
  authored_by uuid NOT NULL REFERENCES users(id),
  request_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (baseline_id <> reference_id)
);
--> statement-breakpoint
CREATE TABLE wpr_validations (
  id uuid PRIMARY KEY,
  sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  version_id uuid NOT NULL REFERENCES wpr_rule_versions(id),
  model text NOT NULL,
  case_ids jsonb NOT NULL,
  outcomes jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'passed', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  lease_until timestamptz,
  fencing_token uuid,
  requested_by uuid NOT NULL REFERENCES users(id),
  request_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX wpr_validations_by_version ON wpr_validations (version_id, sequence DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX wpr_validation_one_active ON wpr_validations (version_id) WHERE status IN ('queued','running');
--> statement-breakpoint
CREATE TABLE wpr_rule_activations (
  rule_id uuid PRIMARY KEY REFERENCES wpr_rules(id),
  validation_id uuid NOT NULL REFERENCES wpr_validations(id),
  activated_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE wpr_rule_activation_receipts (
  id uuid PRIMARY KEY,
  rule_id uuid NOT NULL REFERENCES wpr_rules(id),
  validation_id uuid NOT NULL REFERENCES wpr_validations(id),
  activated_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TRIGGER wpr_validation_cases_immutable
BEFORE UPDATE OR DELETE ON wpr_validation_cases
FOR EACH ROW EXECUTE FUNCTION refuse_immutable_change();
