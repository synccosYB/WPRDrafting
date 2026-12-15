CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  name text NOT NULL,
  role text NOT NULL CONSTRAINT users_role_valid CHECK (role IN ('drafter', 'admin')),
  password_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX users_active_email_unique ON users (lower(email)) WHERE active;
--> statement-breakpoint
CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  address text,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE floors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects (id),
  name text NOT NULL,
  mapping_version integer NOT NULL DEFAULT 0 CONSTRAINT floor_mapping_version_valid CHECK (mapping_version >= 0),
  source_page_id uuid UNIQUE,
  source_version integer,
  source_checksum text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT floor_source_complete CHECK (
    (source_page_id IS NULL AND source_version IS NULL AND source_checksum IS NULL)
    OR (source_page_id IS NOT NULL AND source_version IS NOT NULL AND source_version > 0 AND source_checksum IS NOT NULL)
  )
);
--> statement-breakpoint
CREATE TABLE floor_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  floor_id uuid NOT NULL REFERENCES floors (id),
  number integer NOT NULL,
  objects jsonb NOT NULL,
  underlay jsonb NOT NULL,
  transform jsonb,
  source_checksum text,
  mapping_version integer NOT NULL,
  saved_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT floor_revisions_floor_number_unique UNIQUE (floor_id, number),
  CONSTRAINT floor_revision_number_valid CHECK (number > 0 AND mapping_version >= 0)
);
--> statement-breakpoint
CREATE TABLE request_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users (id),
  payload_hash text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT request_receipts_actor_request_unique UNIQUE (actor_id, request_id)
);
