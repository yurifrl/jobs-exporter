// The Library (`#study/library`): every entry the study update has written,
// filtered, sorted and searched. The filters live in the hash query, so a
// link or Back restores them; the search box keeps the query up to date with
// replaceState, so typing does not fill the history. A new filter loads
// behind the old results, which stay on screen (dimmed) at the same height.

import type { EntryView, StudyLibraryOutput } from "@exporter/contract";
import { ENTRY_GROUPS, LIBRARY_SORTS } from "@exporter/contract";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { client, type Failure, failureOf } from "../../client.ts";
import { ErrorNote } from "../../components/ui.tsx";
import { navigate, parseHash, useHash } from "../../route.ts";
import { daysAgo, dayText, EntryCard, EntryRow } from "./home/entries.tsx";
import { StarProvider } from "./home/stars.tsx";
import {
	buildLibraryHash,
	filtersActive,
	GROUP_LABEL,
	type LibraryFilters,
	NO_FILTERS,
	parseLibraryQuery,
	SEARCH_MAX,
} from "./libraryQuery.ts";
import "./study.css";

export const PAGE_SIZE = 18;
export const VIEW_KEY = "study-library-view";
const SEARCH_DEBOUNCE_MS = 250;

const SORT_LABEL: Record<(typeof LIBRARY_SORTS)[number], string> = {
	newest: "Newest",
	hot: "Hot",
	due: "Due",
	shortest: "Shortest",
};

type View = "list" | "grid";

function readView(): View {
	try {
		return localStorage.getItem(VIEW_KEY) === "grid" ? "grid" : "list";
	} catch {
		return "list";
	}
}

type Loaded = Pick<
	StudyLibraryOutput,
	"entries" | "total" | "all" | "counts" | "today"
> & {
	/** The filters these results came for: Load more asks with the same, and day headers show only for newest. */
	filters: LibraryFilters;
};

async function fetchPage(
	filters: LibraryFilters,
	offset: number,
): Promise<Loaded> {
	const result = await client.study.library({
		...(filters.kind === null ? {} : { kind: filters.kind }),
		...(filters.topic === null ? {} : { topic: filters.topic }),
		...(filters.starred ? { starred: "yes" as const } : {}),
		...(filters.fresh ? { new: "yes" as const } : {}),
		...(filters.since === null ? {} : { since: filters.since }),
		...(filters.q === "" ? {} : { q: filters.q }),
		sort: filters.sort,
		limit: PAGE_SIZE,
		offset,
	});
	return { ...result, filters };
}

/** "Today · 4 December", "Yesterday · 3 December", then "2 December". */
export function dayHeading(day: string, today: string): string {
	const ago = daysAgo(day, today);
	const text = dayText(day);
	return ago === 0
		? `Today · ${text}`
		: ago === 1
			? `Yesterday · ${text}`
			: text;
}

/** Entries in runs of the same day (they arrive newest first). */
export function groupByDay(
	entries: readonly EntryView[],
): { day: string; entries: EntryView[] }[] {
	const groups: { day: string; entries: EntryView[] }[] = [];
	for (const entry of entries) {
		const last = groups.at(-1);
		if (last?.day === entry.day) last.entries.push(entry);
		else groups.push({ day: entry.day, entries: [entry] });
	}
	return groups;
}

/** "No entry in Drills, about Terraform and is new." */
function describe(filters: LibraryFilters, topicTitle: string | null): string {
	const parts: string[] = [];
	if (filters.kind) parts.push(`in ${GROUP_LABEL[filters.kind]}`);
	if (filters.topic) parts.push(`about ${topicTitle ?? filters.topic}`);
	if (filters.q.trim()) parts.push(`contains “${filters.q.trim()}”`);
	if (filters.starred) parts.push("is starred");
	if (filters.fresh) parts.push("is new");
	if (filters.since) parts.push(`changed since ${dayText(filters.since)}`);
	const last = parts.pop();
	if (last === undefined) return "is here yet";
	return parts.length === 0 ? last : `${parts.join(", ")} and ${last}`;
}

export function StudyLibrary() {
	return (
		<StarProvider>
			<LibraryBody />
		</StarProvider>
	);
}

function LibraryBody() {
	const hash = useHash();
	const [filters, setFilters] = useState<LibraryFilters>(() =>
		parseLibraryQuery(parseHash(location.hash).params),
	);
	const filtersRef = useRef(filters);
	filtersRef.current = filters;
	const [text, setText] = useState(filters.q);
	const textRef = useRef(text);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [view, setView] = useState<View>(readView);
	const [data, setData] = useState<Loaded | null>(null);
	const [loading, setLoading] = useState(true);
	const [loadingMore, setLoadingMore] = useState(false);
	const [failure, setFailure] = useState<Failure | null>(null);
	const call = useRef(0);

	// Back and Forward (or a pasted link): the hash is the truth.
	useEffect(() => {
		const parsed = parseLibraryQuery(parseHash(hash).params);
		if (buildLibraryHash(parsed) !== buildLibraryHash(filtersRef.current)) {
			if (timer.current) clearTimeout(timer.current);
			setFilters(parsed);
			setText(parsed.q);
			textRef.current = parsed.q;
		}
	}, [hash]);

	// A new filter loads behind the old results.
	useEffect(() => {
		const id = ++call.current;
		setLoading(true);
		setLoadingMore(false);
		setFailure(null);
		fetchPage(filters, 0).then(
			(result) => {
				if (id !== call.current) return;
				setData(result);
				setLoading(false);
			},
			(error: unknown) => {
				if (id !== call.current) return;
				setFailure(failureOf(error));
				setLoading(false);
			},
		);
	}, [filters]);

	useEffect(
		() => () => {
			if (timer.current) clearTimeout(timer.current);
		},
		[],
	);

	/** A filter click: a new entry in the history. */
	const apply = (change: Partial<LibraryFilters>) => {
		if (timer.current) clearTimeout(timer.current);
		const next = {
			...filtersRef.current,
			q: textRef.current.trim(),
			...change,
		};
		setFilters(next);
		setText(next.q);
		textRef.current = next.q;
		navigate(buildLibraryHash(next));
	};

	const type = (value: string) => {
		setText(value);
		textRef.current = value;
		if (timer.current) clearTimeout(timer.current);
		timer.current = setTimeout(() => {
			const q = textRef.current.trim();
			if (q === filtersRef.current.q) return;
			const next = { ...filtersRef.current, q };
			setFilters(next);
			history.replaceState(null, "", buildLibraryHash(next));
		}, SEARCH_DEBOUNCE_MS);
	};

	const chooseView = (next: View) => {
		setView(next);
		try {
			localStorage.setItem(VIEW_KEY, next);
		} catch {
			// a private window: the choice lasts for this page only
		}
	};

	// Load more waits for any load in flight, asks with the filters the shown
	// results came for, and drops a page that came for other filters.
	const loadMore = useCallback(() => {
		if (data === null || loading || loadingMore) return;
		const id = ++call.current;
		setLoadingMore(true);
		fetchPage(data.filters, data.entries.length).then(
			(result) => {
				if (id !== call.current) return;
				setData((previous) => {
					if (previous === null) return result;
					if (
						buildLibraryHash(previous.filters) !==
						buildLibraryHash(result.filters)
					)
						return previous;
					const have = new Set(previous.entries.map((e) => e.id));
					return {
						...result,
						entries: [
							...previous.entries,
							...result.entries.filter((e) => !have.has(e.id)),
						],
					};
				});
				setLoadingMore(false);
			},
			(error: unknown) => {
				if (id !== call.current) return;
				setFailure(failureOf(error));
				setLoadingMore(false);
			},
		);
	}, [data, loading, loadingMore]);

	const active = filtersActive(filters) || text.trim() !== "";
	const clear = () => apply({ ...NO_FILTERS, sort: filters.sort, q: "" });
	const topics = data?.counts.topics ?? [];
	const topicTitle =
		topics.find((t) => t.slug === filters.topic)?.title ?? null;

	return (
		<div className="st-root">
			<div className="st-page st-library">
				<p className="st-back">
					<a href="#study">← Study</a>
				</p>
				<header className="st-lib-head">
					<div className="st-eyebrow">Library</div>
					<h1>Everything in your study section</h1>
					{data !== null && (
						<p className="st-muted">
							{data.all === 0
								? "Nothing written yet."
								: `${data.all} ${data.all === 1 ? "entry" : "entries"}: every page, deck, check, exercise, drill, clip and reading the study update has written.`}
						</p>
					)}
				</header>

				<div className="st-lib-controls">
					<div className="st-lib-bar">
						<label className="st-search">
							<span className="st-sr">Search the library</span>
							<input
								type="search"
								placeholder="Search the library"
								autoComplete="off"
								maxLength={SEARCH_MAX}
								value={text}
								onChange={(event) => type(event.target.value)}
							/>
						</label>
						<fieldset className="st-seg" aria-label="View">
							{(["list", "grid"] as const).map((v) => (
								<button
									key={v}
									type="button"
									aria-pressed={view === v}
									onClick={() => chooseView(v)}
								>
									{v === "list" ? "List" : "Grid"}
								</button>
							))}
						</fieldset>
					</div>
					<div className="st-lib-bar">
						<span className="st-lbl">Sort</span>
						<fieldset className="st-seg" aria-label="Sort">
							{LIBRARY_SORTS.map((sort) => (
								<button
									key={sort}
									type="button"
									aria-pressed={filters.sort === sort}
									onClick={() => apply({ sort })}
								>
									{SORT_LABEL[sort]}
								</button>
							))}
						</fieldset>
						<button
							type="button"
							className="st-chip toggle"
							aria-pressed={filters.starred}
							onClick={() => apply({ starred: !filters.starred })}
						>
							Starred only
						</button>
						<button
							type="button"
							className="st-chip toggle"
							aria-pressed={filters.fresh}
							onClick={() => apply({ fresh: !filters.fresh })}
						>
							New only
						</button>
					</div>
					<fieldset className="st-lib-chips" aria-label="Filter by kind">
						<span className="st-lbl">Kind</span>
						<button
							type="button"
							className="st-chip"
							aria-pressed={filters.kind === null}
							onClick={() => apply({ kind: null })}
						>
							All kinds
						</button>
						{ENTRY_GROUPS.map((group) => (
							<button
								key={group}
								type="button"
								className="st-chip"
								aria-pressed={filters.kind === group}
								onClick={() => apply({ kind: group })}
							>
								{GROUP_LABEL[group]}
								<span className="st-c">{data?.counts.groups[group] ?? 0}</span>
							</button>
						))}
					</fieldset>
					{topics.length > 0 && (
						<fieldset className="st-lib-chips" aria-label="Filter by topic">
							<span className="st-lbl">Topic</span>
							<button
								type="button"
								className="st-chip"
								aria-pressed={filters.topic === null}
								onClick={() => apply({ topic: null })}
							>
								All topics
							</button>
							{topics.map((topic) => (
								<button
									key={topic.slug}
									type="button"
									className="st-chip"
									aria-pressed={filters.topic === topic.slug}
									onClick={() => apply({ topic: topic.slug })}
								>
									{topic.title}
									<span className="st-c">{topic.n}</span>
								</button>
							))}
						</fieldset>
					)}
				</div>

				<div className="st-lib-status" aria-live="polite">
					{data !== null && data.all > 0 && (
						<span>
							Showing {data.entries.length} of {data.total}
							{data.total !== data.all
								? ` (${data.all} in all)`
								: data.all === 1
									? " entry"
									: " entries"}
						</span>
					)}
					{filters.since !== null && (
						<span className="st-why">since {dayText(filters.since)}</span>
					)}
					{active && (
						<button type="button" onClick={clear}>
							Clear filters
						</button>
					)}
				</div>

				{failure !== null && (
					<ErrorNote failure={failure} what="Could not load the library" />
				)}

				<div
					className={`st-lib-results${loading || loadingMore ? " busy" : ""}`}
					aria-busy={loading || loadingMore}
				>
					{data === null ? (
						failure === null && <p className="st-muted">Loading the library…</p>
					) : data.all === 0 ? (
						<div className="st-lib-empty">
							<p>
								Nothing here yet. The study update writes topic pages; they show
								up here.
							</p>
						</div>
					) : data.entries.length === 0 ? (
						<div className="st-lib-empty">
							<h3>Nothing matches</h3>
							<p>No entry {describe(filters, topicTitle)}.</p>
							<button type="button" className="st-btn" onClick={clear}>
								Clear search and filters
							</button>
						</div>
					) : (
						<Entries
							entries={data.entries}
							grouped={data.filters.sort === "newest"}
							view={view}
							today={data.today}
						/>
					)}
					{data !== null && data.entries.length < data.total && (
						<div className="st-lib-more">
							<button
								type="button"
								className="st-btn"
								disabled={loading || loadingMore}
								onClick={loadMore}
							>
								Load more
							</button>
							<span className="st-muted">
								{data.total - data.entries.length} left
							</span>
						</div>
					)}
				</div>
			</div>
		</div>
	);
}

function Entries({
	entries,
	grouped,
	view,
	today,
}: {
	entries: readonly EntryView[];
	grouped: boolean;
	view: View;
	today: string;
}) {
	const wrap = (items: readonly EntryView[]) =>
		view === "grid" ? (
			<div className="st-lib-grid">
				{items.map((entry) => (
					<EntryCard key={entry.id} entry={entry} today={today} showSummary />
				))}
			</div>
		) : (
			<ul className="st-entries">
				{items.map((entry) => (
					<EntryRow
						key={entry.id}
						entry={entry}
						today={today}
						showSummary
						showWhy
					/>
				))}
			</ul>
		);
	if (!grouped) return wrap(entries);
	return (
		<>
			{groupByDay(entries).map((group) => {
				const added = group.entries.filter(
					(e) => e.addedDay === group.day,
				).length;
				const changed = group.entries.length - added;
				const counts = [
					added > 0 ? `${added} added` : null,
					changed > 0 ? `${changed} changed` : null,
				]
					.filter(Boolean)
					.join(", ");
				return (
					<Fragment key={`${group.day}-${group.entries[0]?.id}`}>
						<h2 className="st-day-head">
							{dayHeading(group.day, today)}
							<small>{counts}</small>
						</h2>
						{wrap(group.entries)}
					</Fragment>
				);
			})}
		</>
	);
}
