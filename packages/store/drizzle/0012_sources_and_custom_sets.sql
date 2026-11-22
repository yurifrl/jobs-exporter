-- Hand-written (drizzle-kit generate --custom), like 0001_cross_package_keys.sql.
-- D72, slice 3: source settings and overrides.
--
-- `sources` is new: one row per source, off unless it already runs. A source
-- is on here when a plugin of it is in `plugins` without a load error, so what
-- runs today keeps running. The worker adds a row, off, for each source it
-- loads from now on. `plugins` gains the JSON Schemas of what its plugin
-- accepts (the worker writes them at start; null until then), and `runs`
-- gains `set_id`, with no foreign key: a deleted set must not delete or
-- break run history.
--
-- A filter loses `location` and `sources` and gains `source` (null: a global
-- filter) and `title_changed_at`. Each existing `title_changed_at` is the
-- filter's `created_at`, so `since` keeps reading its earlier runs. A filter's
-- location becomes a custom set for `linkedin`, `{"locations": [<location>]}`,
-- with its earlier LinkedIn search runs pointed at it (`runs.set_id`) and its
-- `changed_at` set to the filter's `created_at`, so those runs still count for
-- `since`. The restriction in `sources` is dropped with nothing in its place:
-- a global filter applies to every source that is on.
--
-- `filter_source_sets` is new, in @exporter/filters; its key to `filters` is
-- declared there. At most one source-wide row (`filter_id` null) per source.
CREATE TABLE "sources" (
	"name" text PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL
);--> statement-breakpoint
INSERT INTO "sources" ("name", "enabled")
	SELECT DISTINCT "source", true FROM "plugins" WHERE "load_error" IS NULL;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "custom_fields_schema" jsonb;--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN "settings_fields_schema" jsonb;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "set_id" integer;--> statement-breakpoint
ALTER TABLE "filters" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "filters" ADD COLUMN "title_changed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
UPDATE "filters" SET "title_changed_at" = "created_at";--> statement-breakpoint
CREATE TABLE "filter_source_sets" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "filter_source_sets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"source" text NOT NULL,
	"filter_id" integer,
	"custom" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cap" integer,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "filter_source_sets" ADD CONSTRAINT "filter_source_sets_filter_id_filters_id_fk" FOREIGN KEY ("filter_id") REFERENCES "public"."filters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "filter_source_sets_source_wide_idx" ON "filter_source_sets" USING btree ("source") WHERE "filter_source_sets"."filter_id" is null;--> statement-breakpoint
INSERT INTO "filter_source_sets" ("source", "filter_id", "custom", "changed_at")
	SELECT 'linkedin', "id", jsonb_build_object('locations', jsonb_build_array(btrim("location"))), "created_at"
	FROM "filters" WHERE "location" IS NOT NULL AND btrim("location") <> '';--> statement-breakpoint
UPDATE "runs" SET "set_id" = s."id"
	FROM "filter_source_sets" s
	WHERE s."source" = 'linkedin' AND s."filter_id" = "runs"."filter_id"
		AND "runs"."kind" = 'search' AND "runs"."plugin" LIKE 'linkedin.%';--> statement-breakpoint
ALTER TABLE "filters" DROP COLUMN "location";--> statement-breakpoint
ALTER TABLE "filters" DROP COLUMN "sources";
