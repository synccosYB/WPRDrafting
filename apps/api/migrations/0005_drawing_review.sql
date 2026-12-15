CREATE TABLE review_submissions (
  id uuid PRIMARY KEY,
  floor_revision_id uuid NOT NULL UNIQUE REFERENCES floor_revisions(id),
  submitted_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE review_decisions (
  id uuid PRIMARY KEY,
  submission_id uuid NOT NULL UNIQUE REFERENCES review_submissions(id),
  reviewer_id uuid NOT NULL REFERENCES users(id),
  decision text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  reason text CHECK (char_length(reason) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (decision <> 'rejected' OR (reason IS NOT NULL AND btrim(reason) <> ''))
);
--> statement-breakpoint
CREATE FUNCTION enforce_independent_drawing_review() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM review_submissions s JOIN floor_revisions r ON r.id = s.floor_revision_id
    WHERE s.id = NEW.submission_id AND NEW.reviewer_id IN (r.saved_by, s.submitted_by)
  ) THEN
    RAISE EXCEPTION 'A reviewer cannot decide on a revision they saved or submitted' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER review_decisions_independent BEFORE INSERT ON review_decisions
FOR EACH ROW EXECUTE FUNCTION enforce_independent_drawing_review();
--> statement-breakpoint
CREATE TRIGGER review_submissions_immutable BEFORE UPDATE OR DELETE ON review_submissions
FOR EACH ROW EXECUTE FUNCTION refuse_immutable_change();
--> statement-breakpoint
CREATE TRIGGER review_decisions_immutable BEFORE UPDATE OR DELETE ON review_decisions
FOR EACH ROW EXECUTE FUNCTION refuse_immutable_change();
--> statement-breakpoint
CREATE TRIGGER review_submissions_no_truncate BEFORE TRUNCATE ON review_submissions
FOR EACH STATEMENT EXECUTE FUNCTION refuse_immutable_change();
--> statement-breakpoint
CREATE TRIGGER review_decisions_no_truncate BEFORE TRUNCATE ON review_decisions
FOR EACH STATEMENT EXECUTE FUNCTION refuse_immutable_change();
