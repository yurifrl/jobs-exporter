// The admit step: the monthly budget check and the insertion of the run, in
// one transaction. See "A search run" and "The spending limit" in
// docs/designs/exporter-v1.md.
//
// Usage for a month counts every run started in that month (in the given time
// zone): records billed on finished runs, plus the cap of every `running` run,
// plus the cap of every `unknown` run. A run of a plugin that does not bill per
// record is inserted holding a cap of 0 and is never refused for budget, so it
// adds nothing to the sum.

import { and, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
	plugins,
	type RecordLimit,
	type RunKind,
	runs,
	type StartedBy,
} from "./tables.ts";

type Db = PostgresJsDatabase;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type BudgetOptions = {
	/** `MONTHLY_RECORD_CEILING`. Undefined refuses every billed run. */
	ceiling: number | undefined;
	/** IANA zone the month is counted in, for example `America/Sao_Paulo`. */
	timeZone: string;
	/** The time of admission; also the run's `started_at`. Default: now. */
	now?: Date;
};

export type RunRequest = {
	/** Null for a feed sync. */
	filterId: number | null;
	/**
	 * The custom set a search run is for (`filter_source_sets.id`); null when
	 * the filter has none on the source, and for everything but a search run.
	 */
	setId?: number | null;
	plugin: string;
	kind: RunKind;
	startedBy: StartedBy;
	/** Records this run may bill; held against the ceiling until it finishes. */
	recordCap: number;
	/** False for a plugin that does not bill per record: no budget check. */
	billsPerRecord: boolean;
};

export type AdmitRefusal =
	| "no_ceiling"
	| "over_ceiling"
	| "already_running"
	| "unattended_unenforced";

export type AdmitResult =
	| { ok: true; runId: number }
	| {
			ok: false;
			reason: AdmitRefusal;
			message: string;
			/** The `refused` run recorded for a budget refusal. */
			refusedRunId?: number;
	  };

/**
 * Whether a run of `plugin` bills provider records: a search plugin whose
 * provider is not free. Such a run holds its cap against the monthly
 * ceiling, and its source cannot be switched on without one.
 */
export function billsPerRecord(plugin: {
	kind: "search" | "feed";
	enforcesRecordLimit: RecordLimit;
}): boolean {
	return plugin.kind === "search" && plugin.enforcesRecordLimit !== "free";
}

export type MonthUsage = {
	/** Records used and held in the month. */
	used: number;
	monthStart: Date;
	monthEnd: Date;
};

/**
 * Admits a run or refuses it. In one transaction, serialised against every
 * other admission by a transaction-level advisory lock:
 *
 * 1. refuses when the same filter, plugin and set already have a `running`
 *    run (two sets of one filter on one source may run together);
 * 2. for a plugin that bills per record, refuses when no ceiling is set or
 *    when usage + this cap would exceed it, and records the run as `refused`;
 * 3. otherwise inserts the run as `running`, holding its cap.
 */
export async function admit(
	db: Db,
	run: RunRequest,
	options: BudgetOptions,
): Promise<AdmitResult> {
	if (!Number.isInteger(run.recordCap) || run.recordCap < 0) {
		throw new RangeError("recordCap must be a whole number of 0 or more");
	}
	const { ceiling, timeZone } = options;
	if (ceiling !== undefined && (!Number.isFinite(ceiling) || ceiling < 0)) {
		throw new RangeError("ceiling must be a number of 0 or more");
	}
	const now = options.now ?? new Date();

	return db.transaction(async (tx) => {
		// Read committed is enough under the lock: each statement after it sees
		// every admission committed before it.
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext('exporter.runs.admit'))`,
		);

		const [running] = await tx
			.select({ id: runs.id })
			.from(runs)
			.where(
				and(
					eq(runs.status, "running"),
					eq(runs.plugin, run.plugin),
					sql`${runs.filterId} is not distinct from ${run.filterId}`,
					sql`${runs.setId} is not distinct from ${run.setId ?? null}`,
				),
			)
			.limit(1);
		if (running) {
			return {
				ok: false,
				reason: "already_running",
				message: `run ${running.id} of ${run.plugin} for this filter${run.setId == null ? "" : " and set"} is unfinished`,
			} as const;
		}

		if (run.billsPerRecord) {
			const refusal = await budgetRefusal(tx, run.recordCap, ceiling, {
				timeZone,
				now,
			});
			if (refusal) {
				const [row] = await tx
					.insert(runs)
					.values({
						...runColumns(run, now),
						status: "refused",
						recordsBilled: 0,
						error: refusal.message,
						finishedAt: now,
					})
					.returning({ id: runs.id });
				return { ok: false, ...refusal, refusedRunId: row?.id } as const;
			}
		}

		const [row] = await tx
			.insert(runs)
			.values({
				...runColumns(run, now),
				recordCap: run.billsPerRecord ? run.recordCap : 0,
				status: "running",
			})
			.returning({ id: runs.id });
		if (!row) throw new Error("inserting the run returned no row");
		return { ok: true, runId: row.id } as const;
	});
}

/**
 * Records a run refused before admission (for example by the unattended
 * rule, `unattendedRefusal`): a `refused` row that holds and bills nothing,
 * so the runs list shows the refusal.
 */
export async function refuseRun(
	db: Db,
	run: RunRequest,
	refusal: { reason: AdmitRefusal; message: string },
	options: { now?: Date } = {},
): Promise<AdmitResult> {
	const now = options.now ?? new Date();
	const [row] = await db
		.insert(runs)
		.values({
			...runColumns(run, now),
			status: "refused",
			recordsBilled: 0,
			error: `${refusal.reason}: ${refusal.message}`,
			finishedAt: now,
		})
		.returning({ id: runs.id });
	return { ok: false, ...refusal, refusedRunId: row?.id };
}

async function budgetRefusal(
	tx: Tx,
	cap: number,
	ceiling: number | undefined,
	month: { timeZone: string; now: Date },
): Promise<{ reason: AdmitRefusal; message: string } | undefined> {
	// No ceiling configured means no monthly limit (Yuri's call, 2026-11-21).
	if (ceiling === undefined) return undefined;
	const { used } = await usageIn(tx, month.timeZone, month.now);
	if (used + cap > ceiling) {
		return {
			reason: "over_ceiling",
			message: `the month has ${used} of ${ceiling} records used or held; a cap of ${cap} would exceed it`,
		};
	}
	return undefined;
}

function runColumns(run: RunRequest, now: Date) {
	return {
		filterId: run.filterId,
		setId: run.setId ?? null,
		plugin: run.plugin,
		kind: run.kind,
		startedBy: run.startedBy,
		recordCap: run.recordCap,
		startedAt: now,
	};
}

/** The records used and held in the calendar month of `now` in `timeZone`. */
export async function monthUsage(
	db: Db,
	options: { timeZone: string; now?: Date },
): Promise<MonthUsage> {
	return usageIn(db, options.timeZone, options.now ?? new Date());
}

async function usageIn(
	db: Db | Tx,
	timeZone: string,
	now: Date,
): Promise<MonthUsage> {
	// Postgres knows the zone rules; an unknown zone is an error from it.
	const local = sql`date_trunc('month', ${now.toISOString()}::timestamptz at time zone ${timeZone})`;
	const [bounds] = await db.execute<{ start: number; end: number }>(sql`
		select
			extract(epoch from ${local} at time zone ${timeZone})::float8 as start,
			extract(epoch from (${local} + interval '1 month') at time zone ${timeZone})::float8 as end
	`);
	if (!bounds) throw new Error("computing the month returned no row");
	const monthStart = new Date(Number(bounds.start) * 1000);
	const monthEnd = new Date(Number(bounds.end) * 1000);

	const [row] = await db
		.select({
			used: sql<number>`coalesce(sum(case when ${runs.status} in ('running', 'unknown') then ${runs.recordCap} else coalesce(${runs.recordsBilled}, 0) end), 0)::int`,
		})
		.from(runs)
		.where(and(gte(runs.startedAt, monthStart), lt(runs.startedAt, monthEnd)));
	return { used: row?.used ?? 0, monthStart, monthEnd };
}

export type RunOutcome =
	| {
			status: "ok" | "failed";
			/** What the provider billed; replaces the held cap. */
			recordsBilled: number;
			capHit?: boolean;
			counts?: RunCounts;
			error?: string | null;
			providerRunId?: string | null;
			now?: Date;
	  }
	| {
			/** The trigger's outcome is not known: the run keeps its cap. */
			status: "unknown";
			counts?: RunCounts;
			error?: string | null;
			providerRunId?: string | null;
			now?: Date;
	  };

export type RunCounts = {
	fetched?: number;
	invalid?: number;
	stored?: number;
	linked?: number;
	newPostings?: number;
	loose?: number;
};

/**
 * Finishes a `running` run: sets its status and counts, and replaces the held
 * cap with the records billed (an `unknown` run keeps counting at its cap).
 * Returns false when the run is not `running`, so a repeated call changes
 * nothing.
 *
 * One exception: an `unknown` run (marked so by the API after a start that
 * timed out, or abandoned from the page) whose workflow did run and reports
 * an `ok` or `failed` outcome with a provider run ID takes that outcome, so
 * its real counts and billing are kept.
 */
export async function finishRun(
	db: Db,
	runId: number,
	outcome: RunOutcome,
): Promise<boolean> {
	const fetched = outcome.counts?.fetched;
	return db.transaction(async (tx) => {
		const updated = await tx
			.update(runs)
			.set({
				status: outcome.status,
				recordsBilled:
					outcome.status === "unknown" ? null : outcome.recordsBilled,
				capHit:
					outcome.status === "unknown" ? false : (outcome.capHit ?? false),
				...outcome.counts,
				error: outcome.error ?? null,
				...(outcome.providerRunId !== undefined
					? { providerRunId: outcome.providerRunId }
					: {}),
				finishedAt: outcome.now ?? new Date(),
				// A search run that fetched past its cap billed past what was
				// held: its provider does not enforce the limit.
				capExceeded:
					fetched === undefined
						? false
						: sql`${runs.kind} = 'search' and ${fetched} > ${runs.recordCap}`,
			})
			.where(
				and(
					eq(runs.id, runId),
					outcome.status !== "unknown" && outcome.providerRunId
						? inArray(runs.status, ["running", "unknown"])
						: eq(runs.status, "running"),
				),
			)
			.returning({
				id: runs.id,
				plugin: runs.plugin,
				capExceeded: runs.capExceeded,
			});
		const [row] = updated;
		if (row?.capExceeded) {
			// From now on the plugin runs only when attended (`unattendedRefusal`).
			await tx
				.update(plugins)
				.set({ capExceededRunId: row.id })
				.where(
					and(eq(plugins.name, row.plugin), isNull(plugins.capExceededRunId)),
				);
		}
		return row !== undefined;
	});
}

/**
 * Saves the provider's run ID on a `running` run, right after `trigger`
 * returns it, or on an `unknown` run that has none yet (see `finishRun`).
 * Returns false otherwise, so a finished run is never changed.
 */
export async function setProviderRunId(
	db: Db,
	runId: number,
	providerRunId: string,
): Promise<boolean> {
	const updated = await db
		.update(runs)
		.set({ providerRunId })
		.where(
			and(
				eq(runs.id, runId),
				or(
					eq(runs.status, "running"),
					and(eq(runs.status, "unknown"), isNull(runs.providerRunId)),
				),
			),
		)
		.returning({ id: runs.id });
	return updated.length > 0;
}
