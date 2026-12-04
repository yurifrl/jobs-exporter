-- Hand-written (drizzle-kit generate --custom). drizzle-kit does not track
-- these, so later `generate` neither repeats nor drops them.
-- If a feature package ever declares one of these keys in its own
-- tables.ts, remove it here in the same change, or the next migration fails.
--
-- Foreign keys between packages (study points at the tracker). The packages
-- never import each other, so the table file leaves them out (see
-- 0001_cross_package_keys.sql). A topic's demand lives in jsonb and carries
-- no key: a deleted submission's ID is skipped when scoring.
--
-- Deleting a submission deletes its upcoming interview; deleting the stage
-- an interview was tied to keeps the interview, untied.
ALTER TABLE "study_interviews" ADD CONSTRAINT "study_interviews_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_interviews" ADD CONSTRAINT "study_interviews_stage_id_submission_stages_id_fk" FOREIGN KEY ("stage_id") REFERENCES "public"."submission_stages"("id") ON DELETE set null ON UPDATE no action;
