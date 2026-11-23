import type { Run } from "@exporter/contract";
import { finishRun, runs, setCeiling } from "@exporter/runs";
import { ORPCError } from "@orpc/server";
import { and, desc, eq, type SQL } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { os } from "./base.ts";
import { type BudgetDeps, readBudget } from "./budget.ts";

type RunRow = typeof runs.$inferSelect;

export function toRun(row: RunRow): Run {
	return {
		id: row.id,
		filterId: row.filterId,
		setId: row.setId,
		plugin: row.plugin,
		kind: row.kind,
		startedBy: row.startedBy,
		status: row.status,
		providerRunId: row.providerRunId,
		recordCap: row.recordCap,
		recordsBilled: row.recordsBilled,
		capHit: row.capHit,
		fetched: row.fetched,
		invalid: row.invalid,
		stored: row.stored,
		linked: row.linked,
		newPostings: row.newPostings,
		loose: row.loose,
		error: row.error,
		startedAt: row.startedAt.toISOString(),
		finishedAt: row.finishedAt?.toISOString() ?? null,
	};
}

export function runsRouter(db: PostgresJsDatabase) {
	return {
		list: os.runs.list.handler(async ({ input }) => {
			const where: SQL[] = [];
			if (input.filterId !== undefined) {
				where.push(eq(runs.filterId, input.filterId));
			}
			if (input.status !== undefined) {
				where.push(eq(runs.status, input.status));
			}
			const rows = await db
				.select()
				.from(runs)
				.where(and(...where))
				.orderBy(desc(runs.startedAt), desc(runs.id))
				.limit(input.limit);
			return { runs: rows.map(toRun) };
		}),

		get: os.runs.get.handler(async ({ input }) => {
			const [row] = await db.select().from(runs).where(eq(runs.id, input.id));
			if (!row) {
				throw new ORPCError("NOT_FOUND", {
					message: `No run with ID ${input.id}`,
				});
			}
			return toRun(row);
		}),

		abandon: os.runs.abandon.handler(async ({ input, context }) => {
			// `unknown` keeps the run counting at its cap, so abandoning a run
			// frees its filter but never frees budget.
			const finished = await finishRun(db, input.id, {
				status: "unknown",
				error: `abandoned by ${context.startedBy}: the run was stuck in running`,
			});
			const [row] = await db.select().from(runs).where(eq(runs.id, input.id));
			if (!row) {
				throw new ORPCError("NOT_FOUND", {
					message: `No run with ID ${input.id}`,
				});
			}
			if (!finished) {
				throw new ORPCError("CONFLICT", {
					message: `Run ${input.id} is ${row.status}, not running; only a running run can be abandoned`,
				});
			}
			return toRun(row);
		}),
	};
}

export function budgetRouter(deps: BudgetDeps) {
	return {
		get: os.budget.get.handler(() => readBudget(deps)),
		update: os.budget.update.handler(async ({ input }) => {
			await setCeiling(deps.db, input.ceiling);
			return readBudget(deps);
		}),
	};
}
