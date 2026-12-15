ALTER TABLE ai_jobs
  DROP CONSTRAINT ai_jobs_status_check,
  DROP CONSTRAINT ai_jobs_check,
  ADD CONSTRAINT ai_jobs_status_check
    CHECK (status IN ('queued','running','batch_queued','batch_running','succeeded','failed')),
  ADD CONSTRAINT ai_jobs_lease_check
    CHECK ((status IN ('running','batch_running')) = (lease_until IS NOT NULL AND fencing_token IS NOT NULL));
--> statement-breakpoint
CREATE INDEX ai_jobs_batch_queue ON ai_jobs (available_at, created_at, id)
  WHERE status IN ('batch_queued','batch_running');
--> statement-breakpoint
DROP INDEX ai_jobs_one_active_floor;
--> statement-breakpoint
CREATE UNIQUE INDEX ai_jobs_one_active_floor ON ai_jobs (floor_id, actor_id)
  WHERE status IN ('queued','running','batch_queued','batch_running');
