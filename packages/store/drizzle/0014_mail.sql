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
	CONSTRAINT "mail_drafts_origin_check" CHECK ("mail_drafts"."origin" in ('yuri', 'ai')),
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
	CONSTRAINT "submission_threads_linked_by_check" CHECK ("submission_threads"."linked_by" in ('yuri', 'ai'))
);
--> statement-breakpoint
ALTER TABLE "company_people" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "mail_drafts" ADD CONSTRAINT "mail_drafts_thread_id_submission_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."submission_threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mail_drafts_submission_id_idx" ON "mail_drafts" USING btree ("submission_id");--> statement-breakpoint
CREATE INDEX "mail_drafts_thread_id_idx" ON "mail_drafts" USING btree ("thread_id");