CREATE TABLE service_heights (
  version integer PRIMARY KEY CHECK (version > 0),
  request_id uuid NOT NULL UNIQUE,
  heights jsonb NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
