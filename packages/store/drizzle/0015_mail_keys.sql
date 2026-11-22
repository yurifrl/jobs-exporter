-- Hand-written (drizzle-kit generate --custom). drizzle-kit does not track
-- these, so later `generate` neither repeats nor drops them.
-- If a feature package ever declares one of these keys in its own
-- tables.ts, remove it here in the same change, or the next migration fails.
--
-- Foreign keys between packages. The packages never import each other, so the
-- table files leave them out (see 0001_cross_package_keys.sql).
--
-- Deleting a submission deletes its linked threads and its drafts.
ALTER TABLE "submission_threads" ADD CONSTRAINT "submission_threads_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_drafts" ADD CONSTRAINT "mail_drafts_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE cascade ON UPDATE no action;
