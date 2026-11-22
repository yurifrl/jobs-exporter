import type { Budget } from "@exporter/contract";
import { monthUsage, runs } from "@exporter/runs";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { RunSettings } from "../config.ts";
import type { Admit } from "./base.ts";

/** What the budget check and the budget operation read. */
export type BudgetDeps = {
	db: PostgresJsDatabase;
	settings: Pick<RunSettings, "ceiling" | "timeZone">;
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
		ceiling: settings.ceiling ?? null,
		recordsUsed: usage.used - recordsHeld,
		recordsHeld,
		refusingPaidRuns: refusal(settings.ceiling, usage.used) !== undefined,
	};
}

function refusal(
	ceiling: number | undefined,
	used: number,
): { code: string; reason: string } | undefined {
	// No ceiling configured means no monthly limit (Yuri's call, 2026-11-21).
	if (ceiling === undefined) return undefined;
	if (used >= ceiling) {
		return {
			code: "over_ceiling",
			reason: `over_ceiling: the month has ${used} of ${ceiling} records used or held`,
		};
	}
	return undefined;
}

/**
 * The effect gate's check for every `costly` call: refused when no ceiling
 * is set or the month's records used and held have reached it. This is the
 * safety net; `searches.run` still admits each run with its own cap in the
 * transaction that inserts it (`admit` from `@exporter/runs`).
 */
export function budgetGate(deps: BudgetDeps): Admit {
	return async () => {
		const { ceiling, timeZone } = deps.settings;
		// No query needed to refuse when there is no ceiling.
		const used =
			ceiling === undefined
				? 0
				: (await monthUsage(deps.db, { timeZone, now: deps.now() })).used;
		const refused = refusal(ceiling, used);
		return refused === undefined
			? { ok: true }
			: { ok: false, reason: refused.reason, code: refused.code };
	};
}
