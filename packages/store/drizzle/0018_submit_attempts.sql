CREATE TABLE "submission_attempts" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "submission_attempts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"submission_id" integer NOT NULL,
	"kind" text NOT NULL,
	"driver" text NOT NULL,
	"outcome" text,
	"reason" text,
	"final_url" text,
	"page_text" text,
	"before_path" text,
	"after_path" text,
	"fingerprint" text NOT NULL,
	"workflow_id" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "submission_attempts_kind_check" CHECK ("submission_attempts"."kind" in ('preview', 'submit')),
	CONSTRAINT "submission_attempts_driver_check" CHECK ("submission_attempts"."driver" in ('playwright', 'firecrawl')),
	CONSTRAINT "submission_attempts_outcome_check" CHECK ("submission_attempts"."outcome" is null or "submission_attempts"."outcome" in ('submitted', 'previewed', 'failed')),
	CONSTRAINT "submission_attempts_finished_check" CHECK (("submission_attempts"."outcome" is null) = ("submission_attempts"."finished_at" is null)),
	CONSTRAINT "submission_attempts_page_text_check" CHECK ("submission_attempts"."page_text" is null or length("submission_attempts"."page_text") <= 20000)
);
--> statement-breakpoint
ALTER TABLE "submissions" DROP CONSTRAINT "submissions_apply_action_check";--> statement-breakpoint
ALTER TABLE "submission_attempts" ADD CONSTRAINT "submission_attempts_submission_id_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "submission_attempts_submission_id_idx" ON "submission_attempts" USING btree ("submission_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "submission_attempts_one_running_idx" ON "submission_attempts" USING btree ("submission_id") WHERE "submission_attempts"."finished_at" is null;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_apply_action_check" CHECK ("submissions"."apply_action" in ('not_started', 'awaiting_approval', 'in_progress', 'submitted', 'failed'));