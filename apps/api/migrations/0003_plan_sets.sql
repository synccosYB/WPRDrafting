CREATE TABLE plan_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects (id),
  name text NOT NULL,
  content_type text NOT NULL DEFAULT 'application/pdf',
  size integer NOT NULL CHECK (size BETWEEN 1 AND 104857600),
  sha256 char(64) NOT NULL,
  storage_key text NOT NULL UNIQUE,
  uploaded_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, sha256)
);
--> statement-breakpoint
CREATE TABLE plan_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects (id),
  file_id uuid NOT NULL UNIQUE REFERENCES plan_files (id),
  page_count integer NOT NULL CHECK (page_count BETWEEN 1 AND 200),
  index_version integer NOT NULL DEFAULT 1 CHECK (index_version > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX plan_sets_project_idx ON plan_sets (project_id, created_at);
--> statement-breakpoint
CREATE TABLE plan_sheets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_set_id uuid NOT NULL REFERENCES plan_sets (id),
  page integer NOT NULL CHECK (page > 0),
  width_points double precision NOT NULL CHECK (width_points > 0),
  height_points double precision NOT NULL CHECK (height_points > 0),
  sheet_number text,
  title text,
  purpose text NOT NULL DEFAULT 'unknown' CHECK (purpose IN ('floor_plan', 'reflected_ceiling', 'section', 'detail', 'schedule', 'cover', 'other', 'unknown')),
  floor_range text,
  read_from_plan jsonb NOT NULL DEFAULT '{}',
  reviewed_by uuid REFERENCES users (id),
  reviewed_at timestamptz,
  review_version integer NOT NULL DEFAULT 0 CHECK (review_version >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_set_id, page)
);
--> statement-breakpoint
CREATE TABLE plan_uploads (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects (id),
  actor_id uuid NOT NULL REFERENCES users (id),
  name text NOT NULL,
  total integer NOT NULL CHECK (total BETWEEN 1 AND 104857600),
  received integer NOT NULL DEFAULT 0 CHECK (received >= 0 AND received <= total),
  plan_set_id uuid REFERENCES plan_sets (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE sheet_review_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES users (id),
  request_id uuid NOT NULL,
  payload_hash text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (actor_id, request_id)
);
--> statement-breakpoint
CREATE TABLE plan_upload_chunks (
  upload_id uuid NOT NULL REFERENCES plan_uploads (id),
  byte_offset integer NOT NULL CHECK (byte_offset >= 0),
  sha256 char(64) NOT NULL,
  PRIMARY KEY (upload_id, byte_offset)
);
