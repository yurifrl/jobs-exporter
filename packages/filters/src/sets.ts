// What a global filter asks of one source (D72): the custom sets that turn it
// into fetches. See "Custom sets" in docs/designs/exporter-v1.md.

import { type SQL, type SQLWrapper, sql } from "drizzle-orm";

/** The columns of `filter_source_sets` the resolution reads. */
export type SourceSet = {
	id: number;
	/** Null: the source-wide row, which applies to every global filter. */
	filterId: number | null;
	custom: Record<string, unknown>;
	cap: number | null;
	changedAt: Date;
};

/** One fetch of a source for a filter, as the rows resolve it. */
export type Fetch = {
	/** The row the fetch is made for; null when the filter has none on the source. */
	setId: number | null;
	/**
	 * The custom values, before the plugin's own defaults: the source-wide row
	 * overlaid by the filter's row. The plugin's `customFields` schema fills
	 * what is left out.
	 */
	custom: Record<string, unknown>;
	/** The cap of the run. */
	cap: number;
	/**
	 * When the values last changed, or null when nothing was ever set. A fetch
	 * ignores earlier runs when it asks for `since`; see `sinceFloor`.
	 */
	changedAt: Date | null;
};

/**
 * The fetches of one global filter on one source. `rows` are the
 * `filter_source_sets` of that source (rows of other filters are ignored).
 *
 * - No row for the filter: ONE fetch with the source-wide row's custom values
 *   (or none), cap = source-wide cap, else the filter's.
 * - N rows for the filter: N fetches, one per row (in `id` order), each row's
 *   `custom` laid over the source-wide `custom`, cap = the row's, else the
 *   source-wide, else the filter's.
 *
 * Pure.
 */
export function resolveFetches(
	filter: { id: number; cap: number },
	rows: readonly SourceSet[],
): Fetch[] {
	const wide = rows.find((row) => row.filterId === null);
	const own = rows
		.filter((row) => row.filterId === filter.id)
		.sort((a, b) => a.id - b.id);
	if (own.length === 0) {
		return [
			{
				setId: null,
				custom: { ...wide?.custom },
				cap: wide?.cap ?? filter.cap,
				changedAt: wide?.changedAt ?? null,
			},
		];
	}
	return own.map((row) => ({
		setId: row.id,
		custom: { ...wide?.custom, ...row.custom },
		cap: row.cap ?? wide?.cap ?? filter.cap,
		changedAt:
			wide !== undefined && wide.changedAt > row.changedAt
				? wide.changedAt
				: row.changedAt,
	}));
}

/**
 * The time before which an earlier `ok` run no longer counts for `since`:
 * whichever is later of the filter's last title change and the fetch's last
 * change of values. Pure.
 */
export function sinceFloor(
	titleChangedAt: Date,
	fetchChangedAt: Date | null,
): Date {
	return fetchChangedAt !== null && fetchChangedAt > titleChangedAt
		? fetchChangedAt
		: titleChangedAt;
}

/**
 * Whether at least one enabled filter with a title links the posting whose ID
 * `postingId` names (a column or a value): a posting only an accept-everything
 * filter matched is not classified. For use in a `where`.
 */
export function matchedByTitledFilter(postingId: SQLWrapper): SQL {
	return sql`exists (
		select 1 from filter_postings fp
		join filters f on f.id = fp.filter_id
		where fp.posting_id = ${postingId} and f.enabled and f.title <> ''
	)`;
}
