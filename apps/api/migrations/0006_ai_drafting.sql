CREATE TABLE ai_jobs (
  id uuid PRIMARY KEY,
  floor_id uuid NOT NULL REFERENCES floors(id),
  actor_id uuid NOT NULL REFERENCES users(id),
  prompt text NOT NULL,
  pin jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  fencing_token uuid,
  result jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'running') = (lease_until IS NOT NULL AND fencing_token IS NOT NULL)),
  CHECK ((status = 'succeeded') = (result IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX ai_jobs_queue ON ai_jobs (created_at, id) WHERE status IN ('queued','running');
--> statement-breakpoint
CREATE INDEX ai_jobs_history ON ai_jobs (floor_id, actor_id, created_at DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX ai_jobs_one_active_floor ON ai_jobs (floor_id, actor_id) WHERE status IN ('queued','running');
--> statement-breakpoint
CREATE TABLE ai_decisions (
  job_id uuid PRIMARY KEY REFERENCES ai_jobs(id),
  decision text NOT NULL CHECK (decision IN ('applied','discarded')),
  review jsonb,
  revision_id uuid REFERENCES floor_revisions(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((decision = 'applied') = (review IS NOT NULL AND revision_id IS NOT NULL))
);
--> statement-breakpoint
CREATE TRIGGER ai_decisions_immutable BEFORE UPDATE OR DELETE ON ai_decisions
FOR EACH ROW EXECUTE FUNCTION refuse_immutable_change();
--> statement-breakpoint
CREATE TRIGGER ai_decisions_no_truncate BEFORE TRUNCATE ON ai_decisions
FOR EACH STATEMENT EXECUTE FUNCTION refuse_immutable_change();
--> statement-breakpoint
CREATE TABLE ai_usage (
  job_id uuid PRIMARY KEY REFERENCES ai_jobs(id),
  provider_request_id text NOT NULL,
  input_tokens integer NOT NULL CHECK (input_tokens >= 0),
  output_tokens integer NOT NULL CHECK (output_tokens >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
