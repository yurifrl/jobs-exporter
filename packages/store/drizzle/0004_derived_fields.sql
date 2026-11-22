ALTER TABLE "postings" ADD COLUMN "remote_scope" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "postings" ADD COLUMN "requires_degree" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "postings" ADD COLUMN "pay_yearly_usd" integer;--> statement-breakpoint
ALTER TABLE "postings" ADD CONSTRAINT "postings_remote_scope_check" CHECK ("postings"."remote_scope" in ('worldwide', 'americas', 'latam', 'brazil-ok', 'us-only', 'eu-only', 'other', 'unknown'));--> statement-breakpoint
ALTER TABLE "postings" ADD CONSTRAINT "postings_requires_degree_check" CHECK ("postings"."requires_degree" in ('yes', 'no', 'unknown'));