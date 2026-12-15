CREATE FUNCTION refuse_immutable_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% records are immutable', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER floor_revisions_immutable
BEFORE UPDATE OR DELETE ON floor_revisions
FOR EACH ROW EXECUTE FUNCTION refuse_immutable_change();
--> statement-breakpoint
CREATE TRIGGER floor_revisions_no_truncate
BEFORE TRUNCATE ON floor_revisions
FOR EACH STATEMENT EXECUTE FUNCTION refuse_immutable_change();
--> statement-breakpoint
CREATE TRIGGER request_receipts_immutable
BEFORE UPDATE OR DELETE ON request_receipts
FOR EACH ROW EXECUTE FUNCTION refuse_immutable_change();
--> statement-breakpoint
CREATE TRIGGER request_receipts_no_truncate
BEFORE TRUNCATE ON request_receipts
FOR EACH STATEMENT EXECUTE FUNCTION refuse_immutable_change();
