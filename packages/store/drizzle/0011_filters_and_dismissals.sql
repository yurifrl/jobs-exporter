-- Hand-written (drizzle-kit generate --custom), like 0001_cross_package_keys.sql.
-- D72, slice 2: searches become filters.
--
-- `searches` becomes `filters` and `search_postings` becomes `filter_postings`,
-- renamed in place: rows, IDs and foreign keys stay, and each constraint,
-- index and sequence keeps working under a new name. `runs.search_id` becomes
-- `runs.filter_id`. The tables are declared in @exporter/filters and
-- @exporter/runs.
--
-- The filter loses `identifier`, its `remote` becomes `workplace` (`only`
-- becomes `remote`) and `record_cap` becomes `cap`. `filter_postings` gets
-- `loose` and `runs` gets `loose`. `filter_dismissals` is new; its foreign key
-- to `raw_postings`, in another package, is added here.
--
-- The three views read the renamed tables, so they are dropped first and
-- created again at the end. The view SQL below is also in
-- packages/store/src/views.ts (`views.test.ts` checks the two agree).
DROP VIEW "visible_classifications";--> statement-breakpoint
DROP VIEW "visible_jobs";--> statement-breakpoint
DROP VIEW "postings";--> statement-breakpoint
ALTER TABLE "searches" RENAME TO "filters";--> statement-breakpoint
ALTER SEQUENCE "searches_id_seq" RENAME TO "filters_id_seq";--> statement-breakpoint
ALTER INDEX "searches_pkey" RENAME TO "filters_pkey";--> statement-breakpoint
ALTER TABLE "filters" DROP CONSTRAINT "searches_identifier_unique";--> statement-breakpoint
ALTER TABLE "filters" DROP COLUMN "identifier";--> statement-breakpoint
ALTER TABLE "filters" RENAME COLUMN "remote" TO "workplace";--> statement-breakpoint
UPDATE "filters" SET "workplace" = 'remote' WHERE "workplace" = 'only';--> statement-breakpoint
ALTER TABLE "filters" RENAME COLUMN "record_cap" TO "cap";--> statement-breakpoint
ALTER TABLE "search_postings" RENAME TO "filter_postings";--> statement-breakpoint
ALTER TABLE "filter_postings" RENAME COLUMN "search_id" TO "filter_id";--> statement-breakpoint
ALTER TABLE "filter_postings" RENAME CONSTRAINT "search_postings_search_id_posting_id_pk" TO "filter_postings_filter_id_posting_id_pk";--> statement-breakpoint
ALTER TABLE "filter_postings" RENAME CONSTRAINT "search_postings_search_id_searches_id_fk" TO "filter_postings_filter_id_filters_id_fk";--> statement-breakpoint
ALTER TABLE "filter_postings" RENAME CONSTRAINT "search_postings_posting_id_raw_postings_id_fk" TO "filter_postings_posting_id_raw_postings_id_fk";--> statement-breakpoint
ALTER TABLE "filter_postings" RENAME CONSTRAINT "search_postings_first_run_id_runs_id_fk" TO "filter_postings_first_run_id_runs_id_fk";--> statement-breakpoint
ALTER INDEX "search_postings_posting_id_idx" RENAME TO "filter_postings_posting_id_idx";--> statement-breakpoint
ALTER TABLE "filter_postings" ADD COLUMN "loose" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" RENAME COLUMN "search_id" TO "filter_id";--> statement-breakpoint
ALTER TABLE "runs" RENAME CONSTRAINT "runs_search_id_searches_id_fk" TO "runs_filter_id_filters_id_fk";--> statement-breakpoint
ALTER INDEX "runs_search_id_idx" RENAME TO "runs_filter_id_idx";--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "loose" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE TABLE "filter_dismissals" (
	"filter_id" integer NOT NULL,
	"posting_id" integer NOT NULL,
	"dismissed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "filter_dismissals_filter_id_posting_id_pk" PRIMARY KEY("filter_id","posting_id")
);--> statement-breakpoint
ALTER TABLE "filter_dismissals" ADD CONSTRAINT "filter_dismissals_filter_id_filters_id_fk" FOREIGN KEY ("filter_id") REFERENCES "public"."filters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "filter_dismissals" ADD CONSTRAINT "filter_dismissals_posting_id_raw_postings_id_fk" FOREIGN KEY ("posting_id") REFERENCES "public"."raw_postings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "filter_dismissals_posting_id_idx" ON "filter_dismissals" ("posting_id");--> statement-breakpoint
CREATE VIEW "postings" AS
SELECT r.*, f."filter_ids"
FROM "raw_postings" r
CROSS JOIN LATERAL (
	SELECT array_agg(fp."filter_id" ORDER BY fp."filter_id") AS "filter_ids"
	FROM "filter_postings" fp
	JOIN "filters" fl ON fl."id" = fp."filter_id"
	WHERE fp."posting_id" = r."id" AND fl."enabled"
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
