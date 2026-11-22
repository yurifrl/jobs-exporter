CREATE TABLE "companies" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "companies_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"website" text,
	"linkedin_url" text,
	"description" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "companies_website_check" CHECK ("companies"."website" is null or "companies"."website" ~* '^https?://'),
	CONSTRAINT "companies_linkedin_url_check" CHECK ("companies"."linkedin_url" is null or "companies"."linkedin_url" ~* '^https?://')
);
--> statement-breakpoint
CREATE TABLE "company_people" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "company_people_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"company_id" integer NOT NULL,
	"name" text NOT NULL,
	"role" text,
	"linkedin_url" text,
	"message" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "company_people_linkedin_url_check" CHECK ("company_people"."linkedin_url" is null or "company_people"."linkedin_url" ~* '^https?://')
);
--> statement-breakpoint
CREATE TABLE "submission_field_options" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "submission_field_options_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"field_id" integer NOT NULL,
	"label" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "submission_field_options_field_id_label_unique" UNIQUE("field_id","label")
);
--> statement-breakpoint
CREATE TABLE "submission_field_values" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "submission_field_values_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"field_id" integer NOT NULL,
	"part" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"value_text" text,
	"value_number" numeric(14, 2),
	"value_date" date,
	"value_boolean" boolean,
	CONSTRAINT "submission_field_values_field_id_part_position_unique" UNIQUE("field_id","part","position"),
	CONSTRAINT "submission_field_values_part_check" CHECK ("submission_field_values"."part" in ('value', 'amount', 'currency', 'period', 'name', 'location')),
	CONSTRAINT "submission_field_values_one_value_check" CHECK (num_nonnulls("submission_field_values"."value_text", "submission_field_values"."value_number", "submission_field_values"."value_date", "submission_field_values"."value_boolean") = 1)
);
--> statement-breakpoint
CREATE TABLE "submission_fields" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "submission_fields_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"submission_id" integer NOT NULL,
	"label" text NOT NULL,
	"type" text NOT NULL,
	"required" boolean DEFAULT false NOT NULL,
	"position" integer NOT NULL,
	"hint" text,
	"value_origin" text,
	"origin_note" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "submission_fields_type_check" CHECK ("submission_fields"."type" in ('text', 'long_text', 'choice', 'multi_choice', 'yes_no', 'date', 'link', 'file', 'money')),
	CONSTRAINT "submission_fields_value_origin_check" CHECK ("submission_fields"."value_origin" is null or "submission_fields"."value_origin" in ('yuri', 'ai'))
);
--> statement-breakpoint
CREATE TABLE "submission_stages" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "submission_stages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"submission_id" integer NOT NULL,
	"stage" text NOT NULL,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text,
	"note" text,
	"person_id" integer,
	"set_by" text NOT NULL,
	CONSTRAINT "submission_stages_stage_check" CHECK ("submission_stages"."stage" in ('saved', 'applied', 'screening', 'interviewing', 'offer', 'rejected', 'withdrawn')),
	CONSTRAINT "submission_stages_set_by_check" CHECK ("submission_stages"."set_by" in ('yuri', 'ai'))
);
--> statement-breakpoint
CREATE TABLE "submissions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "submissions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"posting_id" integer,
	"company_id" integer,
	"title" text NOT NULL,
	"company_name" text NOT NULL,
	"form_url" text,
	"apply_action" text DEFAULT 'not_started' NOT NULL,
	"cv_text" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "submissions_form_url_check" CHECK ("submissions"."form_url" ~* '^https?://'),
	CONSTRAINT "submissions_apply_action_check" CHECK ("submissions"."apply_action" in ('not_started'))
);
--> statement-breakpoint
ALTER TABLE "company_people" ADD CONSTRAINT "company_people_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_field_options" ADD CONSTRAINT "submission_field_options_field_id_submission_fields_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."submission_fields"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_field_values" ADD CONSTRAINT "submission_field_values_field_id_submission_fields_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."submission_fields"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_fields" ADD CONSTRAINT "submission_fields_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_stages" ADD CONSTRAINT "submission_stages_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "companies_name_key_unique" ON "companies" USING btree ("name_key");--> statement-breakpoint
CREATE INDEX "company_people_company_id_idx" ON "company_people" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "submission_field_options_field_id_idx" ON "submission_field_options" USING btree ("field_id","position");--> statement-breakpoint
CREATE INDEX "submission_fields_submission_id_position_idx" ON "submission_fields" USING btree ("submission_id","position");--> statement-breakpoint
CREATE INDEX "submission_stages_submission_id_entered_at_idx" ON "submission_stages" USING btree ("submission_id","entered_at");--> statement-breakpoint
CREATE INDEX "submissions_posting_id_idx" ON "submissions" USING btree ("posting_id");--> statement-breakpoint
CREATE INDEX "submissions_company_id_idx" ON "submissions" USING btree ("company_id");