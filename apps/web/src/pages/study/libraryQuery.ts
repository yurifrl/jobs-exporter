// The Library's filters, kept in the hash query so a link or Back restores
// them: `#study/library?kind=drill&new=1&sort=hot`.

import {
	ENTRY_GROUPS,
	type EntryGroup,
	LIBRARY_SORTS,
	type LibrarySort,
} from "@exporter/contract";
import { hashOf } from "../../route.ts";

export type LibraryFilters = {
	kind: EntryGroup | null;
	topic: string | null;
	starred: boolean;
	fresh: boolean;
	/** A local day, YYYY-MM-DD. */
	since: string | null;
	q: string;
	sort: LibrarySort;
};

export const NO_FILTERS: LibraryFilters = {
	kind: null,
	topic: null,
	starred: false,
	fresh: false,
	since: null,
	q: "",
	sort: "newest",
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The filters in a hash query (with or without its `?`); bad values are dropped. */
export function parseLibraryQuery(
	search: string | URLSearchParams,
): LibraryFilters {
	const params =
		typeof search === "string"
			? new URLSearchParams(search.replace(/^\?/, ""))
			: search;
	const kind = params.get("kind");
	const sort = params.get("sort");
	const since = params.get("since");
	return {
		kind: ENTRY_GROUPS.find((g) => g === kind) ?? null,
		topic: params.get("topic") || null,
		starred: params.get("starred") === "1",
		fresh: params.get("new") === "1",
		since: since !== null && DAY.test(since) ? since : null,
		q: params.get("q")?.trim() ?? "",
		sort: LIBRARY_SORTS.find((s) => s === sort) ?? "newest",
	};
}

/** The hash for filters; defaults are left out (newest sort, no filter). */
export function buildLibraryHash(filters: LibraryFilters): string {
	return hashOf("study/library", {
		kind: filters.kind,
		topic: filters.topic,
		starred: filters.starred ? "1" : null,
		new: filters.fresh ? "1" : null,
		since: filters.since,
		q: filters.q.trim(),
		sort: filters.sort === "newest" ? null : filters.sort,
	});
}

export function filtersActive(filters: LibraryFilters): boolean {
	return (
		filters.kind !== null ||
		filters.topic !== null ||
		filters.starred ||
		filters.fresh ||
		filters.since !== null ||
		filters.q.trim() !== ""
	);
}

/** The kind groups' names, in the Library's filter and the home's By kind tiles. */
export const GROUP_LABEL: Record<EntryGroup, string> = {
	topic: "Topic pages",
	cards: "Cards",
	check: "Checks",
	exercise: "Exercises",
	drill: "Drills",
	diagram: "Diagrams",
	video: "Videos",
	reading: "Readings",
	prep: "Interview prep",
};
