CREATE TABLE "jobs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "jobs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posting_origins" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "posting_origins_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"plugin" text NOT NULL,
	"source_posting_id" text,
	"content_hash" text NOT NULL,
	"posting_id" integer,
	"run_id" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	CONSTRAINT "posting_origins_payload_unique" UNIQUE NULLS NOT DISTINCT("plugin","source_posting_id","content_hash")
);
--> statement-breakpoint
CREATE TABLE "postings" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "postings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"source" text NOT NULL,
	"source_posting_id" text NOT NULL,
	"job_id" integer NOT NULL,
	"url" text NOT NULL,
	"apply_url" text,
	"title" text NOT NULL,
	"company" text NOT NULL,
	"location_text" text,
	"workplace" text NOT NULL,
	"posted_at" timestamp with time zone,
	"posted_precision" text,
	"pay_min" integer,
	"pay_max" integer,
	"pay_currency" text,
	"pay_text" text,
	"description" text NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "postings_source_posting_unique" UNIQUE("source","source_posting_id"),
	CONSTRAINT "postings_workplace_check" CHECK ("postings"."workplace" in ('remote', 'hybrid', 'onsite', 'unknown')),
	CONSTRAINT "postings_posted_precision_check" CHECK ("postings"."posted_precision" in ('exact', 'day', 'relative'))
);
--> statement-breakpoint
CREATE TABLE "plugins" (
	"name" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"provider" text NOT NULL,
	"kind" text NOT NULL,
	"load_error" text,
	"last_success_at" timestamp with time zone,
	"last_error" text
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"search_id" integer,
	"plugin" text NOT NULL,
	"kind" text NOT NULL,
	"started_by" text NOT NULL,
	"status" text NOT NULL,
	"provider_run_id" text,
	"record_cap" integer NOT NULL,
	"records_billed" integer,
	"cap_hit" boolean DEFAULT false NOT NULL,
	"fetched" integer DEFAULT 0 NOT NULL,
	"invalid" integer DEFAULT 0 NOT NULL,
	"stored" integer DEFAULT 0 NOT NULL,
	"linked" integer DEFAULT 0 NOT NULL,
	"new_postings" integer DEFAULT 0 NOT NULL,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "search_postings" (
	"search_id" integer NOT NULL,
	"posting_id" integer NOT NULL,
	"first_run_id" integer NOT NULL,
	CONSTRAINT "search_postings_search_id_posting_id_pk" PRIMARY KEY("search_id","posting_id")
);
--> statement-breakpoint
CREATE TABLE "searches" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "searches_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"title" text NOT NULL,
	"location" text,
	"remote" text NOT NULL,
	"sources" text[] DEFAULT '{}' NOT NULL,
	"schedule" text,
	"max_age_days" integer NOT NULL,
	"record_cap" integer NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "searches_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "posting_origins" ADD CONSTRAINT "posting_origins_posting_id_postings_id_fk" FOREIGN KEY ("posting_id") REFERENCES "public"."postings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "postings" ADD CONSTRAINT "postings_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_postings" ADD CONSTRAINT "search_postings_search_id_searches_id_fk" FOREIGN KEY ("search_id") REFERENCES "public"."searches"("id") ON DELETE cascade ON UPDATE no action;