// Fields worked out from a posting when it is stored (D64, proposed):
// where it hires and its yearly pay in USD. Whether it asks for a degree is
// the classifier's (`@exporter/classify`, D70).
// `storeRecords` writes them with the posting; `backfillDerived` recomputes
// them for rows already stored, after a reader changes.

import { and, asc, eq, gt, isNull } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { type RemoteScope, readRemoteScope } from "./readers/eligibility.ts";
import { yearlyUsd } from "./readers/usd.ts";
import type { Posting } from "./shape.ts";
import { rawPostings } from "./tables.ts";

export type Derived = {
	remoteScope: RemoteScope;
	payYearlyUsd: number | null;
};

type DeriveInput = Pick<
	Posting,
	| "title"
	| "locationText"
	| "workplace"
	| "description"
	| "payMin"
	| "payMax"
	| "payCurrency"
>;

export function derive(posting: DeriveInput): Derived {
	return {
		remoteScope: readRemoteScope(posting),
		payYearlyUsd: yearlyUsd(posting),
	};
}

/**
 * Recomputes the derived fields of every stored posting, in batches. Safe to
 * repeat. Returns how many rows changed.
 */
export async function backfillDerived(
	db: PostgresJsDatabase,
	batchSize = 500,
): Promise<{ scanned: number; changed: number }> {
	let lastId = 0;
	let scanned = 0;
	let changed = 0;
	for (;;) {
		const rows = await db
			.select({
				id: rawPostings.id,
				title: rawPostings.title,
				locationText: rawPostings.locationText,
				workplace: rawPostings.workplace,
				description: rawPostings.description,
				payMin: rawPostings.payMin,
				payMax: rawPostings.payMax,
				payCurrency: rawPostings.payCurrency,
				remoteScope: rawPostings.remoteScope,
				payYearlyUsd: rawPostings.payYearlyUsd,
			})
			.from(rawPostings)
			// An expired row has no description to derive from.
			.where(and(gt(rawPostings.id, lastId), isNull(rawPostings.expiredAt)))
			.orderBy(asc(rawPostings.id))
			.limit(batchSize);
		if (rows.length === 0) break;
		for (const row of rows) {
			scanned += 1;
			const next = derive(row);
			if (
				next.remoteScope !== row.remoteScope ||
				next.payYearlyUsd !== row.payYearlyUsd
			) {
				await db
					.update(rawPostings)
					.set(next)
					.where(eq(rawPostings.id, row.id));
				changed += 1;
			}
		}
		lastId = rows[rows.length - 1]?.id ?? lastId;
	}
	return { scanned, changed };
}
