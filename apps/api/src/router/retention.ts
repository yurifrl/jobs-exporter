// `retention.get`, `retention.update` and `retention.sweep` (D72): how long a
// stored posting may go unseen, and expiring the ones that did. See
// "Retention" in docs/designs/exporter-v1.md.
//
// The rules live in @exporter/postings (`expirable`, `expirePostings`,
// `sweepExpired`). This file composes what that package cannot see: the runs
// of each source (`@exporter/runs`) and the filter links to delete with each
// expired row (`@exporter/filters`). The packages never import each other, so
// the API passes the first in as data and the second as a callback that
// `expirePostings` runs in the same transaction. A third thing the API
// passes in is the rule that a posting a submission points at never expires,
// whatever the submission's state (`notInASubmission`, below).

import { filterPostings } from "@exporter/filters";
import { readTtlDays, setTtlDays, sweepExpired } from "@exporter/postings";
import { plugins, runs, sources } from "@exporter/runs";
import { submissions } from "@exporter/submissions";
import { and, eq, inArray, max, type SQL, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { os } from "./base.ts";

/**
 * A row of `raw_postings` no submission points at (D72). A submission needs
 * its posting for as long as it exists, so a row with one, a draft included,
 * never expires, kept or not. Written with the outer column spelled out:
 * drizzle leaves a column unqualified in a one-table select, where it would
 * name the inner table. Passed to the sweep and to the "expiring" count.
 */
export const notInASubmission: SQL = sql`not exists (select 1 from ${submissions} where ${submissions.postingId} = "raw_postings"."id")`;

/**
 * Per source that is on, when its latest `ok` search or feed-sync run
 * started. A source that is off, or has no successful fetch, is not in the
 * map, so the sweep never touches it.
 */
export async function lastOkFetchStarts(
	db: PostgresJsDatabase,
): Promise<Map<string, Date>> {
	const rows = await db
		.select({ source: plugins.source, startedAt: max(runs.startedAt) })
		.from(runs)
		.innerJoin(plugins, eq(plugins.name, runs.plugin))
		.innerJoin(
			sources,
			and(eq(sources.name, plugins.source), eq(sources.enabled, true)),
		)
		.where(
			and(eq(runs.status, "ok"), inArray(runs.kind, ["search", "feed_sync"])),
		)
		.groupBy(plugins.source);
	const starts = new Map<string, Date>();
	for (const row of rows) {
		if (row.startedAt !== null) starts.set(row.source, row.startedAt);
	}
	return starts;
}

/** Expires what the TTL and the safety rule allow; returns the count per source. */
export async function sweep(
	db: PostgresJsDatabase,
	now: Date,
): Promise<{ ttlDays: number; bySource: Record<string, number> }> {
	const ttlDays = await readTtlDays(db);
	const bySource = await sweepExpired(db, {
		now,
		ttlDays,
		lastOkFetchStart: await lastOkFetchStarts(db),
		canExpire: notInASubmission,
		// Links go in the same transaction as the expiry. The classification
		// and the dismissals stay: a returning posting is linked and classified
		// as before, and a posting dismissed from a filter stays dismissed.
		inTransaction: async (tx, expired) => {
			await tx
				.delete(filterPostings)
				.where(inArray(filterPostings.postingId, expired));
		},
	});
	return { ttlDays, bySource };
}

export function retentionRouter(deps: {
	db: PostgresJsDatabase;
	now: () => Date;
}) {
	const { db } = deps;
	return {
		get: os.retention.get.handler(async () => ({
			ttlDays: await readTtlDays(db),
		})),

		update: os.retention.update.handler(async ({ input }) => ({
			ttlDays: await setTtlDays(db, input.ttlDays),
		})),

		sweep: os.retention.sweep.handler(async () => {
			const { ttlDays, bySource } = await sweep(db, deps.now());
			const list = Object.entries(bySource)
				.map(([source, expired]) => ({ source, expired }))
				.sort((a, b) => a.source.localeCompare(b.source));
			return {
				ttlDays,
				total: list.reduce((sum, row) => sum + row.expired, 0),
				bySource: list,
			};
		}),
	};
}
