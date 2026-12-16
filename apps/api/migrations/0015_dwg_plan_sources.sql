ALTER TABLE plan_files
  ADD COLUMN dwg_sha256 text,
  ADD COLUMN cad_sheets jsonb,
  ADD CONSTRAINT plan_files_project_id_dwg_sha256_unique UNIQUE (project_id, dwg_sha256);
