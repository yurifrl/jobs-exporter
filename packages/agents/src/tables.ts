// The agent-run tables and the lists of allowed values. See "Tables" in
// docs/designs/submission-manager-sm6.md.

import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	check,
	index,
	integer,
	pgTable,
	text,
	timestamp,
	unique,
} from "drizzle-orm/pg-core";
import { STEP_TEXT_LIMIT } from "./loop.ts";

const at = (name: string) => timestamp(name, { withTimezone: true });

export const RUN_STATUSES = ["running", "done", "failed", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** A step is a model call, an operation the agent called, or a child agent. */
export const STEP_KINDS = ["model", "tool", "agent"] as const;
export type StepKind = (typeof STEP_KINDS)[number];

/** Who started a run: the same names as the operations' callers. */
export type StartedBy = "page" | "cli" | "chat" | "mcp" | "schedule" | "agent";

/** `'a', 'b'` for a check constraint. */
const quoted = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

/** One execution of an agent file. */
export const agentRuns = pgTable(
	"agent_runs",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/** The agent's name: the file's name without its extension. */
		agent: text("agent").notNull(),
		status: text("status").$type<RunStatus>().notNull().default("running"),
		/** The model's last text; null while running or when it said nothing. */
		answer: text("answer"),
		error: text("error"),
		/** The run of the agent that called this one; null for a top-level run. */
		parentRunId: integer("parent_run_id").references(
			(): AnyPgColumn => agentRuns.id,
			{ onDelete: "set null" },
		),
		/**
		 * Refers to `submissions.id` in `@exporter/submissions`. A plain integer:
		 * the key, set null on delete, is in the store's migrations. Set when an
		 * input is named `submissionId`.
		 */
		submissionId: integer("submission_id"),
		startedBy: text("started_by").$type<StartedBy>().notNull(),
		/** The Temporal workflow's ID. */
		workflowId: text("workflow_id").notNull(),
		/** How many times the model was called. */
		steps: integer("steps").notNull().default(0),
		inputTokens: integer("input_tokens").notNull().default(0),
		outputTokens: integer("output_tokens").notNull().default(0),
		startedAt: at("started_at").notNull().defaultNow(),
		finishedAt: at("finished_at"),
	},
	(t) => [
		index("agent_runs_agent_idx").on(t.agent),
		index("agent_runs_submission_id_idx").on(t.submissionId),
		index("agent_runs_parent_run_id_idx").on(t.parentRunId),
		check(
			"agent_runs_status_check",
			sql`${t.status} in (${quoted(RUN_STATUSES)})`,
		),
		check(
			"agent_runs_finished_check",
			sql`(${t.status} = 'running') = (${t.finishedAt} is null)`,
		),
	],
);

/** What a run was asked: one row per input, the value as text. */
export const agentRunInputs = pgTable(
	"agent_run_inputs",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		runId: integer("run_id")
			.notNull()
			.references(() => agentRuns.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		value: text("value").notNull(),
	},
	(t) => [unique("agent_run_inputs_run_id_name_unique").on(t.runId, t.name)],
);

/** One step of a run, with short text summaries and no payloads. */
export const agentRunSteps = pgTable(
	"agent_run_steps",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		runId: integer("run_id")
			.notNull()
			.references(() => agentRuns.id, { onDelete: "cascade" }),
		/** 1, 2, 3 ... in the order the steps happened. */
		number: integer("number").notNull(),
		kind: text("kind").$type<StepKind>().notNull(),
		/** The operation or agent called; null for a model step. */
		name: text("name"),
		/** The tool's input as text; empty for a model step. */
		request: text("request").notNull().default(""),
		/** The model's text, the tool's outcome, or the error. */
		result: text("result").notNull().default(""),
		ok: boolean("ok").notNull(),
		/** The run of the called agent; null unless the step is an `agent` step. */
		childRunId: integer("child_run_id").references(() => agentRuns.id, {
			onDelete: "set null",
		}),
		createdAt: at("created_at").notNull().defaultNow(),
	},
	(t) => [
		unique("agent_run_steps_run_id_number_unique").on(t.runId, t.number),
		index("agent_run_steps_child_run_id_idx").on(t.childRunId),
		check(
			"agent_run_steps_kind_check",
			sql`${t.kind} in (${quoted(STEP_KINDS)})`,
		),
		check(
			"agent_run_steps_text_check",
			sql`char_length(${t.request}) <= ${sql.raw(String(STEP_TEXT_LIMIT))} and char_length(${t.result}) <= ${sql.raw(String(STEP_TEXT_LIMIT))}`,
		),
		check(
			"agent_run_steps_child_check",
			sql`${t.childRunId} is null or ${t.kind} = 'agent'`,
		),
	],
);
