ALTER TABLE "users" ADD COLUMN "is_super_admin" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
-- The authenticated, verified SyncCOS owner account in the existing WPR production workspace.
-- No automatic promotion of other administrators; deployments without this exact account fail closed.
UPDATE "users" SET "is_super_admin"=true WHERE "id"='cf198192-5d7b-4f0c-b655-2c7250f99922' AND "active"=true AND "role"='admin';
--> statement-breakpoint
CREATE UNIQUE INDEX "users_single_super_admin" ON "users" ("is_super_admin") WHERE "is_super_admin";
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_super_admin_active" CHECK (NOT "is_super_admin" OR ("active" AND "role"='admin'));
