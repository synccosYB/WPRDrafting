CREATE TABLE floor_working_drafts (
  floor_id uuid NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version uuid NOT NULL,
  base_revision integer NOT NULL,
  mapping_version integer NOT NULL,
  calibration_id integer,
  content jsonb NOT NULL,
  PRIMARY KEY (floor_id, actor_id)
);
