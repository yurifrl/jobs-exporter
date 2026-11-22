-- Hand-written (drizzle-kit generate --custom), like 0001_cross_package_keys.sql.
-- D72, slice 4: retention. The table and the columns are declared in
-- @exporter/postings.
--
-- `raw_retention` is new: one row, the TTL in days (7), changed at run time.
-- `raw_postings` gains `keep` (a row kept by hand is never expired) and
-- `expired_at` (a row that expired keeps its ID, source, source posting ID,
-- title, company, job, classification and dismissals; its description,
-- payloads and links are dropped, and the `postings` view leaves it out).
--
-- On the day this ships every existing row gets `last_seen_at` set to now, so
-- nothing can expire in the first TTL window after the upgrade.
--
-- The three views are dropped first and created again at the end: `postings`
-- is `SELECT r.*`, which Postgres expands when the view is created, so it
-- must be created again to hold the new columns. The view SQL below is also
-- in packages/store/src/views.ts (`views.test.ts` checks the two agree).
DROP VIEW "visible_classifications";--> statement-breakpoint
DROP VIEW "visible_jobs";--> statement-breakpoint
DROP VIEW "postings";--> statement-breakpoint
CREATE TABLE "raw_retention" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"ttl_days" integer DEFAULT 7 NOT NULL,
	CONSTRAINT "raw_retention_single_row_check" CHECK ("raw_retention"."id" = 1),
	CONSTRAINT "raw_retention_ttl_days_check" CHECK ("raw_retention"."ttl_days" between 1 and 365)
);--> statement-breakpoint
INSERT INTO "raw_retention" ("id", "ttl_days") VALUES (1, 7);--> statement-breakpoint
ALTER TABLE "raw_postings" ADD COLUMN "keep" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "raw_postings" ADD COLUMN "expired_at" timestamp with time zone;--> statement-breakpoint
UPDATE "raw_postings" SET "last_seen_at" = now();--> statement-breakpoint
CREATE VIEW "postings" AS
SELECT r.*, f."filter_ids"
FROM "raw_postings" r
CROSS JOIN LATERAL (
	SELECT array_agg(fp."filter_id" ORDER BY fp."filter_id") AS "filter_ids"
	FROM "filter_postings" fp
	JOIN "filters" fl ON fl."id" = fp."filter_id"
	WHERE fp."posting_id" = r."id" AND fl."enabled"
) f
WHERE r."expired_at" IS NULL AND f."filter_ids" IS NOT NULL;
--> statement-breakpoint
CREATE VIEW "visible_classifications" AS
SELECT c.*
FROM "posting_classifications" c
WHERE EXISTS (SELECT 1 FROM "postings" p WHERE p."id" = c."posting_id");
--> statement-breakpoint
CREATE VIEW "visible_jobs" AS
SELECT j.*
FROM "jobs" j
WHERE EXISTS (SELECT 1 FROM "postings" p WHERE p."job_id" = j."id");
