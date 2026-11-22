CREATE TABLE "cv_items" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cv_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"parent_id" integer,
	"title" text,
	"text" text,
	"link" text,
	"period" text,
	"weight" integer,
	"position" integer NOT NULL,
	"note" text,
	"archived" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cv_items_kind_check" CHECK ("cv_items"."kind" in ('header', 'summary', 'highlight', 'skill', 'experience', 'project', 'bullet')),
	CONSTRAINT "cv_items_parent_check" CHECK (("cv_items"."kind" = 'bullet') = ("cv_items"."parent_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "cv_revision_items" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cv_revision_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"revision_id" integer NOT NULL,
	"item_id" integer,
	"parent_id" integer,
	"kind" text NOT NULL,
	"position" integer NOT NULL,
	"base_title" text,
	"base_text" text,
	"base_link" text,
	"base_period" text,
	"base_weight" integer,
	"override_title" text,
	"override_text" text,
	"override_link" text,
	"override_period" text,
	"override_weight" integer,
	"base_changed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "cv_revision_items_kind_check" CHECK ("cv_revision_items"."kind" in ('header', 'summary', 'highlight', 'skill', 'experience', 'project', 'bullet')),
	CONSTRAINT "cv_revision_items_parent_check" CHECK (("cv_revision_items"."kind" = 'bullet') = ("cv_revision_items"."parent_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "cv_revisions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cv_revisions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"version_id" integer NOT NULL,
	"number" integer NOT NULL,
	"skills_title" text DEFAULT 'Skills' NOT NULL,
	"skills_min_weight" integer DEFAULT 1 NOT NULL,
	"projects_title" text DEFAULT 'Projects' NOT NULL,
	"experience_title" text DEFAULT 'Professional Experience' NOT NULL,
	"frozen_at" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cv_revisions_version_id_number_unique" UNIQUE("version_id","number")
);
--> statement-breakpoint
CREATE TABLE "cv_versions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cv_versions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"submission_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cv_versions_name_unique" UNIQUE("name"),
	CONSTRAINT "cv_versions_name_check" CHECK ("cv_versions"."name" = btrim("cv_versions"."name") and "cv_versions"."name" <> '')
);
--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "cv_revision_id" integer;--> statement-breakpoint
ALTER TABLE "cv_items" ADD CONSTRAINT "cv_items_parent_id_cv_items_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."cv_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_revision_items" ADD CONSTRAINT "cv_revision_items_revision_id_cv_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."cv_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_revision_items" ADD CONSTRAINT "cv_revision_items_item_id_cv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."cv_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_revision_items" ADD CONSTRAINT "cv_revision_items_parent_id_cv_revision_items_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."cv_revision_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_revisions" ADD CONSTRAINT "cv_revisions_version_id_cv_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."cv_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cv_items_parent_id_idx" ON "cv_items" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "cv_revision_items_revision_id_idx" ON "cv_revision_items" USING btree ("revision_id");--> statement-breakpoint
CREATE INDEX "cv_revision_items_item_id_idx" ON "cv_revision_items" USING btree ("item_id");