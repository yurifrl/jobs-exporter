CREATE TABLE "study_attempts" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_attempts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"page_id" integer NOT NULL,
	"page_version" integer NOT NULL,
	"block_key" text NOT NULL,
	"topic_id" integer NOT NULL,
	"kind" text NOT NULL,
	"answer" jsonb NOT NULL,
	"correct" boolean,
	"detail" jsonb,
	"session_id" uuid,
	"duration_ms" integer,
	"started_by" text NOT NULL,
	"answered_at" timestamp with time zone NOT NULL,
	CONSTRAINT "study_attempts_kind_check" CHECK ("study_attempts"."kind" in ('choice', 'numeric', 'order', 'clip')),
	CONSTRAINT "study_attempts_duration_ms_check" CHECK ("study_attempts"."duration_ms" between 0 and 300000),
	CONSTRAINT "study_attempts_started_by_check" CHECK ("study_attempts"."started_by" in ('page', 'cli', 'chat', 'mcp', 'schedule', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "study_cards" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_cards_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"topic_id" integer NOT NULL,
	"source_id" integer NOT NULL,
	"front" text NOT NULL,
	"back" text NOT NULL,
	"front_key" text NOT NULL,
	"due" timestamp with time zone NOT NULL,
	"stability" double precision NOT NULL,
	"difficulty" double precision NOT NULL,
	"elapsed_days" integer NOT NULL,
	"scheduled_days" integer NOT NULL,
	"learning_steps" integer NOT NULL,
	"reps" integer NOT NULL,
	"lapses" integer NOT NULL,
	"state" smallint NOT NULL,
	"last_review" timestamp with time zone,
	"retired_at" timestamp with time zone,
	"replaced_by" integer,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "study_cards_front_check" CHECK (char_length("study_cards"."front") between 1 and 500),
	CONSTRAINT "study_cards_back_check" CHECK (char_length("study_cards"."back") between 1 and 1500),
	CONSTRAINT "study_cards_state_check" CHECK ("study_cards"."state" between 0 and 3),
	CONSTRAINT "study_cards_created_by_check" CHECK ("study_cards"."created_by" in ('page', 'cli', 'chat', 'mcp', 'schedule', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "study_flags" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_flags_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"card_id" integer,
	"page_id" integer,
	"block_key" text,
	"note" text,
	"started_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	CONSTRAINT "study_flags_target_check" CHECK (("study_flags"."card_id" is not null and "study_flags"."page_id" is null and "study_flags"."block_key" is null) or ("study_flags"."card_id" is null and "study_flags"."page_id" is not null and "study_flags"."block_key" is not null)),
	CONSTRAINT "study_flags_note_check" CHECK (char_length("study_flags"."note") <= 500),
	CONSTRAINT "study_flags_resolution_check" CHECK ("study_flags"."resolution" in ('card_retired', 'block_changed', 'block_removed')),
	CONSTRAINT "study_flags_started_by_check" CHECK ("study_flags"."started_by" in ('page', 'cli', 'chat', 'mcp', 'schedule', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "study_interviews" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_interviews_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"submission_id" integer NOT NULL,
	"stage_id" integer,
	"at" timestamp with time zone NOT NULL,
	"set_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "study_interviews_submission_id_unique" UNIQUE("submission_id"),
	CONSTRAINT "study_interviews_set_by_check" CHECK ("study_interviews"."set_by" in ('page', 'cli', 'chat', 'mcp', 'schedule', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "study_page_revisions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_page_revisions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"page_id" integer NOT NULL,
	"version" integer NOT NULL,
	"document" jsonb NOT NULL,
	"written_by" text NOT NULL,
	"written_at" timestamp with time zone NOT NULL,
	"note" text,
	CONSTRAINT "study_page_revisions_page_id_version_unique" UNIQUE("page_id","version"),
	CONSTRAINT "study_page_revisions_written_by_check" CHECK ("study_page_revisions"."written_by" in ('page', 'cli', 'chat', 'mcp', 'schedule', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "study_pages" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_pages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"topic_id" integer NOT NULL,
	"document" jsonb NOT NULL,
	"version" integer NOT NULL,
	"written_by" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "study_pages_topic_id_unique" UNIQUE("topic_id"),
	CONSTRAINT "study_pages_written_by_check" CHECK ("study_pages"."written_by" in ('page', 'cli', 'chat', 'mcp', 'schedule', 'agent')),
	CONSTRAINT "study_pages_created_by_check" CHECK ("study_pages"."created_by" in ('page', 'cli', 'chat', 'mcp', 'schedule', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "study_reviews" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_reviews_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"card_id" integer NOT NULL,
	"rating" smallint NOT NULL,
	"state" smallint NOT NULL,
	"due" timestamp with time zone NOT NULL,
	"stability" double precision NOT NULL,
	"difficulty" double precision NOT NULL,
	"elapsed_days" integer NOT NULL,
	"last_elapsed_days" integer NOT NULL,
	"scheduled_days" integer NOT NULL,
	"learning_steps" integer NOT NULL,
	"reviewed_at" timestamp with time zone NOT NULL,
	"session_id" uuid,
	"pass" smallint DEFAULT 0 NOT NULL,
	"duration_ms" integer,
	"started_by" text NOT NULL,
	CONSTRAINT "study_reviews_rating_check" CHECK ("study_reviews"."rating" between 1 and 4),
	CONSTRAINT "study_reviews_pass_check" CHECK ("study_reviews"."pass" between 0 and 1),
	CONSTRAINT "study_reviews_duration_ms_check" CHECK ("study_reviews"."duration_ms" between 0 and 300000),
	CONSTRAINT "study_reviews_started_by_check" CHECK ("study_reviews"."started_by" in ('page', 'cli', 'chat', 'mcp', 'schedule', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "study_sources" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_sources_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"url" text NOT NULL,
	"title" text NOT NULL,
	"tier" text NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "study_sources_url_unique" UNIQUE("url"),
	CONSTRAINT "study_sources_url_check" CHECK ("study_sources"."url" ~ '^https?://'),
	CONSTRAINT "study_sources_title_check" CHECK (char_length("study_sources"."title") between 1 and 200),
	CONSTRAINT "study_sources_tier_check" CHECK ("study_sources"."tier" in ('primary', 'curated', 'anecdotal'))
);
--> statement-breakpoint
CREATE TABLE "study_topics" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_topics_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"demand" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"demand_set_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "study_topics_slug_unique" UNIQUE("slug"),
	CONSTRAINT "study_topics_slug_check" CHECK ("study_topics"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length("study_topics"."slug") between 3 and 60),
	CONSTRAINT "study_topics_title_check" CHECK (char_length("study_topics"."title") between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "study_attempts" ADD CONSTRAINT "study_attempts_page_id_study_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."study_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_attempts" ADD CONSTRAINT "study_attempts_topic_id_study_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."study_topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_cards" ADD CONSTRAINT "study_cards_topic_id_study_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."study_topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_cards" ADD CONSTRAINT "study_cards_source_id_study_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."study_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_cards" ADD CONSTRAINT "study_cards_replaced_by_study_cards_id_fk" FOREIGN KEY ("replaced_by") REFERENCES "public"."study_cards"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_flags" ADD CONSTRAINT "study_flags_card_id_study_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."study_cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_flags" ADD CONSTRAINT "study_flags_page_id_study_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."study_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_page_revisions" ADD CONSTRAINT "study_page_revisions_page_id_study_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."study_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_pages" ADD CONSTRAINT "study_pages_topic_id_study_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."study_topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_reviews" ADD CONSTRAINT "study_reviews_card_id_study_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."study_cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "study_attempts_page_id_block_key_answered_at_idx" ON "study_attempts" USING btree ("page_id","block_key","answered_at");--> statement-breakpoint
CREATE INDEX "study_attempts_topic_id_idx" ON "study_attempts" USING btree ("topic_id");--> statement-breakpoint
CREATE UNIQUE INDEX "study_attempts_session_id_page_id_block_key_idx" ON "study_attempts" USING btree ("session_id","page_id","block_key") WHERE "study_attempts"."session_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "study_cards_topic_id_front_key_live_idx" ON "study_cards" USING btree ("topic_id","front_key") WHERE "study_cards"."retired_at" is null;--> statement-breakpoint
CREATE INDEX "study_cards_due_live_idx" ON "study_cards" USING btree ("due") WHERE "study_cards"."retired_at" is null;--> statement-breakpoint
CREATE INDEX "study_cards_topic_id_idx" ON "study_cards" USING btree ("topic_id");--> statement-breakpoint
CREATE INDEX "study_flags_card_id_idx" ON "study_flags" USING btree ("card_id");--> statement-breakpoint
CREATE INDEX "study_flags_page_id_idx" ON "study_flags" USING btree ("page_id");--> statement-breakpoint
CREATE INDEX "study_reviews_card_id_reviewed_at_idx" ON "study_reviews" USING btree ("card_id","reviewed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "study_reviews_session_id_card_id_pass_idx" ON "study_reviews" USING btree ("session_id","card_id","pass") WHERE "study_reviews"."session_id" is not null;