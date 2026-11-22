-- Hand-written (drizzle-kit generate --custom). drizzle-kit does not track
-- these, so later `generate` neither repeats nor drops them.
-- If a feature package ever declares one of these keys in its own
-- tables.ts, remove it here in the same change, or the next migration fails.
--
-- Foreign keys between packages. The packages never import each other, so the
-- table files leave them out (see 0001_cross_package_keys.sql).
--
-- Deleting a submission keeps the CV version made for it: the link becomes
-- null.
ALTER TABLE "cv_versions" ADD CONSTRAINT "cv_versions_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- A revision a submission points at cannot be deleted, so deleting its
-- version is refused while a submission uses it.
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_cv_revision_id_cv_revisions_id_fk" FOREIGN KEY ("cv_revision_id") REFERENCES "public"."cv_revisions"("id") ON DELETE restrict ON UPDATE no action;
