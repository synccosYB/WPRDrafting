-- A typical sheet can be linked to several independent floors.
ALTER TABLE floors DROP CONSTRAINT floors_source_page_id_key;
--> statement-breakpoint
CREATE INDEX floors_source_page_idx ON floors (source_page_id);
