CREATE TABLE ai_key_sync (
  key_id text PRIMARY KEY,
  lease uuid,
  due timestamptz NOT NULL,
  synced_at timestamptz,
  issue text
);
--> statement-breakpoint
CREATE TABLE ai_key_daily (
  key_id text NOT NULL REFERENCES ai_key_sync(key_id),
  day_start bigint NOT NULL,
  cost_nano bigint NOT NULL,
  inputs bigint,
  outputs bigint,
  requests bigint,
  PRIMARY KEY (key_id,day_start)
);
