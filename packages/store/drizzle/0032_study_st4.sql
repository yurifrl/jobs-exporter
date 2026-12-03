CREATE TABLE "study_datasets" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_datasets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"title" text NOT NULL,
	"kind" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "study_datasets_name_unique" UNIQUE("name"),
	CONSTRAINT "study_datasets_name_check" CHECK ("study_datasets"."name" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length("study_datasets"."name") between 3 and 60),
	CONSTRAINT "study_datasets_title_check" CHECK (char_length("study_datasets"."title") between 1 and 120),
	CONSTRAINT "study_datasets_kind_check" CHECK ("study_datasets"."kind" in ('series')),
	CONSTRAINT "study_datasets_created_by_check" CHECK ("study_datasets"."created_by" in ('page', 'cli', 'chat', 'mcp', 'schedule', 'agent'))
);
--> statement-breakpoint
ALTER TABLE "study_attempts" DROP CONSTRAINT "study_attempts_kind_check";--> statement-breakpoint
ALTER TABLE "study_attempts" DROP CONSTRAINT "study_attempts_duration_ms_check";--> statement-breakpoint
DROP INDEX "study_attempts_session_id_page_id_block_key_idx";--> statement-breakpoint
ALTER TABLE "study_attempts" ADD COLUMN "item" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "study_attempts_session_id_page_id_block_key_item_idx" ON "study_attempts" USING btree ("session_id","page_id","block_key","item") WHERE "study_attempts"."session_id" is not null;--> statement-breakpoint
ALTER TABLE "study_attempts" ADD CONSTRAINT "study_attempts_item_check" CHECK ("study_attempts"."item" = '' or ("study_attempts"."item" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length("study_attempts"."item") <= 32));--> statement-breakpoint
ALTER TABLE "study_attempts" ADD CONSTRAINT "study_attempts_kind_check" CHECK ("study_attempts"."kind" in ('choice', 'numeric', 'order', 'clip', 'drill'));--> statement-breakpoint
ALTER TABLE "study_attempts" ADD CONSTRAINT "study_attempts_duration_ms_check" CHECK ("study_attempts"."duration_ms" between 0 and 1800000);