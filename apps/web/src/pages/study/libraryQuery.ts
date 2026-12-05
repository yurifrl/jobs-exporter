// The Library's filters, kept in the hash query so a link or Back restores
// them: `#study/library?kind=drill&new=1&sort=hot`.

import {
	ENTRY_GROUPS,
	type EntryGroup,
	LIBRARY_SORTS,
	type LibrarySort,
	StudyLibraryInput,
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

/** The longest search the server takes (`StudyLibraryInput`'s `q`). */
export const SEARCH_MAX = 200;

/** The value when the server would take it, else null: a bad link never breaks the page. */
function valid<T>(
	schema: { safeParse(v: unknown): { success: boolean } },
	value: T | null,
): T | null {
	return value !== null && schema.safeParse(value).success ? value : null;
}

/** The filters in a hash query (with or without its `?`); bad values are dropped, a long search is cut. */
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
		topic: valid(StudyLibraryInput.shape.topic, params.get("topic")),
		starred: params.get("starred") === "1",
		fresh: params.get("new") === "1",
		since: valid(StudyLibraryInput.shape.since, since),
		q: params.get("q")?.trim().slice(0, SEARCH_MAX).trim() ?? "",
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
