ALTER TABLE plan_sheets ADD COLUMN setup_evidence jsonb;
--> statement-breakpoint
CREATE TABLE floor_detail_confirmations (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  floor_id uuid NOT NULL REFERENCES floors (id),
  mapping_version integer NOT NULL CHECK (mapping_version > 0),
  source_page_id uuid NOT NULL REFERENCES plan_sheets (id),
  decisions jsonb NOT NULL,
  evidence jsonb NOT NULL,
  confirmed_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX floor_details_mapping_idx ON floor_detail_confirmations (floor_id, mapping_version, id DESC);
--> statement-breakpoint
CREATE TABLE floor_calibrations (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  floor_id uuid NOT NULL REFERENCES floors (id),
  mapping_version integer NOT NULL CHECK (mapping_version > 0),
  source_page_id uuid NOT NULL REFERENCES plan_sheets (id),
  transform jsonb NOT NULL,
  inputs jsonb NOT NULL,
  verification jsonb NOT NULL,
  confirmed_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX floor_calibrations_mapping_idx ON floor_calibrations (floor_id, mapping_version, id DESC);
--> statement-breakpoint
CREATE TABLE floor_setup_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES users (id),
  request_id uuid NOT NULL,
  payload_hash text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (actor_id, request_id)
);
