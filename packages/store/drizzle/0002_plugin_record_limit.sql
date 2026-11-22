ALTER TABLE "plugins" ADD COLUMN "enforces_record_limit" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "cap_exceeded_run_id" integer;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "cap_exceeded" boolean DEFAULT false NOT NULL;