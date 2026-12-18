CREATE TABLE "coordination_ai_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "project_id" uuid NOT NULL REFERENCES "projects"("id"),
  "actor_id" uuid NOT NULL REFERENCES "users"("id"),
  "request_id" uuid NOT NULL,
  "fingerprint" text NOT NULL,
  "source_pin" text NOT NULL,
  "base_version" integer NOT NULL CHECK ("base_version">=0),
  "candidate_pin" text NOT NULL,
  "model" text NOT NULL,
  "prompt" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("actor_id","request_id"),
  UNIQUE ("project_id","fingerprint")
);
--> statement-breakpoint
CREATE INDEX "coordination_ai_project_date_idx" ON "coordination_ai_runs" ("project_id","created_at");
--> statement-breakpoint
CREATE TABLE "coordination_ai_results" (
  "run_id" uuid PRIMARY KEY REFERENCES "coordination_ai_runs"("id"),
  "status" text NOT NULL,
  "advice" jsonb,
  "provider_request_id" text,
  "input_tokens" integer,
  "output_tokens" integer,
  "provider_cost_nano_usd" bigint,
  "charge_nano_usd" bigint,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "coordination_ai_result_valid" CHECK (("status"='succeeded' AND "advice" IS NOT NULL) OR ("status"='failed' AND "advice" IS NULL))
);
