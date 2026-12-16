-- Hand-written (drizzle-kit generate --custom). Renames the stored value that
-- marks "a person wrote this" from the owner's first name, 'yuri', to 'user',
-- in every column that holds it. The earlier migrations were edited to say
-- 'user', so a fresh database already has it and this changes no row there;
-- a database migrated before the rename gets its rows and checks converted.
-- drizzle applies all pending migrations in one transaction, so this is all
-- or nothing. The checks are the same text as in the table files.
--
-- Each check is dropped first: the old ones refuse 'user', and
-- profile_stories_origin_note_check lets an empty note through only for the
-- old value. None of these columns has a default.
ALTER TABLE "submission_fields" DROP CONSTRAINT IF EXISTS "submission_fields_value_origin_check";--> statement-breakpoint
ALTER TABLE "submission_stages" DROP CONSTRAINT IF EXISTS "submission_stages_set_by_check";--> statement-breakpoint
ALTER TABLE "mail_drafts" DROP CONSTRAINT IF EXISTS "mail_drafts_origin_check";--> statement-breakpoint
ALTER TABLE "submission_threads" DROP CONSTRAINT IF EXISTS "submission_threads_linked_by_check";--> statement-breakpoint
ALTER TABLE "profile_entries" DROP CONSTRAINT IF EXISTS "profile_entries_origin_check";--> statement-breakpoint
ALTER TABLE "profile_stories" DROP CONSTRAINT IF EXISTS "profile_stories_origin_check";--> statement-breakpoint
ALTER TABLE "profile_stories" DROP CONSTRAINT IF EXISTS "profile_stories_origin_note_check";--> statement-breakpoint
ALTER TABLE "cv_items" DROP CONSTRAINT IF EXISTS "cv_items_content_by_check";--> statement-breakpoint
ALTER TABLE "cv_versions" DROP CONSTRAINT IF EXISTS "cv_versions_created_by_check";--> statement-breakpoint
UPDATE "submission_fields" SET "value_origin" = 'user' WHERE "value_origin" = 'yuri';--> statement-breakpoint
UPDATE "submission_stages" SET "set_by" = 'user' WHERE "set_by" = 'yuri';--> statement-breakpoint
UPDATE "mail_drafts" SET "origin" = 'user' WHERE "origin" = 'yuri';--> statement-breakpoint
UPDATE "submission_threads" SET "linked_by" = 'user' WHERE "linked_by" = 'yuri';--> statement-breakpoint
UPDATE "profile_entries" SET "origin" = 'user' WHERE "origin" = 'yuri';--> statement-breakpoint
UPDATE "profile_stories" SET "origin" = 'user' WHERE "origin" = 'yuri';--> statement-breakpoint
UPDATE "cv_items" SET "content_by" = 'user' WHERE "content_by" = 'yuri';--> statement-breakpoint
UPDATE "cv_versions" SET "created_by" = 'user' WHERE "created_by" = 'yuri';--> statement-breakpoint
ALTER TABLE "submission_fields" ADD CONSTRAINT "submission_fields_value_origin_check" CHECK ("submission_fields"."value_origin" is null or "submission_fields"."value_origin" in ('user', 'ai'));--> statement-breakpoint
ALTER TABLE "submission_stages" ADD CONSTRAINT "submission_stages_set_by_check" CHECK ("submission_stages"."set_by" in ('user', 'ai'));--> statement-breakpoint
ALTER TABLE "mail_drafts" ADD CONSTRAINT "mail_drafts_origin_check" CHECK ("mail_drafts"."origin" in ('user', 'ai'));--> statement-breakpoint
ALTER TABLE "submission_threads" ADD CONSTRAINT "submission_threads_linked_by_check" CHECK ("submission_threads"."linked_by" in ('user', 'ai'));--> statement-breakpoint
ALTER TABLE "profile_entries" ADD CONSTRAINT "profile_entries_origin_check" CHECK ("profile_entries"."origin" in ('user', 'ai'));--> statement-breakpoint
ALTER TABLE "profile_stories" ADD CONSTRAINT "profile_stories_origin_check" CHECK ("profile_stories"."origin" in ('user', 'ai'));--> statement-breakpoint
ALTER TABLE "profile_stories" ADD CONSTRAINT "profile_stories_origin_note_check" CHECK (char_length("profile_stories"."origin_note") between 1 and 300 and ("profile_stories"."origin" = 'user' or "profile_stories"."origin_note" is not null));--> statement-breakpoint
ALTER TABLE "cv_items" ADD CONSTRAINT "cv_items_content_by_check" CHECK ("cv_items"."content_by" in ('user', 'claude'));--> statement-breakpoint
ALTER TABLE "cv_versions" ADD CONSTRAINT "cv_versions_created_by_check" CHECK ("cv_versions"."created_by" in ('user', 'claude'));
