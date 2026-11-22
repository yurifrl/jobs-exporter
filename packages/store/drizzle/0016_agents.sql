CREATE TABLE "agent_run_inputs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_run_inputs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"run_id" integer NOT NULL,
	"name" text NOT NULL,
	"value" text NOT NULL,
	CONSTRAINT "agent_run_inputs_run_id_name_unique" UNIQUE("run_id","name")
);
--> statement-breakpoint
CREATE TABLE "agent_run_steps" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_run_steps_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"run_id" integer NOT NULL,
	"number" integer NOT NULL,
	"kind" text NOT NULL,
	"name" text,
	"request" text DEFAULT '' NOT NULL,
	"result" text DEFAULT '' NOT NULL,
	"ok" boolean NOT NULL,
	"child_run_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_run_steps_run_id_number_unique" UNIQUE("run_id","number"),
	CONSTRAINT "agent_run_steps_kind_check" CHECK ("agent_run_steps"."kind" in ('model', 'tool', 'agent')),
	CONSTRAINT "agent_run_steps_text_check" CHECK (char_length("agent_run_steps"."request") <= 2000 and char_length("agent_run_steps"."result") <= 2000),
	CONSTRAINT "agent_run_steps_child_check" CHECK ("agent_run_steps"."child_run_id" is null or "agent_run_steps"."kind" = 'agent')
);
--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"agent" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"answer" text,
	"error" text,
	"parent_run_id" integer,
	"submission_id" integer,
	"started_by" text NOT NULL,
	"workflow_id" text NOT NULL,
	"steps" integer DEFAULT 0 NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "agent_runs_status_check" CHECK ("agent_runs"."status" in ('running', 'done', 'failed', 'cancelled')),
	CONSTRAINT "agent_runs_finished_check" CHECK (("agent_runs"."status" = 'running') = ("agent_runs"."finished_at" is null))
);
--> statement-breakpoint
ALTER TABLE "agent_run_inputs" ADD CONSTRAINT "agent_run_inputs_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_steps" ADD CONSTRAINT "agent_run_steps_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_steps" ADD CONSTRAINT "agent_run_steps_child_run_id_agent_runs_id_fk" FOREIGN KEY ("child_run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_parent_run_id_agent_runs_id_fk" FOREIGN KEY ("parent_run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_run_steps_child_run_id_idx" ON "agent_run_steps" USING btree ("child_run_id");--> statement-breakpoint
CREATE INDEX "agent_runs_agent_idx" ON "agent_runs" USING btree ("agent");--> statement-breakpoint
CREATE INDEX "agent_runs_submission_id_idx" ON "agent_runs" USING btree ("submission_id");--> statement-breakpoint
CREATE INDEX "agent_runs_parent_run_id_idx" ON "agent_runs" USING btree ("parent_run_id");