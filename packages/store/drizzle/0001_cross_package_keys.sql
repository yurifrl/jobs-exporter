-- Hand-written (drizzle-kit generate --custom). drizzle-kit does not track
-- what is here, so a later `generate` neither repeats nor drops it. If a
-- feature package ever declares one of these keys or indexes in its own
-- tables.ts, remove it here in the same change, or the next migration fails.
--
-- The foreign keys between packages. The packages never import each other,
-- so their table files leave these out.
--
-- Deleting a search keeps its postings and its runs: `search_postings` rows
-- go with the search (ON DELETE CASCADE, declared in @exporter/searches) and
-- `runs.search_id` becomes null. Runs are the spending record and are never
-- deleted by the app, so the keys that point at them refuse a delete.
ALTER TABLE "search_postings" ADD CONSTRAINT "search_postings_posting_id_postings_id_fk" FOREIGN KEY ("posting_id") REFERENCES "public"."postings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_postings" ADD CONSTRAINT "search_postings_first_run_id_runs_id_fk" FOREIGN KEY ("first_run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_origins" ADD CONSTRAINT "posting_origins_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_search_id_searches_id_fk" FOREIGN KEY ("search_id") REFERENCES "public"."searches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- `posting_origins.posting_id -> postings.id` is in 0000_tables.sql: both
-- tables are in @exporter/postings, which declares it.
--
-- Indexes for the list operations and the foreign keys. Postings by source
-- use the unique index on (source, source_posting_id), whose first column is
-- source, so there is no separate one.
CREATE INDEX "postings_first_seen_at_idx" ON "postings" ("first_seen_at");--> statement-breakpoint
CREATE INDEX "postings_posted_at_idx" ON "postings" ("posted_at");--> statement-breakpoint
CREATE INDEX "postings_job_id_idx" ON "postings" ("job_id");--> statement-breakpoint
CREATE INDEX "runs_search_id_idx" ON "runs" ("search_id");--> statement-breakpoint
CREATE INDEX "runs_started_at_idx" ON "runs" ("started_at");--> statement-breakpoint
CREATE INDEX "runs_status_idx" ON "runs" ("status");--> statement-breakpoint
CREATE INDEX "search_postings_posting_id_idx" ON "search_postings" ("posting_id");--> statement-breakpoint
CREATE INDEX "posting_origins_posting_id_idx" ON "posting_origins" ("posting_id");--> statement-breakpoint
CREATE INDEX "posting_origins_run_id_idx" ON "posting_origins" ("run_id");
