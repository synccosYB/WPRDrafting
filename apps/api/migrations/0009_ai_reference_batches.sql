ALTER TABLE ai_jobs ADD COLUMN batches jsonb NOT NULL DEFAULT '[]'::jsonb;
