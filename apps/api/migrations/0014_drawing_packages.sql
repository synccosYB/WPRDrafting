CREATE TABLE drawing_packages (
  floor_id uuid NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version uuid NOT NULL,
  drawing jsonb NOT NULL,
  PRIMARY KEY (floor_id, actor_id)
);
