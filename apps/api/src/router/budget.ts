import type { Budget } from "@exporter/contract";
import { monthUsage, readCeiling, runs } from "@exporter/runs";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { RunSettings } from "../config.ts";
import type { Admit } from "./base.ts";

/** What the budget check and the budget operation read. */
export type BudgetDeps = {
	db: PostgresJsDatabase;
	settings: Pick<RunSettings, "timeZone">;
	now: () => Date;
};

/** `YYYY-MM` of `date` in `timeZone`. */
export function monthLabel(date: Date, timeZone: string): string {
	const parts = new Intl.DateTimeFormat("en", {
		timeZone,
		year: "numeric",
		month: "2-digit",
	}).formatToParts(date);
	const part = (type: string) => parts.find((p) => p.type === type)?.value;
	return `${part("year")}-${part("month")}`;
}

/**
 * The month's usage, split as `budget.get` shows it. `monthUsage` counts
 * running and unknown runs at their caps and finished runs at what they
 * billed; the running caps are the part held.
 */
export async function readBudget({
	db,
	settings,
	now,
}: BudgetDeps): Promise<Budget> {
	const at = now();
	const ceiling = await readCeiling(db);
	const usage = await monthUsage(db, { timeZone: settings.timeZone, now: at });
	const [held] = await db
		.select({
			held: sql<number>`coalesce(sum(${runs.recordCap}), 0)::int`,
		})
		.from(runs)
		.where(
			and(
				eq(runs.status, "running"),
				gte(runs.startedAt, usage.monthStart),
				lt(runs.startedAt, usage.monthEnd),
			),
		);
	const recordsHeld = held?.held ?? 0;
	return {
		month: monthLabel(usage.monthStart, settings.timeZone),
		ceiling,
		recordsUsed: usage.used - recordsHeld,
		recordsHeld,
		refusingPaidRuns: refusal(ceiling, usage.used) !== undefined,
	};
}

function refusal(
	ceiling: number | null,
	used: number,
): { code: string; reason: string } | undefined {
	// No ceiling set means no monthly limit (the user's call, 2026-11-21).
	if (ceiling === null) return undefined;
	if (used >= ceiling) {
		return {
			code: "over_ceiling",
			reason: `over_ceiling: the month has ${used} of ${ceiling} records used or held`,
		};
	}
	return undefined;
}

/**
 * The effect gate's check for every `costly` call: refused when the month's
 * records used and held have reached the stored ceiling (none set: no limit),
 * read at the time of the call. This is the
 * safety net; `filters.run` still admits each run with its own cap in the
 * transaction that inserts it (`admit` from `@exporter/runs`).
 */
export function budgetGate(deps: BudgetDeps): Admit {
	return async () => {
		const { timeZone } = deps.settings;
		const ceiling = await readCeiling(deps.db);
		// No query needed to refuse when there is no ceiling.
		const used =
			ceiling === null
				? 0
				: (await monthUsage(deps.db, { timeZone, now: deps.now() })).used;
		const refused = refusal(ceiling, used);
		return refused === undefined
			? { ok: true }
			: { ok: false, reason: refused.reason, code: refused.code };
	};
}
