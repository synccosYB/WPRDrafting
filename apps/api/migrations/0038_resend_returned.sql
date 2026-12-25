ALTER TABLE generated_submissions ADD COLUMN attempt integer NOT NULL DEFAULT 1 CHECK (attempt > 0);
--> statement-breakpoint
ALTER TABLE generated_submissions DROP CONSTRAINT generated_submissions_sheet_id_viewport_fingerprint_key;
--> statement-breakpoint
ALTER TABLE generated_submissions ADD CONSTRAINT generated_submissions_attempt_key UNIQUE (sheet_id, viewport, fingerprint, attempt);
