CREATE TABLE plumbing_studies (project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, study jsonb NOT NULL);
