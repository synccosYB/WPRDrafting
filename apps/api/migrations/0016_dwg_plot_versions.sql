CREATE TABLE plan_plot_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES plan_files(id),
  renderer_version text NOT NULL,
  sha256 text NOT NULL,
  storage_key text NOT NULL,
  generated_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (file_id, renderer_version)
);
--> statement-breakpoint
ALTER TABLE floor_revisions ADD COLUMN plot_version_id uuid REFERENCES plan_plot_versions(id);
--> statement-breakpoint
CREATE TRIGGER plan_plot_versions_immutable
BEFORE UPDATE OR DELETE ON plan_plot_versions
FOR EACH ROW EXECUTE FUNCTION refuse_immutable_change();
--> statement-breakpoint
CREATE TRIGGER plan_plot_versions_no_truncate
BEFORE TRUNCATE ON plan_plot_versions
FOR EACH STATEMENT EXECUTE FUNCTION refuse_immutable_change();
