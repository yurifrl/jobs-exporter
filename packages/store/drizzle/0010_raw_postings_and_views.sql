-- Hand-written (drizzle-kit generate --custom), like 0001_cross_package_keys.sql.
-- D72, slice 1: the raw layer and the `postings` view.
--
-- `postings` becomes `raw_postings`, renamed in place: rows, IDs, foreign keys
-- and indexes stay, and each keeps working under a new name. Then `postings`
-- is created again as a view (the postings an enabled search links to), and
-- two more views hold the classifications and jobs of those postings only.
-- The table and its constraints are declared in @exporter/postings; the view
-- SQL below is also in packages/store/src/views.ts (`views.test.ts` checks
-- the two agree).
--
-- The submission manager's key from `submissions` to `postings` (0009) follows
-- the rename; only its name changes, here, like the other keys to postings.
ALTER TABLE "postings" RENAME TO "raw_postings";--> statement-breakpoint
ALTER SEQUENCE "postings_id_seq" RENAME TO "raw_postings_id_seq";--> statement-breakpoint
ALTER INDEX "postings_pkey" RENAME TO "raw_postings_pkey";--> statement-breakpoint
ALTER TABLE "raw_postings" RENAME CONSTRAINT "postings_source_posting_unique" TO "raw_postings_source_posting_unique";--> statement-breakpoint
ALTER TABLE "raw_postings" RENAME CONSTRAINT "postings_workplace_check" TO "raw_postings_workplace_check";--> statement-breakpoint
ALTER TABLE "raw_postings" RENAME CONSTRAINT "postings_posted_precision_check" TO "raw_postings_posted_precision_check";--> statement-breakpoint
ALTER TABLE "raw_postings" RENAME CONSTRAINT "postings_remote_scope_check" TO "raw_postings_remote_scope_check";--> statement-breakpoint
ALTER TABLE "raw_postings" RENAME CONSTRAINT "postings_job_id_jobs_id_fk" TO "raw_postings_job_id_jobs_id_fk";--> statement-breakpoint
ALTER TABLE "posting_origins" RENAME CONSTRAINT "posting_origins_posting_id_postings_id_fk" TO "posting_origins_posting_id_raw_postings_id_fk";--> statement-breakpoint
ALTER TABLE "search_postings" RENAME CONSTRAINT "search_postings_posting_id_postings_id_fk" TO "search_postings_posting_id_raw_postings_id_fk";--> statement-breakpoint
ALTER TABLE "posting_classifications" RENAME CONSTRAINT "posting_classifications_posting_id_postings_id_fk" TO "posting_classifications_posting_id_raw_postings_id_fk";--> statement-breakpoint
ALTER TABLE "submissions" RENAME CONSTRAINT "submissions_posting_id_postings_id_fk" TO "submissions_posting_id_raw_postings_id_fk";--> statement-breakpoint
ALTER INDEX "postings_first_seen_at_idx" RENAME TO "raw_postings_first_seen_at_idx";--> statement-breakpoint
ALTER INDEX "postings_posted_at_idx" RENAME TO "raw_postings_posted_at_idx";--> statement-breakpoint
ALTER INDEX "postings_job_id_idx" RENAME TO "raw_postings_job_id_idx";--> statement-breakpoint
CREATE VIEW "postings" AS
SELECT r.*, f."filter_ids"
FROM "raw_postings" r
CROSS JOIN LATERAL (
	SELECT array_agg(sp."search_id" ORDER BY sp."search_id") AS "filter_ids"
	FROM "search_postings" sp
	JOIN "searches" s ON s."id" = sp."search_id"
	WHERE sp."posting_id" = r."id" AND s."enabled"
) f
WHERE f."filter_ids" IS NOT NULL;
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
