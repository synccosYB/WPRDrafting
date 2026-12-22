CREATE TABLE mail_attempts (
 kind text NOT NULL, request_id uuid NOT NULL, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 provider_id uuid UNIQUE, state text NOT NULL DEFAULT 'Submitting', created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(kind,request_id)
);
--> statement-breakpoint
CREATE INDEX mail_latest ON mail_attempts(user_id,kind,created_at DESC);
--> statement-breakpoint
CREATE TABLE mail_receipts (
 event_id text PRIMARY KEY, provider_id uuid NOT NULL, state text NOT NULL, occurred_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX receipt_latest ON mail_receipts(provider_id,occurred_at DESC);
