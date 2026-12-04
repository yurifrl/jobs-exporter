-- Hand-written (drizzle-kit generate --custom). drizzle-kit does not track
-- these, so later `generate` neither repeats nor drops them.
-- If a feature package ever declares one of these keys in its own
-- tables.ts, remove it here in the same change, or the next migration fails.
--
-- Foreign keys between packages for ST6 (docs/designs/study-st6.md, section
-- 8). The packages never import each other, so their table files leave them
-- out (see 0001_cross_package_keys.sql and 0031_study_keys.sql).
--
-- Deleting a submission deletes its debriefs; deleting the stage a debrief
-- names keeps the debrief, untied. Deleting a story drops its picks and its
-- practice. Deleting a CV item deletes its probes (and their practice) and
-- unties the stories that named it.
ALTER TABLE "study_debriefs" ADD CONSTRAINT "study_debriefs_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_debriefs" ADD CONSTRAINT "study_debriefs_stage_id_submission_stages_id_fk" FOREIGN KEY ("stage_id") REFERENCES "public"."submission_stages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_interview_stories" ADD CONSTRAINT "study_interview_stories_story_id_profile_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."profile_stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_probes" ADD CONSTRAINT "study_probes_cv_item_id_cv_items_id_fk" FOREIGN KEY ("cv_item_id") REFERENCES "public"."cv_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_stories" ADD CONSTRAINT "profile_stories_cv_item_id_cv_items_id_fk" FOREIGN KEY ("cv_item_id") REFERENCES "public"."cv_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_practice" ADD CONSTRAINT "study_practice_story_id_profile_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."profile_stories"("id") ON DELETE cascade ON UPDATE no action;
