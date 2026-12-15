CREATE SEQUENCE "public"."agent_chat_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "agent_chat_messages" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_chat_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"chat_id" integer NOT NULL,
	"position" integer NOT NULL,
	"text" text NOT NULL,
	"sent_by" text NOT NULL,
	"from_chat_id" integer,
	"request_id" uuid,
	"state" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"activity" text,
	"error" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"seq" bigint DEFAULT nextval('agent_chat_seq') NOT NULL,
	CONSTRAINT "agent_chat_messages_chat_id_position_unique" UNIQUE("chat_id","position"),
	CONSTRAINT "agent_chat_messages_chat_id_request_id_unique" UNIQUE("chat_id","request_id"),
	CONSTRAINT "agent_chat_messages_state_check" CHECK ("agent_chat_messages"."state" in ('queued', 'running', 'done', 'failed', 'stopped')),
	CONSTRAINT "agent_chat_messages_sent_by_check" CHECK ("agent_chat_messages"."sent_by" in ('page', 'cli', 'chat', 'mcp', 'schedule', 'agent', 'webhook')),
	CONSTRAINT "agent_chat_messages_text_check" CHECK (char_length("agent_chat_messages"."text") between 1 and 100000)
);
--> statement-breakpoint
CREATE TABLE "agent_chat_parts" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_chat_parts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"message_id" integer NOT NULL,
	"attempt" integer NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"tool_call_id" text,
	"tool_name" text,
	"input" text DEFAULT '' NOT NULL,
	"output" text,
	"is_error" boolean DEFAULT false NOT NULL,
	"seq" bigint DEFAULT nextval('agent_chat_seq') NOT NULL,
	CONSTRAINT "agent_chat_parts_message_id_attempt_position_unique" UNIQUE("message_id","attempt","position"),
	CONSTRAINT "agent_chat_parts_kind_check" CHECK ("agent_chat_parts"."kind" in ('thinking', 'text', 'tool')),
	CONSTRAINT "agent_chat_parts_text_check" CHECK (char_length("agent_chat_parts"."input") <= 20000 and ("agent_chat_parts"."output" is null or char_length("agent_chat_parts"."output") <= 20000))
);
--> statement-breakpoint
CREATE TABLE "agent_chat_requests" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_chat_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"chat_id" integer NOT NULL,
	"request_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text,
	"request" text DEFAULT '' NOT NULL,
	"state" text DEFAULT 'handling' NOT NULL,
	"ok" boolean,
	"answer" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	"seq" bigint DEFAULT nextval('agent_chat_seq') NOT NULL,
	CONSTRAINT "agent_chat_requests_chat_id_request_id_unique" UNIQUE("chat_id","request_id"),
	CONSTRAINT "agent_chat_requests_kind_check" CHECK ("agent_chat_requests"."kind" in ('call', 'agents_start', 'agents_send', 'agents_status', 'agents_wait', 'agents_list')),
	CONSTRAINT "agent_chat_requests_state_check" CHECK ("agent_chat_requests"."state" in ('handling', 'answered')),
	CONSTRAINT "agent_chat_requests_text_check" CHECK (char_length("agent_chat_requests"."request") <= 2000 and ("agent_chat_requests"."answer" is null or char_length("agent_chat_requests"."answer") <= 20000))
);
--> statement-breakpoint
CREATE TABLE "agent_chats" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_chats_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"title" text NOT NULL,
	"agent" text,
	"harness" text NOT NULL,
	"model" text NOT NULL,
	"shell" boolean NOT NULL,
	"max_turn_minutes" integer NOT NULL,
	"tools" text[] DEFAULT '{}'::text[] NOT NULL,
	"agents" text[] DEFAULT '{}'::text[] NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"parent_chat_id" integer,
	"root_chat_id" integer,
	"level" integer DEFAULT 1 NOT NULL,
	"state" text DEFAULT 'starting' NOT NULL,
	"desired" text DEFAULT 'run' NOT NULL,
	"pause_reason" text,
	"error" text,
	"task_name" text,
	"workflow_id" text NOT NULL,
	"session_id" text,
	"session_at" text,
	"submission_id" integer,
	"started_by" text NOT NULL,
	"started_by_request" uuid,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seq" bigint DEFAULT nextval('agent_chat_seq') NOT NULL,
	CONSTRAINT "agent_chats_task_name_unique" UNIQUE("task_name"),
	CONSTRAINT "agent_chats_parent_chat_id_started_by_request_unique" UNIQUE("parent_chat_id","started_by_request"),
	CONSTRAINT "agent_chats_state_check" CHECK ("agent_chats"."state" in ('starting', 'ready', 'working', 'pausing', 'paused', 'failed', 'deleting', 'deleted', 'ended')),
	CONSTRAINT "agent_chats_desired_check" CHECK ("agent_chats"."desired" in ('run', 'paused', 'deleted')),
	CONSTRAINT "agent_chats_pause_reason_check" CHECK ("agent_chats"."pause_reason" is null or "agent_chats"."pause_reason" in ('owner', 'idle')),
	CONSTRAINT "agent_chats_harness_check" CHECK ("agent_chats"."harness" in ('claude-code', 'omp')),
	CONSTRAINT "agent_chats_started_by_check" CHECK ("agent_chats"."started_by" in ('page', 'cli', 'chat', 'mcp', 'schedule', 'agent', 'webhook')),
	CONSTRAINT "agent_chats_level_check" CHECK ("agent_chats"."level" between 1 and 3),
	CONSTRAINT "agent_chats_title_check" CHECK (char_length("agent_chats"."title") between 1 and 120),
	CONSTRAINT "agent_chats_max_turn_minutes_check" CHECK ("agent_chats"."max_turn_minutes" between 1 and 240)
);
--> statement-breakpoint
ALTER TABLE "agent_chat_messages" ADD CONSTRAINT "agent_chat_messages_chat_id_agent_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."agent_chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_chat_messages" ADD CONSTRAINT "agent_chat_messages_from_chat_id_agent_chats_id_fk" FOREIGN KEY ("from_chat_id") REFERENCES "public"."agent_chats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_chat_parts" ADD CONSTRAINT "agent_chat_parts_message_id_agent_chat_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."agent_chat_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_chat_requests" ADD CONSTRAINT "agent_chat_requests_chat_id_agent_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."agent_chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_chats" ADD CONSTRAINT "agent_chats_parent_chat_id_agent_chats_id_fk" FOREIGN KEY ("parent_chat_id") REFERENCES "public"."agent_chats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_chat_messages_seq_idx" ON "agent_chat_messages" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "agent_chat_messages_from_chat_id_idx" ON "agent_chat_messages" USING btree ("from_chat_id");--> statement-breakpoint
CREATE INDEX "agent_chat_parts_seq_idx" ON "agent_chat_parts" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "agent_chat_requests_seq_idx" ON "agent_chat_requests" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "agent_chats_seq_idx" ON "agent_chats" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "agent_chats_parent_chat_id_idx" ON "agent_chats" USING btree ("parent_chat_id");--> statement-breakpoint
CREATE INDEX "agent_chats_root_chat_id_idx" ON "agent_chats" USING btree ("root_chat_id");--> statement-breakpoint
CREATE INDEX "agent_chats_submission_id_idx" ON "agent_chats" USING btree ("submission_id");