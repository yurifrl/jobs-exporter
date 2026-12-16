// The sandbox chat tables (S71). See "Storage" in
// docs/designs/substrate-agents.md. `agent_runs` (tables.ts) stays the record
// of the local runtime; these record chats with a harness in an ax sandbox.
//
// Every row change sets `seq` from one sequence, `agent_chat_seq`: the change
// feed the page streams from (slice 2). There is no separate event log.

import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	bigint,
	boolean,
	check,
	index,
	integer,
	pgSequence,
	pgTable,
	text,
	timestamp,
	unique,
	uuid,
} from "drizzle-orm/pg-core";
import {
	CHAT_DESIRED,
	CHAT_STARTERS,
	CHAT_STATES,
	type ChatDesired,
	type ChatStarter,
	type ChatState,
	HARNESSES,
	type Harness,
	MAX_LEVELS,
	MAX_MESSAGE_CHARS,
	MAX_PART_CHARS,
	MAX_TITLE_CHARS,
	MESSAGE_STATES,
	type MessageState,
	PART_KINDS,
	PAUSE_REASONS,
	type PartKind,
	type PauseReason,
	REQUEST_KINDS,
	REQUEST_STATES,
	type RequestKind,
	type RequestState,
} from "./chat-rules.ts";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** `'a', 'b'` for a check constraint. */
const quoted = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

/** The change feed: every insert and update takes the next value. */
export const agentChatSeq = pgSequence("agent_chat_seq");

/** The `seq` column every chat table has. */
const seq = () =>
	bigint("seq", { mode: "number" })
		.notNull()
		.default(sql`nextval('agent_chat_seq')`);

/** One conversation with one agent in its own ax sandbox (one ax task). */
export const agentChats = pgTable(
	"agent_chats",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		title: text("title").notNull(),
		/** The agent file's name; null for a blank chat. */
		agent: text("agent"),
		harness: text("harness").$type<Harness>().notNull(),
		/** `default` (CHAT_MODEL on the host) or a model ID. */
		model: text("model").notNull(),
		/** True: the harness's built-in tools (shell, files). */
		shell: boolean("shell").notNull(),
		maxTurnMinutes: integer("max_turn_minutes").notNull(),
		/** The file's operations, fixed at creation: a later edit does not widen it. */
		tools: text("tools").array().notNull().default(sql`'{}'::text[]`),
		/** The agents it may start, fixed at creation. */
		agents: text("agents").array().notNull().default(sql`'{}'::text[]`),
		/** The file's instructions as at creation; empty for a blank chat. */
		instructions: text("instructions").notNull().default(""),
		parentChatId: integer("parent_chat_id").references(
			(): AnyPgColumn => agentChats.id,
			{ onDelete: "set null" },
		),
		/** The top-level chat of its tree; its own ID for a top-level chat. */
		rootChatId: integer("root_chat_id"),
		/** 1 for a chat the user started, one more per agent above it. */
		level: integer("level").notNull().default(1),
		state: text("state").$type<ChatState>().notNull().default("starting"),
		desired: text("desired").$type<ChatDesired>().notNull().default("run"),
		pauseReason: text("pause_reason").$type<PauseReason>(),
		error: text("error"),
		/** The ax task, set by the substrate host at bring-up. */
		taskName: text("task_name").unique(),
		workflowId: text("workflow_id").notNull(),
		/** Where the next turn forks the harness session from. */
		sessionId: text("session_id"),
		sessionAt: text("session_at"),
		/**
		 * Refers to `submissions.id` in `@exporter/submissions`. A plain integer:
		 * the key, set null on delete, is in the store's migrations.
		 */
		submissionId: integer("submission_id"),
		startedBy: text("started_by").$type<ChatStarter>().notNull(),
		/** The sandbox request that started it (a subagent); unique per parent. */
		startedByRequest: uuid("started_by_request"),
		inputTokens: integer("input_tokens").notNull().default(0),
		outputTokens: integer("output_tokens").notNull().default(0),
		createdAt: at("created_at").notNull().defaultNow(),
		lastActivityAt: at("last_activity_at").notNull().defaultNow(),
		seq: seq(),
	},
	(t) => [
		index("agent_chats_seq_idx").on(t.seq),
		index("agent_chats_parent_chat_id_idx").on(t.parentChatId),
		index("agent_chats_root_chat_id_idx").on(t.rootChatId),
		index("agent_chats_submission_id_idx").on(t.submissionId),
		unique("agent_chats_parent_chat_id_started_by_request_unique").on(
			t.parentChatId,
			t.startedByRequest,
		),
		check(
			"agent_chats_state_check",
			sql`${t.state} in (${quoted(CHAT_STATES)})`,
		),
		check(
			"agent_chats_desired_check",
			sql`${t.desired} in (${quoted(CHAT_DESIRED)})`,
		),
		check(
			"agent_chats_pause_reason_check",
			sql`${t.pauseReason} is null or ${t.pauseReason} in (${quoted(PAUSE_REASONS)})`,
		),
		check(
			"agent_chats_harness_check",
			sql`${t.harness} in (${quoted(HARNESSES)})`,
		),
		check(
			"agent_chats_started_by_check",
			sql`${t.startedBy} in (${quoted(CHAT_STARTERS)})`,
		),
		check(
			"agent_chats_level_check",
			sql`${t.level} between 1 and ${sql.raw(String(MAX_LEVELS))}`,
		),
		check(
			"agent_chats_title_check",
			sql`char_length(${t.title}) between 1 and ${sql.raw(String(MAX_TITLE_CHARS))}`,
		),
		check(
			"agent_chats_max_turn_minutes_check",
			sql`${t.maxTurnMinutes} between 1 and 240`,
		),
	],
);

/** One message to a chat's agent, in the order the agent sees them. */
export const agentChatMessages = pgTable(
	"agent_chat_messages",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		chatId: integer("chat_id")
			.notNull()
			.references(() => agentChats.id, { onDelete: "cascade" }),
		/** Given under a lock on the chat row; a retried message moves to the end. */
		position: integer("position").notNull(),
		text: text("text").notNull(),
		sentBy: text("sent_by").$type<ChatStarter>().notNull(),
		/** The chat whose agent sent it; null when a person or a program did. */
		fromChatId: integer("from_chat_id").references(
			(): AnyPgColumn => agentChats.id,
			{ onDelete: "set null" },
		),
		/** The sandbox request that sent it; unique per chat. */
		requestId: uuid("request_id"),
		state: text("state").$type<MessageState>().notNull().default("queued"),
		/** How many times a turn was started for it. */
		attempts: integer("attempts").notNull().default(0),
		/** A short line while it runs, such as "running Bash". */
		activity: text("activity"),
		error: text("error"),
		inputTokens: integer("input_tokens").notNull().default(0),
		outputTokens: integer("output_tokens").notNull().default(0),
		queuedAt: at("queued_at").notNull().defaultNow(),
		startedAt: at("started_at"),
		finishedAt: at("finished_at"),
		seq: seq(),
	},
	(t) => [
		unique("agent_chat_messages_chat_id_position_unique").on(
			t.chatId,
			t.position,
		),
		unique("agent_chat_messages_chat_id_request_id_unique").on(
			t.chatId,
			t.requestId,
		),
		index("agent_chat_messages_seq_idx").on(t.seq),
		index("agent_chat_messages_from_chat_id_idx").on(t.fromChatId),
		check(
			"agent_chat_messages_state_check",
			sql`${t.state} in (${quoted(MESSAGE_STATES)})`,
		),
		check(
			"agent_chat_messages_sent_by_check",
			sql`${t.sentBy} in (${quoted(CHAT_STARTERS)})`,
		),
		check(
			"agent_chat_messages_text_check",
			sql`char_length(${t.text}) between 1 and ${sql.raw(String(MAX_MESSAGE_CHARS))}`,
		),
	],
);

/** One piece of a reply: thinking, text or a tool call with its result. */
export const agentChatParts = pgTable(
	"agent_chat_parts",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		messageId: integer("message_id")
			.notNull()
			.references(() => agentChatMessages.id, { onDelete: "cascade" }),
		/** The turn attempt it belongs to; earlier attempts are kept. */
		attempt: integer("attempt").notNull(),
		position: integer("position").notNull(),
		kind: text("kind").$type<PartKind>().notNull(),
		toolCallId: text("tool_call_id"),
		toolName: text("tool_name"),
		/** Thinking or text, or a tool's input. */
		input: text("input").notNull().default(""),
		/** A tool's result; null until it has one. */
		output: text("output"),
		isError: boolean("is_error").notNull().default(false),
		seq: seq(),
	},
	(t) => [
		unique("agent_chat_parts_message_id_attempt_position_unique").on(
			t.messageId,
			t.attempt,
			t.position,
		),
		index("agent_chat_parts_seq_idx").on(t.seq),
		check(
			"agent_chat_parts_kind_check",
			sql`${t.kind} in (${quoted(PART_KINDS)})`,
		),
		check(
			"agent_chat_parts_text_check",
			sql`char_length(${t.input}) <= ${sql.raw(String(MAX_PART_CHARS))} and (${t.output} is null or char_length(${t.output}) <= ${sql.raw(String(MAX_PART_CHARS))})`,
		),
	],
);

/** What an agent asked the app from its sandbox: the host's record (slice 6). */
export const agentChatRequests = pgTable(
	"agent_chat_requests",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		chatId: integer("chat_id")
			.notNull()
			.references(() => agentChats.id, { onDelete: "cascade" }),
		requestId: uuid("request_id").notNull(),
		kind: text("kind").$type<RequestKind>().notNull(),
		/** The operation, for a `call`. */
		name: text("name"),
		request: text("request").notNull().default(""),
		state: text("state").$type<RequestState>().notNull().default("handling"),
		ok: boolean("ok"),
		answer: text("answer"),
		createdAt: at("created_at").notNull().defaultNow(),
		answeredAt: at("answered_at"),
		seq: seq(),
	},
	(t) => [
		unique("agent_chat_requests_chat_id_request_id_unique").on(
			t.chatId,
			t.requestId,
		),
		index("agent_chat_requests_seq_idx").on(t.seq),
		check(
			"agent_chat_requests_kind_check",
			sql`${t.kind} in (${quoted(REQUEST_KINDS)})`,
		),
		check(
			"agent_chat_requests_state_check",
			sql`${t.state} in (${quoted(REQUEST_STATES)})`,
		),
		check(
			"agent_chat_requests_text_check",
			sql`char_length(${t.request}) <= 2000 and (${t.answer} is null or char_length(${t.answer}) <= ${sql.raw(String(MAX_PART_CHARS))})`,
		),
	],
);
