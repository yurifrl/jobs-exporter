CREATE TABLE "profile_stories" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "profile_stories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"title" text NOT NULL,
	"situation" text NOT NULL,
	"task" text NOT NULL,
	"action" text NOT NULL,
	"result" text NOT NULL,
	"competencies" text[] NOT NULL,
	"cv_item_id" integer,
	"origin" text NOT NULL,
	"origin_note" text,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_stories_title_check" CHECK (char_length("profile_stories"."title") between 1 and 120),
	CONSTRAINT "profile_stories_situation_check" CHECK (char_length("profile_stories"."situation") between 1 and 800),
	CONSTRAINT "profile_stories_task_check" CHECK (char_length("profile_stories"."task") between 1 and 500),
	CONSTRAINT "profile_stories_action_check" CHECK (char_length("profile_stories"."action") between 1 and 1500),
	CONSTRAINT "profile_stories_result_check" CHECK (char_length("profile_stories"."result") between 1 and 800),
	CONSTRAINT "profile_stories_competencies_check" CHECK (cardinality("profile_stories"."competencies") between 1 and 4 and "profile_stories"."competencies" <@ array['ownership', 'leadership', 'conflict', 'failure', 'ambiguity', 'influence', 'delivery', 'mentoring', 'prioritization', 'customer-focus']::text[]),
	CONSTRAINT "profile_stories_origin_check" CHECK ("profile_stories"."origin" in ('yuri', 'ai')),
	CONSTRAINT "profile_stories_origin_note_check" CHECK (char_length("profile_stories"."origin_note") between 1 and 300 and ("profile_stories"."origin" = 'yuri' or "profile_stories"."origin_note" is not null))
);
--> statement-breakpoint
CREATE TABLE "profile_story_drafts" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "profile_story_drafts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "study_debrief_questions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_debrief_questions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"debrief_id" integer NOT NULL,
	"position" smallint NOT NULL,
	"text" text NOT NULL,
	"topic_id" integer,
	"tagged_by" text,
	"outcome" text NOT NULL,
	CONSTRAINT "study_debrief_questions_debrief_id_position_unique" UNIQUE("debrief_id","position"),
	CONSTRAINT "study_debrief_questions_text_check" CHECK (char_length("study_debrief_questions"."text") between 1 and 500),
	CONSTRAINT "study_debrief_questions_outcome_check" CHECK ("study_debrief_questions"."outcome" in ('nailed', 'shaky', 'blanked')),
	CONSTRAINT "study_debrief_questions_tagged_by_check" CHECK ("study_debrief_questions"."tagged_by" in ('page', 'cli', 'chat', 'mcp', 'schedule', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "study_debriefs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_debriefs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"submission_id" integer NOT NULL,
	"stage_id" integer,
	"kind" text NOT NULL,
	"held_on" date NOT NULL,
	"note" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "study_debriefs_kind_check" CHECK ("study_debriefs"."kind" in ('recruiter_screen', 'technical', 'system_design', 'coding', 'behavioural', 'hiring_manager', 'other')),
	CONSTRAINT "study_debriefs_note_check" CHECK (char_length("study_debriefs"."note") between 1 and 2000),
	CONSTRAINT "study_debriefs_created_by_check" CHECK ("study_debriefs"."created_by" in ('page', 'cli'))
);
--> statement-breakpoint
CREATE TABLE "study_interview_stories" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_interview_stories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"interview_id" integer NOT NULL,
	"story_id" integer NOT NULL,
	"position" smallint NOT NULL,
	CONSTRAINT "study_interview_stories_interview_id_story_id_unique" UNIQUE("interview_id","story_id"),
	CONSTRAINT "study_interview_stories_position_check" CHECK ("study_interview_stories"."position" between 0 and 2)
);
--> statement-breakpoint
CREATE TABLE "study_practice" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_practice_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"story_id" integer,
	"probe_id" integer,
	"outcome" text NOT NULL,
	"covered" smallint[] NOT NULL,
	"session_id" uuid,
	"duration_ms" integer,
	"started_by" text NOT NULL,
	"practiced_at" timestamp with time zone NOT NULL,
	CONSTRAINT "study_practice_target_check" CHECK (num_nonnulls("study_practice"."story_id", "study_practice"."probe_id") = 1),
	CONSTRAINT "study_practice_outcome_check" CHECK ("study_practice"."outcome" in ('nailed', 'shaky', 'blanked')),
	CONSTRAINT "study_practice_duration_ms_check" CHECK ("study_practice"."duration_ms" between 0 and 1800000),
	CONSTRAINT "study_practice_started_by_check" CHECK ("study_practice"."started_by" in ('page', 'cli'))
);
--> statement-breakpoint
CREATE TABLE "study_probes" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "study_probes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"cv_item_id" integer NOT NULL,
	"item_text" text NOT NULL,
	"question" text NOT NULL,
	"points" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "study_probes_question_check" CHECK (char_length("study_probes"."question") between 1 and 300),
	CONSTRAINT "study_probes_points_check" CHECK (jsonb_typeof("study_probes"."points") = 'array' and jsonb_array_length("study_probes"."points") between 2 and 5),
	CONSTRAINT "study_probes_created_by_check" CHECK ("study_probes"."created_by" in ('page', 'cli', 'chat', 'mcp', 'schedule', 'agent'))
);
--> statement-breakpoint
ALTER TABLE "study_interviews" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "study_interviews" ADD COLUMN "covers" text;--> statement-breakpoint
ALTER TABLE "study_topics" ADD COLUMN "cv_evidence" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "study_debrief_questions" ADD CONSTRAINT "study_debrief_questions_debrief_id_study_debriefs_id_fk" FOREIGN KEY ("debrief_id") REFERENCES "public"."study_debriefs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_debrief_questions" ADD CONSTRAINT "study_debrief_questions_topic_id_study_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."study_topics"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_interview_stories" ADD CONSTRAINT "study_interview_stories_interview_id_study_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."study_interviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_practice" ADD CONSTRAINT "study_practice_probe_id_study_probes_id_fk" FOREIGN KEY ("probe_id") REFERENCES "public"."study_probes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "profile_stories_cv_item_id_idx" ON "profile_stories" USING btree ("cv_item_id");--> statement-breakpoint
CREATE INDEX "profile_story_drafts_created_at_idx" ON "profile_story_drafts" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "study_debrief_questions_topic_id_idx" ON "study_debrief_questions" USING btree ("topic_id");--> statement-breakpoint
CREATE INDEX "study_debriefs_submission_id_idx" ON "study_debriefs" USING btree ("submission_id");--> statement-breakpoint
CREATE INDEX "study_interview_stories_story_id_idx" ON "study_interview_stories" USING btree ("story_id");--> statement-breakpoint
CREATE INDEX "study_practice_story_id_idx" ON "study_practice" USING btree ("story_id");--> statement-breakpoint
CREATE INDEX "study_practice_probe_id_idx" ON "study_practice" USING btree ("probe_id");--> statement-breakpoint
CREATE UNIQUE INDEX "study_practice_session_id_story_id_idx" ON "study_practice" USING btree ("session_id","story_id") WHERE "study_practice"."session_id" is not null and "study_practice"."story_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "study_practice_session_id_probe_id_idx" ON "study_practice" USING btree ("session_id","probe_id") WHERE "study_practice"."session_id" is not null and "study_practice"."probe_id" is not null;--> statement-breakpoint
CREATE INDEX "study_probes_cv_item_id_idx" ON "study_probes" USING btree ("cv_item_id");--> statement-breakpoint
ALTER TABLE "study_interviews" ADD CONSTRAINT "study_interviews_kind_check" CHECK ("study_interviews"."kind" in ('recruiter_screen', 'technical', 'system_design', 'coding', 'behavioural', 'hiring_manager', 'other'));--> statement-breakpoint
ALTER TABLE "study_interviews" ADD CONSTRAINT "study_interviews_covers_check" CHECK (char_length("study_interviews"."covers") between 1 and 500);