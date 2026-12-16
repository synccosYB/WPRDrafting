-- Version pointers belong to each immutable draft event; legacy drafts start a new history.
ALTER TABLE project_riser_drafts ADD COLUMN history jsonb;
