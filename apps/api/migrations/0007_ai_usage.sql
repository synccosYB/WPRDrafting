ALTER TABLE ai_jobs
  ADD COLUMN charge_nano_usd bigint CHECK (charge_nano_usd >= 0),
  ADD COLUMN completed_at timestamptz;
--> statement-breakpoint
ALTER TABLE ai_usage
  ADD COLUMN complete boolean NOT NULL DEFAULT true,
  ADD COLUMN provider_cost_nano_usd bigint CHECK (provider_cost_nano_usd >= 0);
