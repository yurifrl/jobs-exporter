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
	CONSTRAINT "profile_entries_origin_check" CHECK ("profile_entries"."origin" in ('yuri', 'ai'))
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
ALTER TABLE "submission_fields" ADD COLUMN "profile_key" text;--> statement-breakpoint
ALTER TABLE "profile_entry_values" ADD CONSTRAINT "profile_entry_values_entry_id_profile_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."profile_entries"("id") ON DELETE cascade ON UPDATE no action;