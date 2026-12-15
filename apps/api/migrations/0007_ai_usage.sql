ALTER TABLE ai_jobs
  ADD COLUMN quoted_price_cents integer CHECK (quoted_price_cents >= 0),
  ADD COLUMN charge_cents integer CHECK (charge_cents >= 0),
  ADD COLUMN completed_at timestamptz;
--> statement-breakpoint
ALTER TABLE ai_usage ADD COLUMN complete boolean NOT NULL DEFAULT true;
