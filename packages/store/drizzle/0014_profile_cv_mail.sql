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
CREATE TABLE "mail_drafts" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "mail_drafts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"submission_id" integer NOT NULL,
	"thread_id" integer,
	"to_addresses" text DEFAULT '' NOT NULL,
	"cc_addresses" text DEFAULT '' NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"origin" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"gmail_message_id" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_drafts_origin_check" CHECK ("mail_drafts"."origin" in ('user', 'ai')),
	CONSTRAINT "mail_drafts_status_check" CHECK ("mail_drafts"."status" in ('draft', 'sent')),
	CONSTRAINT "mail_drafts_sent_check" CHECK (("mail_drafts"."status" = 'sent') = ("mail_drafts"."gmail_message_id" is not null and "mail_drafts"."sent_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "submission_threads" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "submission_threads_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"submission_id" integer NOT NULL,
	"gmail_thread_id" text NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"participants" text DEFAULT '' NOT NULL,
	"last_message_at" timestamp with time zone,
	"snippet" text DEFAULT '' NOT NULL,
	"linked_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "submission_threads_submission_id_gmail_thread_id_unique" UNIQUE("submission_id","gmail_thread_id"),
	CONSTRAINT "submission_threads_linked_by_check" CHECK ("submission_threads"."linked_by" in ('user', 'ai'))
);
--> statement-breakpoint
CREATE TABLE "profile_entries" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "profile_entries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"key" text NOT NULL,
	"label" text NOT NULL,
	"type" text NOT NULL,
	"position" integer NOT NULL,
	"origin" text NOT NULL,
	"origin_note" text,
	"source_submission_id" integer,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_entries_key_unique" UNIQUE("key"),
	CONSTRAINT "profile_entries_key_check" CHECK ("profile_entries"."key" ~ '^[a-z0-9_]+([.][a-z0-9_]+)+$'),
	CONSTRAINT "profile_entries_type_check" CHECK ("profile_entries"."type" in ('text', 'long_text', 'choice', 'multi_choice', 'yes_no', 'date', 'link', 'file', 'money')),
	CONSTRAINT "profile_entries_origin_check" CHECK ("profile_entries"."origin" in ('user', 'ai'))
);
--> statement-breakpoint
CREATE TABLE "profile_entry_values" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "profile_entry_values_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"entry_id" integer NOT NULL,
	"part" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"value_text" text,
	"value_number" numeric(14, 2),
	"value_date" date,
	"value_boolean" boolean,
	CONSTRAINT "profile_entry_values_entry_id_part_position_unique" UNIQUE("entry_id","part","position"),
	CONSTRAINT "profile_entry_values_part_check" CHECK ("profile_entry_values"."part" in ('value', 'amount', 'currency', 'period', 'name', 'location')),
	CONSTRAINT "profile_entry_values_one_value_check" CHECK (num_nonnulls("profile_entry_values"."value_text", "profile_entry_values"."value_number", "profile_entry_values"."value_date", "profile_entry_values"."value_boolean") = 1)
);
--> statement-breakpoint
ALTER TABLE "company_people" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "submission_fields" ADD COLUMN "profile_key" text;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "cv_revision_id" integer;--> statement-breakpoint
ALTER TABLE "cv_items" ADD CONSTRAINT "cv_items_parent_id_cv_items_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."cv_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_revision_items" ADD CONSTRAINT "cv_revision_items_revision_id_cv_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."cv_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_revision_items" ADD CONSTRAINT "cv_revision_items_item_id_cv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."cv_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_revision_items" ADD CONSTRAINT "cv_revision_items_parent_id_cv_revision_items_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."cv_revision_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_revisions" ADD CONSTRAINT "cv_revisions_version_id_cv_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."cv_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_drafts" ADD CONSTRAINT "mail_drafts_thread_id_submission_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."submission_threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_entry_values" ADD CONSTRAINT "profile_entry_values_entry_id_profile_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."profile_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cv_items_parent_id_idx" ON "cv_items" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "cv_revision_items_revision_id_idx" ON "cv_revision_items" USING btree ("revision_id");--> statement-breakpoint
CREATE INDEX "cv_revision_items_item_id_idx" ON "cv_revision_items" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "mail_drafts_submission_id_idx" ON "mail_drafts" USING btree ("submission_id");--> statement-breakpoint
CREATE INDEX "mail_drafts_thread_id_idx" ON "mail_drafts" USING btree ("thread_id");