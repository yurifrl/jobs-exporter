// Database functions for agent runs. See "Tables" in
// docs/designs/submission-manager-sm6.md.
//
// A missing run gives `null`, never an error the router must translate.
// Functions that write take the clock; none reads it. Nothing here reads
// another package's tables: the router checks that a submission exists.

import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import { clip } from "./loop.ts";
import {
	agentRunInputs,
	agentRunSteps,
	agentRuns,
	type RunStatus,
	type StartedBy,
	type StepKind,
} from "./tables.ts";

/** A connection or a transaction handle. */
type Db = PgDatabase<PostgresJsQueryResultHKT>;

/** The advisory lock `createRunIfRoom` takes; any number no other code uses. */
const RUN_LIMIT_LOCK = 7_311_001;

/** The Temporal workflow ID of a run. Distinct from the plain numbers of search runs. */
export function workflowIdOf(runId: number): string {
	return `agent-run-${runId}`;
}

export type StoredRun = {
	id: number;
	agent: string;
	status: RunStatus;
	answer: string | null;
	error: string | null;
	parentRunId: number | null;
	submissionId: number | null;
	startedBy: StartedBy;
	workflowId: string;
	/** How many times the model was called. */
	steps: number;
	inputTokens: number;
	outputTokens: number;
	startedAt: Date;
	finishedAt: Date | null;
	inputs: { name: string; value: string }[];
};

export type StoredStep = {
	id: number;
	runId: number;
	number: number;
	kind: StepKind;
	name: string | null;
	request: string;
	result: string;
	ok: boolean;
	childRunId: number | null;
	createdAt: Date;
};

export type NewRun = {
	agent: string;
	startedBy: StartedBy;
	parentRunId?: number | null;
	submissionId?: number | null;
	inputs: readonly { name: string; value: string }[];
};

async function withInputs(
	db: Db,
	rows: (typeof agentRuns.$inferSelect)[],
): Promise<StoredRun[]> {
	if (rows.length === 0) return [];
	const inputs = await db
		.select()
		.from(agentRunInputs)
		.where(
			inArray(
				agentRunInputs.runId,
				rows.map((row) => row.id),
			),
		)
		.orderBy(asc(agentRunInputs.id));
	return rows.map((row) => ({
		...row,
		inputs: inputs
			.filter((input) => input.runId === row.id)
			.map(({ name, value }) => ({ name, value })),
	}));
}

/** Records a run that is starting, with its inputs and its workflow's ID. */
export async function createRun(
	db: Db,
	input: NewRun,
	now: Date,
): Promise<StoredRun> {
	const id = await db.transaction(async (tx) => {
		const [row] = await tx
			.insert(agentRuns)
			.values({
				agent: input.agent,
				startedBy: input.startedBy,
				parentRunId: input.parentRunId ?? null,
				submissionId: input.submissionId ?? null,
				workflowId: "",
				startedAt: now,
			})
			.returning({ id: agentRuns.id });
		if (row === undefined) throw new Error("the run was not recorded");
		await tx
			.update(agentRuns)
			.set({ workflowId: workflowIdOf(row.id) })
			.where(eq(agentRuns.id, row.id));
		if (input.inputs.length > 0) {
			await tx.insert(agentRunInputs).values(
				input.inputs.map(({ name, value }) => ({
					runId: row.id,
					name,
					value,
				})),
			);
		}
		return row.id;
	});
	const run = await getRun(db, id);
	if (run === null) throw new Error("the run was not recorded");
	return run;
}

/**
 * How many child runs the tree of this run has, counting every level from the
 * top-level run down. The same number from any run in the tree.
 */
export async function countChildRuns(db: Db, runId: number): Promise<number> {
	const rows = await db.execute<{ count: number }>(sql`
		with recursive up as (
			select id, parent_run_id from agent_runs where id = ${runId}
			union all
			select r.id, r.parent_run_id from agent_runs r join up on r.id = up.parent_run_id
		),
		root as (select id from up where parent_run_id is null),
		tree as (
			select id from agent_runs where id = (select id from root)
			union all
			select r.id from agent_runs r join tree on r.parent_run_id = tree.id
		)
		select (count(*) - 1)::int as count from tree`);
	return Math.max(0, Number(rows[0]?.count ?? 0));
}

/** How many top-level runs are in the state `running`. */
export async function countRunning(db: Db): Promise<number> {
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(agentRuns)
		.where(and(eq(agentRuns.status, "running"), isNull(agentRuns.parentRunId)));
	return row?.count ?? 0;
}

/**
 * Starts a top-level run only when fewer than `limit` are running; else says
 * how many are. Counting and inserting happen under one lock, so a burst of
 * calls cannot start more than the limit.
 */
export async function createRunIfRoom(
	db: Db,
	input: NewRun,
	now: Date,
	limit: number,
): Promise<{ ok: true; run: StoredRun } | { ok: false; running: number }> {
	return db.transaction(async (tx) => {
		await tx.execute(sql`select pg_advisory_xact_lock(${RUN_LIMIT_LOCK})`);
		const running = await countRunning(tx);
		if (running >= limit) return { ok: false as const, running };
		return { ok: true as const, run: await createRun(tx, input, now) };
	});
}

export async function getRun(db: Db, id: number): Promise<StoredRun | null> {
	const rows = await db.select().from(agentRuns).where(eq(agentRuns.id, id));
	return (await withInputs(db, rows))[0] ?? null;
}

/** Newest first. */
export async function listRuns(
	db: Db,
	filter: { agent?: string; submissionId?: number; limit?: number } = {},
): Promise<StoredRun[]> {
	const where = and(
		filter.agent === undefined ? undefined : eq(agentRuns.agent, filter.agent),
		filter.submissionId === undefined
			? undefined
			: eq(agentRuns.submissionId, filter.submissionId),
	);
	const rows = await db
		.select()
		.from(agentRuns)
		.where(where)
		.orderBy(desc(agentRuns.id))
		.limit(filter.limit ?? 50);
	return withInputs(db, rows);
}

export async function listSteps(db: Db, runId: number): Promise<StoredStep[]> {
	return db
		.select()
		.from(agentRunSteps)
		.where(eq(agentRunSteps.runId, runId))
		.orderBy(asc(agentRunSteps.number));
}

export type NewStep = {
	kind: StepKind;
	name?: string | null;
	request?: string;
	result: string;
	ok: boolean;
	childRunId?: number | null;
};

/** Adds the next step of a run, numbered after the last. The texts are clipped. */
export async function addStep(
	db: Db,
	runId: number,
	step: NewStep,
	now: Date,
): Promise<StoredStep> {
	const [row] = await db
		.insert(agentRunSteps)
		.values({
			runId,
			number: sql`(select coalesce(max(${agentRunSteps.number}), 0) + 1 from ${agentRunSteps} where ${agentRunSteps.runId} = ${runId})`,
			kind: step.kind,
			name: step.name ?? null,
			request: clip(step.request ?? ""),
			result: clip(step.result),
			ok: step.ok,
			childRunId: step.childRunId ?? null,
			createdAt: now,
		})
		.returning();
	if (row === undefined) throw new Error("the step was not recorded");
	return row;
}

/** Records a model call: its step row, and the run's call and token counts. */
export async function addModelStep(
	db: Db,
	runId: number,
	step: { text: string; inputTokens: number; outputTokens: number },
	now: Date,
): Promise<StoredStep> {
	return db.transaction(async (tx) => {
		const stored = await addStep(
			tx,
			runId,
			{ kind: "model", result: step.text, ok: true },
			now,
		);
		await tx
			.update(agentRuns)
			.set({
				steps: sql`${agentRuns.steps} + 1`,
				inputTokens: sql`${agentRuns.inputTokens} + ${step.inputTokens}`,
				outputTokens: sql`${agentRuns.outputTokens} + ${step.outputTokens}`,
			})
			.where(eq(agentRuns.id, runId));
		return stored;
	});
}

/**
 * Ends a running run. A run that is no longer running is left as it is (it
 * was cancelled, say) and `null` is returned; so a late answer never
 * overwrites a cancel.
 */
export async function finishRun(
	db: Db,
	runId: number,
	outcome: {
		status: Exclude<RunStatus, "running">;
		answer?: string | null;
		error?: string | null;
	},
	now: Date,
): Promise<StoredRun | null> {
	const [row] = await db
		.update(agentRuns)
		.set({
			status: outcome.status,
			answer: outcome.answer ?? null,
			error: outcome.error ?? null,
			finishedAt: now,
		})
		.where(and(eq(agentRuns.id, runId), eq(agentRuns.status, "running")))
		.returning({ id: agentRuns.id });
	return row === undefined ? null : getRun(db, row.id);
}
