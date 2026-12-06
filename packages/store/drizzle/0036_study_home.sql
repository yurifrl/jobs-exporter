CREATE TABLE "study_home_layout" (
	"id" smallint PRIMARY KEY NOT NULL,
	"layout" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "study_home_layout_id_check" CHECK ("study_home_layout"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "study_stars" (
	"entry_id" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
