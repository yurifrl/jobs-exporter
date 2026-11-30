ALTER TABLE "submissions" ADD COLUMN "cover_letter" text;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "cover_letter_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_cover_letter_check" CHECK (("submissions"."cover_letter" is null) = ("submissions"."cover_letter_updated_at" is null));