// Fields worked out from a posting when it is stored (D64, proposed):
// where it hires and its yearly pay in USD. Whether it asks for a degree is
// the classifier's (`@exporter/classify`, D69).
// `storeRecords` writes them with the posting; `backfillDerived` recomputes
// them for rows already stored, after a reader changes.

import { asc, eq, gt } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { type RemoteScope, readRemoteScope } from "./readers/eligibility.ts";
import { yearlyUsd } from "./readers/usd.ts";
import type { Posting } from "./shape.ts";
import { postings } from "./tables.ts";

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
				id: postings.id,
				title: postings.title,
				locationText: postings.locationText,
				workplace: postings.workplace,
				description: postings.description,
				payMin: postings.payMin,
				payMax: postings.payMax,
				payCurrency: postings.payCurrency,
				remoteScope: postings.remoteScope,
				payYearlyUsd: postings.payYearlyUsd,
			})
			.from(postings)
			.where(gt(postings.id, lastId))
			.orderBy(asc(postings.id))
			.limit(batchSize);
		if (rows.length === 0) break;
		for (const row of rows) {
			scanned += 1;
			const next = derive(row);
			if (
				next.remoteScope !== row.remoteScope ||
				next.payYearlyUsd !== row.payYearlyUsd
			) {
				await db.update(postings).set(next).where(eq(postings.id, row.id));
				changed += 1;
			}
		}
		lastId = rows[rows.length - 1]?.id ?? lastId;
	}
	return { scanned, changed };
}
