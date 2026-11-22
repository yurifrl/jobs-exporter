// Retention (D72): how long a raw row lives after it was last seen, the flag
// that keeps one forever, and expiring a row in place. See "Retention" in
// docs/designs/exporter-v1.md.
//
// A row is never deleted. When it expires its description, its payloads
// (`posting_origins`) and its links to filters are dropped and `expired_at`
// is set; the row itself (ID, source, source posting ID, title, company, job),
// its classification and its dismissals stay. That is D72's "marker": when the
// source lists the job again `storeRecords` finds the row by (source, source
// posting ID), fills it in, clears `expired_at`, and the posting has its old ID.

import {
	and,
	count,
	eq,
	inArray,
	isNull,
	lt,
	type SQL,
	sql,
} from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { postingOrigins, rawPostings, rawRetention } from "./tables.ts";

export const DEFAULT_TTL_DAYS = 7;
export const MIN_TTL_DAYS = 1;
export const MAX_TTL_DAYS = 365;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Rows per transaction when expiring. */
const BATCH = 1000;

/** The retention setting: days a raw row may go unseen before it expires. */
export async function readTtlDays(db: PostgresJsDatabase): Promise<number> {
	const [row] = await db.select().from(rawRetention);
	return row?.ttlDays ?? DEFAULT_TTL_DAYS;
}

/** Changes the retention setting. Throws unless it is a whole number from 1 to 365. */
export async function setTtlDays(
	db: PostgresJsDatabase,
	ttlDays: number,
): Promise<number> {
	if (
		!Number.isSafeInteger(ttlDays) ||
		ttlDays < MIN_TTL_DAYS ||
		ttlDays > MAX_TTL_DAYS
	) {
		throw new RangeError(
			`ttlDays must be a whole number from ${MIN_TTL_DAYS} to ${MAX_TTL_DAYS}`,
		);
	}
	await db
		.insert(rawRetention)
		.values({ id: 1, ttlDays })
		.onConflictDoUpdate({ target: rawRetention.id, set: { ttlDays } });
	return ttlDays;
}

/** Sets or clears a row's keep flag. False when no row has that ID. */
export async function setKeep(
	db: PostgresJsDatabase,
	id: number,
	keep: boolean,
): Promise<boolean> {
	const rows = await db
		.update(rawPostings)
		.set({ keep })
		.where(eq(rawPostings.id, id))
		.returning({ id: rawPostings.id });
	return rows.length > 0;
}

type Transaction = Parameters<
	Parameters<PostgresJsDatabase["transaction"]>[0]
>[0];

/**
 * EXTENSION POINT: rows the sweep must never expire because a submission, or
 * a draft of one, needs them (the submission manager keeps its own copy of
 * the description, but the posting must stay listed and linked while it is
 * being worked on). The submission manager is not in this branch
 * (.agents/plans/SUBMISSION-MANAGER.md), so nothing is excluded yet. When it
 * lands, return `not exists (select 1 from submissions where
 * submissions.posting_id = raw_postings.id)` here, or the matching clause:
 * the sweep and the "expiring" count both read it, so one change covers both.
 */
function notInASubmission(): SQL {
	return sql`true`;
}

/** The moment `days` days before `now`. */
function daysAgo(now: Date, days: number): Date {
	return new Date(now.getTime() - days * DAY_MS);
}

/**
 * The raw rows of `source` the sweep may expire: live, not kept, not in a
 * submission, last seen more than `ttlDays` ago, and last seen BEFORE its
 * source's latest successful fetch started (`lastOkFetchStart`): a later
 * fetch that succeeded and did not list the job is what shows it is gone. A
 * source with no such fetch is never swept, so a source that is off or keeps
 * failing loses nothing.
 */
export function expirable(input: {
	source: string;
	now: Date;
	ttlDays: number;
	lastOkFetchStart: Date;
}): SQL {
	return and(
		eq(rawPostings.source, input.source),
		isNull(rawPostings.expiredAt),
		eq(rawPostings.keep, false),
		lt(rawPostings.lastSeenAt, daysAgo(input.now, input.ttlDays)),
		lt(rawPostings.lastSeenAt, input.lastOkFetchStart),
		notInASubmission(),
	) as SQL;
}

/**
 * Expires these rows (those still live and not kept), each batch in one
 * transaction: `expired_at` is set, the description emptied, the payloads
 * deleted. `inTransaction` runs in the same transaction with the IDs just
 * expired, for what lives in another package (the caller deletes the filter
 * links there). The row, its classification and its dismissals stay.
 * Returns the IDs expired.
 */
export async function expirePostings(
	db: PostgresJsDatabase,
	ids: readonly number[],
	options: {
		now?: Date;
		inTransaction?: (tx: Transaction, expired: number[]) => Promise<void>;
	} = {},
): Promise<number[]> {
	const now = options.now ?? new Date();
	const expired: number[] = [];
	for (let i = 0; i < ids.length; i += BATCH) {
		const batch = ids.slice(i, i + BATCH);
		await db.transaction(async (tx) => {
			// Live and unkept again here: a row kept or expired since the caller
			// chose it is left alone.
			const rows = await tx
				.update(rawPostings)
				.set({ expiredAt: now, description: "" })
				.where(
					and(
						inArray(rawPostings.id, batch),
						isNull(rawPostings.expiredAt),
						eq(rawPostings.keep, false),
					),
				)
				.returning({ id: rawPostings.id });
			if (rows.length === 0) return;
			const done = rows.map((row) => row.id);
			await tx
				.delete(postingOrigins)
				.where(inArray(postingOrigins.postingId, done));
			await options.inTransaction?.(tx, done);
			expired.push(...done);
		});
	}
	return expired;
}

export type SweepInput = {
	now: Date;
	ttlDays: number;
	/**
	 * For each source to sweep, when its latest `ok` search or feed-sync run
	 * started. A source not in the map is not swept. The caller builds it
	 * (`runs` is another package) and leaves out sources that are off.
	 */
	lastOkFetchStart: ReadonlyMap<string, Date>;
	inTransaction?: (tx: Transaction, expired: number[]) => Promise<void>;
};

/**
 * Expires every row `expirable` allows, source by source. Returns how many
 * rows expired per source (only sources with at least one).
 */
export async function sweepExpired(
	db: PostgresJsDatabase,
	input: SweepInput,
): Promise<Record<string, number>> {
	const expiredBySource: Record<string, number> = {};
	for (const [source, lastOkFetchStart] of input.lastOkFetchStart) {
		const candidates = await db
			.select({ id: rawPostings.id })
			.from(rawPostings)
			.where(
				expirable({
					source,
					now: input.now,
					ttlDays: input.ttlDays,
					lastOkFetchStart,
				}),
			);
		if (candidates.length === 0) continue;
		const expired = await expirePostings(
			db,
			candidates.map((row) => row.id),
			{
				now: input.now,
				...(input.inTransaction ? { inTransaction: input.inTransaction } : {}),
			},
		);
		if (expired.length > 0) expiredBySource[source] = expired.length;
	}
	return expiredBySource;
}

/**
 * Per source, how many live, unkept rows are already past the TTL by
 * `last_seen_at`: what the next sweep may expire, ignoring whether the
 * source has been fetched since.
 */
export async function countPastTtl(
	db: PostgresJsDatabase,
	input: { now: Date; ttlDays: number },
): Promise<Map<string, number>> {
	const rows = await db
		.select({ source: rawPostings.source, n: count() })
		.from(rawPostings)
		.where(
			and(
				isNull(rawPostings.expiredAt),
				eq(rawPostings.keep, false),
				lt(rawPostings.lastSeenAt, daysAgo(input.now, input.ttlDays)),
				notInASubmission(),
			),
		)
		.groupBy(rawPostings.source);
	return new Map(rows.map((row) => [row.source, row.n]));
}
