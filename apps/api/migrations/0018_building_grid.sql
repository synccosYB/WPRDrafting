ALTER TABLE floor_calibrations ADD COLUMN grid_evidence jsonb;
--> statement-breakpoint
CREATE TABLE project_grids (
  project_id uuid PRIMARY KEY REFERENCES projects(id),
  reference_floor_id uuid NOT NULL REFERENCES floors(id),
  reference_calibration_id integer NOT NULL REFERENCES floor_calibrations(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
