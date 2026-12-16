// Entries: everything on the study section the user can open, computed at read
// time from the snapshot and the page revisions, never stored. Also the
// Library's filters and sorts, and the home's parts. See
// docs/designs/study-home.md, sections 1 to 3, 6 and 6.1.
import { attemptKey, playlistState } from "@exporter/blocks";
import { asc, inArray } from "drizzle-orm";
import { dayOf, daysBetween } from "./day.ts";
import type { Db } from "./db.ts";
import type { InterviewRow } from "./demand.ts";
import {
	type Chip,
	chipFor,
	inDays,
	interviewText,
	ROUND_LABEL,
	shortDay,
} from "./evidence.ts";
import { isNew } from "./fsrs.ts";
import {
	type Block,
	blocksEachShaped,
	orderedBlocks,
	sameJson,
} from "./page-document.ts";
import { scoreTopics, type TopicScore } from "./score.ts";
import {
	clipMinutes,
	drillDue,
	drillMinutes,
	dueCards,
	MINUTES,
	MOCK_MINUTES,
	playlistMinutes,
	readingMinutes,
	sessionInterview,
	topicOf,
} from "./session.ts";
import { evidenceOf, type Snapshot, type SnapshotTopic } from "./snapshot.ts";
import { studyPageRevisions } from "./tables.ts";
import { isClosed, type TrackedSubmission } from "./tracker.ts";

// The lists below repeat packages/contract/src/study.ts (this package does
// not depend on the contract, as tables.ts repeats its own lists).
export const ENTRY_GROUPS = [
	"topic",
	"cards",
	"check",
	"exercise",
	"drill",
	"diagram",
	"video",
	"reading",
	"prep",
] as const;
export type EntryGroup = (typeof ENTRY_GROUPS)[number];
export type EntryKind =
	| "topic"
	| "cards"
	| "check"
	| "exercise"
	| "drill"
	| "diagram"
	| "clip"
	| "playlist"
	| "reading"
	| "warroom"
	| "sheet";
export type EntryState = "new" | "notTried" | "inProgress" | "due" | "done";
export type LibrarySort = "newest" | "hot" | "due" | "shortest";
export type EntryStart =
	| { to: "topic"; topic: string }
	| { to: "block"; topic: string; block: string }
	| { to: "drill"; topic: string; block: string }
	| { to: "company"; companyId: number }
	| { to: "sheet"; submissionId: number };

/** An entry with `Date` timestamps; the router turns them into ISO strings. */
export type Entry = {
	/** `<topic>`, `<topic>/<blockKey>`, `company/<id>` or `sheet/<submissionId>`. */
	id: string;
	kind: EntryKind;
	group: EntryGroup;
	subtype: string | null;
	count: number | null;
	title: string;
	summary: string | null;
	topic: { slug: string; title: string } | null;
	why: Chip | null;
	addedAt: Date;
	changedAt: Date;
	/** The local day of `changedAt`, and of `addedAt`. */
	day: string;
	addedDay: string;
	minutes: number;
	state: EntryState;
	due: number | null;
	progress: string | null;
	score: number;
	starred: boolean;
	/** When it was starred, for the home's newest-first order; the router strips it. */
	starredAt: Date | null;
	/** Switched off on this server: an sql exercise while SQL exercises are off. */
	off: boolean;
	start: EntryStart;
};

/** What this server can check (the router's `available`). */
export type Available = { sql: boolean };

/** The kind labels the Library's search reads (the mock's, `mocks.js`). */
const KIND_LABEL: Record<EntryKind, string> = {
	topic: "Topic page",
	cards: "Card deck",
	check: "Check",
	exercise: "Exercise",
	drill: "Incident drill",
	diagram: "Diagram",
	clip: "Video clip",
	playlist: "Playlist",
	reading: "Reading",
	warroom: "War room",
	sheet: "Night-before sheet",
};

/** Hands-on check kinds (session.ts's HANDS_ON_KINDS) make an exercise entry. */
const EXERCISE_KINDS = ["sql", "manifest", "shell"];
const SUMMARY_CHARS = 240;
/** A night-before sheet takes about this long to read (proposed, design 1.2). */
const SHEET_MINUTES = 4;
const DAY_MS = 86_400_000;
/** A diagram takes about this long to read (proposed, design 1.2). */
const DIAGRAM_MINUTES = 2;

// ---------------------------------------------------------------- dates

export type Dates = { addedAt: Date; changedAt: Date };
export type PageDates = { page: Dates; blocks: Map<string, Dates> };
/** The dates of each page by page ID: at most one entry per page. */
export type DatesCache = Map<number, { version: number; dates: PageDates }>;

/**
 * When each block of each page was added and last changed, from the page's
 * revisions (design section 2). A key not in the previous revision is added;
 * a key whose block is not `sameJson` to the previous one is changed; an
 * untouched key keeps both dates. Revisions are loaded, in one query, only
 * for the pages whose cached version differs from the current one.
 */
export async function blockDates(
	db: Db,
	pages: { id: number; version: number }[],
	cache: DatesCache,
): Promise<Map<number, PageDates>> {
	const live = new Set(pages.map((p) => p.id));
	for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
	const stale = pages.filter((p) => cache.get(p.id)?.version !== p.version);
	if (stale.length > 0) {
		const revisions = await db
			.select({
				pageId: studyPageRevisions.pageId,
				version: studyPageRevisions.version,
				document: studyPageRevisions.document,
				writtenAt: studyPageRevisions.writtenAt,
			})
			.from(studyPageRevisions)
			.where(
				inArray(
					studyPageRevisions.pageId,
					stale.map((p) => p.id),
				),
			)
			.orderBy(asc(studyPageRevisions.pageId), asc(studyPageRevisions.version));
		for (const page of stale) {
			const own = revisions.filter((r) => r.pageId === page.id);
			const first = own[0];
			const last = own[own.length - 1];
			if (!first || !last) continue;
			let before = new Map<string, { block: Block; dates: Dates }>();
			for (const revision of own) {
				const at = revision.writtenAt;
				const after = new Map<string, { block: Block; dates: Dates }>();
				for (const [key, block] of blocksEachShaped(revision.document)) {
					const was = before.get(key);
					after.set(key, {
						block,
						dates: !was
							? { addedAt: at, changedAt: at }
							: sameJson(was.block, block)
								? was.dates
								: { addedAt: was.dates.addedAt, changedAt: at },
					});
				}
				before = after;
			}
			cache.set(page.id, {
				version: page.version,
				dates: {
					page: { addedAt: first.writtenAt, changedAt: last.writtenAt },
					blocks: new Map([...before].map(([key, v]) => [key, v.dates])),
				},
			});
		}
	}
	return new Map(
		pages.flatMap((p) => {
			const cached = cache.get(p.id);
			return cached ? [[p.id, cached.dates] as const] : [];
		}),
	);
}

// -------------------------------------------------------------- entries

/** One line of text: whitespace collapsed, cut at 240 characters with an ellipsis. */
function line(text: string): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > SUMMARY_CHARS
		? `${flat.slice(0, SUMMARY_CHARS - 1)}…`
		: flat;
}

const minutesOf = (m: number) => Math.max(1, Math.round(m));

/**
 * Whether a piece's Start leads to something to do: a diagram records
 * nothing, and a deck with no live cards has nothing to review. Such pieces
 * stay entries (the Library, New) but are never recommended and do not keep
 * a topic page from done.
 */
const hasWork = (e: Pick<Entry, "kind" | "count" | "off">) =>
	e.kind !== "diagram" && !(e.kind === "cards" && e.count === 0) && !e.off;

type Piece = Pick<
	Entry,
	| "kind"
	| "group"
	| "subtype"
	| "count"
	| "title"
	| "summary"
	| "minutes"
	| "due"
	| "progress"
> & { state: Exclude<EntryState, "new">; why: Chip | null };

/** What a block's own data says of it; null for Summary and Sources. */
function pieceOf(
	snapshot: Snapshot,
	topic: SnapshotTopic,
	key: string,
	block: Block,
	dueIds: ReadonlySet<number>,
	evidence: ReturnType<typeof evidenceOf>,
): Piece | null {
	const none = { subtype: null, count: null, due: null, progress: null };
	const result = topic.latest.get(key);
	switch (block.type) {
		case "Deck": {
			const live = block.props.cards.flatMap((id) => {
				const card = topic.cards.find((c) => c.id === id);
				return card ? [card] : [];
			});
			const due = live.filter((c) => dueIds.has(c.id)).length;
			const fresh = live.filter(isNew).length;
			return {
				...none,
				kind: "cards",
				group: "cards",
				count: live.length,
				title:
					block.props.title ??
					`${live.length} ${live.length === 1 ? "card" : "cards"} on ${topic.row.title}`,
				summary: live[0] ? line(live[0].front) : null,
				minutes: minutesOf(live.length * MINUTES.card),
				due: due > 0 ? due : null,
				state:
					due > 0
						? "due"
						: fresh === live.length
							? "notTried"
							: fresh > 0
								? "inProgress"
								: "done",
				why: chipFor(block.props.why, evidence),
			};
		}
		case "Check": {
			const kind = block.props.kind;
			const exercise = EXERCISE_KINDS.includes(kind);
			return {
				...none,
				kind: exercise ? "exercise" : "check",
				group: exercise ? "exercise" : "check",
				subtype: kind,
				title: line(block.props.prompt),
				summary: line(block.props.explain),
				minutes: minutesOf(MINUTES[kind]),
				state: !result
					? "notTried"
					: result.correct === true
						? "done"
						: result.correct === false
							? "inProgress"
							: "notTried",
				why: chipFor(block.props.why, evidence),
			};
		}
		case "Drill": {
			const last = result?.score ? { ...result.score, at: result.at } : null;
			const again = drillDue(last, snapshot.now);
			return {
				...none,
				kind: "drill",
				group: "drill",
				title: block.props.title,
				summary: line(block.props.alert.summary),
				minutes: minutesOf(drillMinutes(block.props)),
				state: !last
					? "notTried"
					: again
						? "due"
						: last.score < last.max
							? "inProgress"
							: "done",
				why: chipFor(block.props.why, evidence),
			};
		}
		case "Diagram": {
			const p = block.props;
			return {
				...none,
				kind: "diagram",
				group: "diagram",
				title: p.title,
				summary: line(p.steps?.[0] ?? p.nodes.map((n) => n.label).join(" → ")),
				minutes: DIAGRAM_MINUTES,
				state: "notTried",
				why: chipFor(p.why, evidence),
			};
		}
		case "Clip":
			return {
				...none,
				kind: "clip",
				group: "video",
				title: block.props.title,
				summary: line(block.props.takeaway),
				minutes: minutesOf(clipMinutes(block.props)),
				state: result?.watched ? "done" : "notTried",
				why: chipFor(block.props.why, evidence),
			};
		case "Playlist": {
			const p = block.props;
			const parts =
				p.mode === "stops"
					? [{ mode: "stops" as const }]
					: p.items.map((i) => ({ mode: p.mode, item: i.key }));
			const total = p.mode === "stops" ? p.stops.length : p.items.length;
			const done = playlistState(p, (item) =>
				topic.latest.get(attemptKey(key, item)),
			);
			const first = p.mode === "stops" ? p.clip : p.items[0]?.clip;
			return {
				...none,
				kind: "playlist",
				group: "video",
				subtype: p.mode,
				count: p.mode === "stops" ? 1 : p.items.length,
				title: p.title,
				summary: first ? line(first.takeaway) : null,
				minutes: minutesOf(
					parts.reduce((sum, part) => sum + playlistMinutes(p, part), 0),
				),
				progress:
					done.done.length > 0 ? `${done.done.length} of ${total}` : null,
				state:
					done.current === null
						? "done"
						: done.done.length > 0
							? "inProgress"
							: "notTried",
				why: chipFor(p.why, evidence),
			};
		}
		case "Reading": {
			const p = block.props;
			const answered = p.checks.filter((c) =>
				topic.latest.has(attemptKey(key, c.key)),
			).length;
			return {
				...none,
				kind: "reading",
				group: "reading",
				title: p.title,
				summary: line(p.note ?? p.passage),
				minutes: minutesOf(readingMinutes(p)),
				state:
					answered === 0
						? "notTried"
						: answered === p.checks.length
							? "done"
							: "inProgress",
				why: chipFor(p.why, evidence),
			};
		}
		default:
			return null;
	}
}

/**
 * Every entry of the snapshot (design section 1): each topic page and its
 * pieces, then war rooms, then night-before sheets. A page that fails
 * `checkPage` gives its topic entry and no pieces. A block with no dates
 * falls back to its page's. Days are in the snapshot's zone. The same
 * snapshot and clock give the same entries; a duplicate ID is dropped. An
 * sql exercise is `off` when `available.sql` is false.
 */
export function buildEntries(
	snapshot: Snapshot,
	dates: ReadonlyMap<number, PageDates>,
	stars: ReadonlyMap<string, Date>,
	available: Available = { sql: true },
): Entry[] {
	const zone = snapshot.timeZone;
	const scores = new Map(scoreTopics(snapshot).map((s) => [s.slug, s.score]));
	const due = new Set(dueCards(snapshot).map((c) => c.id));
	const entries = new Map<string, Entry>();
	const off = (e: Pick<Entry, "kind" | "subtype">) =>
		e.kind === "exercise" && e.subtype === "sql" && !available.sql;
	const add = (
		entry: Omit<Entry, "day" | "addedDay" | "starred" | "starredAt" | "off"> & {
			state: EntryState;
		},
	) => {
		if (entries.has(entry.id)) return;
		entries.set(entry.id, {
			...entry,
			day: dayOf(entry.changedAt, zone),
			addedDay: dayOf(entry.addedAt, zone),
			starred: stars.has(entry.id),
			starredAt: stars.get(entry.id) ?? null,
			off: off(entry),
		});
	};

	for (const topic of snapshot.topics) {
		if (!topic.page) continue;
		const slug = topic.row.slug;
		const ref = { slug, title: topic.row.title };
		const score = scores.get(slug) ?? 0;
		const pageDates = dates.get(topic.page.id);
		const own: Dates = pageDates?.page ?? {
			addedAt: topic.row.createdAt,
			changedAt: topic.row.updatedAt,
		};
		const evidence = evidenceOf(snapshot, topic);
		const pieces: (Piece & {
			id: string;
			off: boolean;
			dates: Dates;
			start: EntryStart;
		})[] = [];
		for (const [key, block] of orderedBlocks(topic.page.document)) {
			const piece = pieceOf(snapshot, topic, key, block, due, evidence);
			if (!piece) continue;
			pieces.push({
				...piece,
				id: `${slug}/${key}`,
				off: off(piece),
				dates: pageDates?.blocks.get(key) ?? own,
				start:
					piece.kind === "drill"
						? { to: "drill", topic: slug, block: key }
						: { to: "block", topic: slug, block: key },
			});
		}
		const counted = pieces.filter(hasWork);
		const tried = counted.filter((p) => p.state !== "notTried").length;
		const dueCount = pieces.reduce((sum, p) => sum + (p.due ?? 0), 0);
		add({
			id: slug,
			kind: "topic",
			group: "topic",
			subtype: null,
			count: null,
			title: topic.row.title,
			summary: firstSummaryLine(topic),
			topic: ref,
			why: pieces[0]?.why ?? null,
			...own,
			minutes: minutesOf(pieces.reduce((sum, p) => sum + p.minutes, 0)),
			state:
				dueCount > 0
					? "due"
					: counted.length > 0 && counted.every((p) => p.state === "done")
						? "done"
						: tried > 0
							? "inProgress"
							: "notTried",
			due: dueCount > 0 ? dueCount : null,
			progress:
				tried > 0
					? `${tried} of ${counted.length} ${counted.length === 1 ? "piece" : "pieces"}`
					: null,
			score,
			start: { to: "topic", topic: slug },
		});
		for (const { id, dates: d, start, off: _, ...piece } of pieces)
			add({ id, ...piece, topic: ref, ...d, score, start });
	}

	addPrep(snapshot, scores, add);

	// `new`: not tried, on the latest update day.
	const all = [...entries.values()];
	const latest = latestDay(all);
	return all.map((e) =>
		e.state === "notTried" && e.day === latest ? { ...e, state: "new" } : e,
	);
}

function firstSummaryLine(topic: SnapshotTopic): string | null {
	if (!topic.page) return null;
	for (const [, block] of orderedBlocks(topic.page.document))
		if (block.type === "Summary") {
			const first = block.props.lines[0];
			return first ? line(first) : null;
		}
	return null;
}

/** War rooms (a company's open applications) and night-before sheets. */
function addPrep(
	snapshot: Snapshot,
	scores: ReadonlyMap<string, number>,
	add: (
		entry: Omit<Entry, "day" | "addedDay" | "starred" | "starredAt" | "off"> & {
			state: EntryState;
		},
	) => void,
) {
	const open = [...snapshot.submissions.values()]
		.filter((s) => !isClosed(s.stage))
		.sort((a, b) => a.id - b.id);
	/** The topic of these applications with the highest score, and that score. */
	const best = (ids: ReadonlySet<number>) => {
		let pick: { slug: string; title: string; score: number } | null = null;
		for (const t of snapshot.topics) {
			if (!topicOf(snapshot, t, ids)) continue;
			const score = scores.get(t.row.slug) ?? 0;
			if (
				!pick ||
				score > pick.score ||
				(score === pick.score && t.row.slug < pick.slug)
			)
				pick = { slug: t.row.slug, title: t.row.title, score };
		}
		return pick;
	};
	/** The earliest and newest of these rows' dates (never empty: an application always has one). */
	const span = (times: Date[]): Dates => {
		const ms = times.map((t) => t.getTime());
		return {
			addedAt: new Date(Math.min(...ms)),
			changedAt: new Date(Math.max(...ms)),
		};
	};

	const companies = new Map<number, TrackedSubmission[]>();
	for (const s of open)
		if (s.companyId !== null)
			companies.set(s.companyId, [...(companies.get(s.companyId) ?? []), s]);
	for (const [companyId, apps] of [...companies].sort((a, b) => a[0] - b[0])) {
		const ids = new Set(apps.map((a) => a.id));
		const interviews = snapshot.interviews.filter((i) =>
			ids.has(i.submissionId),
		);
		const debriefs = snapshot.debriefs.filter((d) => ids.has(d.submissionId));
		const topic = best(ids);
		const name = (apps[0] as TrackedSubmission).companyName;
		const near = nextInterview(snapshot, interviews);
		add({
			id: `company/${companyId}`,
			kind: "warroom",
			group: "prep",
			subtype: null,
			count: null,
			title: `${name} war room`,
			summary: line(
				`${apps.length} open application${apps.length === 1 ? "" : "s"}: ${apps
					.map((a) => a.title)
					.join(", ")}`,
			),
			topic: topic && { slug: topic.slug, title: topic.title },
			why: near
				? {
						kind: "interview",
						text: interviewText(
							snapshot.submissions.get(near.submissionId) as TrackedSubmission,
							near,
							snapshot.now,
							snapshot.timeZone,
						),
					}
				: null,
			...span([
				...apps.flatMap((a) => [a.createdAt, ...a.enteredAt]),
				...interviews.flatMap((i) => [i.createdAt, i.updatedAt]),
				...debriefs.map((d) => d.createdAt),
				...snapshot.topics.flatMap((t) =>
					t.row.demand.some((d) => ids.has(d.submissionId))
						? [t.row.demandSetAt ?? t.row.createdAt]
						: [],
				),
			]),
			minutes: MOCK_MINUTES,
			state: debriefs.length > 0 ? "inProgress" : "notTried",
			due: null,
			progress: null,
			score: topic?.score ?? 0,
			start: { to: "company", companyId },
		});
	}

	for (const s of open) {
		const interview = nextInterview(
			snapshot,
			snapshot.interviews.filter((i) => i.submissionId === s.id),
		);
		// A sheet is for the night before: it lives until a day after the round.
		if (!interview || interview.at.getTime() < snapshot.now.getTime() - DAY_MS)
			continue;
		const topic = best(new Set([s.id]));
		const label = interview.kind ? ROUND_LABEL[interview.kind] : "";
		const round = label ? `${label} round` : "round";
		add({
			id: `sheet/${s.id}`,
			kind: "sheet",
			group: "prep",
			subtype: null,
			count: null,
			title: `${s.companyName}: the night before`,
			summary: line(
				`${round.charAt(0).toUpperCase()}${round.slice(1)} on ${shortDay(
					dayOf(interview.at, snapshot.timeZone),
				)}${interview.covers ? `: ${interview.covers}` : ""}`,
			),
			topic: topic && { slug: topic.slug, title: topic.title },
			why: {
				kind: "interview",
				text: interviewText(s, interview, snapshot.now, snapshot.timeZone),
			},
			addedAt: interview.createdAt,
			changedAt: interview.updatedAt,
			minutes: SHEET_MINUTES,
			state: "notTried",
			due: null,
			progress: null,
			score: topic?.score ?? 0,
			start: { to: "sheet", submissionId: s.id },
		});
	}
}

/** The soonest interview not yet past, else the latest; null with none. */
function nextInterview(
	snapshot: Snapshot,
	interviews: readonly InterviewRow[],
): InterviewRow | null {
	const rounds = [...interviews].sort(
		(a, b) => a.at.getTime() - b.at.getTime(),
	);
	return (
		rounds.find((i) => i.at.getTime() >= snapshot.now.getTime()) ??
		rounds[rounds.length - 1] ??
		null
	);
}

/**
 * The latest update day: the newest `day` of a topic page or a piece; null
 * with none. War rooms and sheets are not written by the update run, so an
 * interview edited today does not move it.
 */
function latestDay(entries: readonly Entry[]): string | null {
	let latest: string | null = null;
	for (const e of entries)
		if (e.group !== "prep" && (!latest || e.day > latest)) latest = e.day;
	return latest;
}

// -------------------------------------------------------------- library

/** Due first, then in progress, new, not tried, done (design section 3). */
const STATE_ORDER: Record<EntryState, number> = {
	due: 0,
	inProgress: 1,
	new: 2,
	notTried: 3,
	done: 4,
};

const byId = (a: Entry, b: Entry) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const SORTS: Record<LibrarySort, (a: Entry, b: Entry) => number> = {
	newest: (a, b) => b.changedAt.getTime() - a.changedAt.getTime(),
	hot: (a, b) =>
		b.score - a.score ||
		STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
		a.minutes - b.minutes,
	due: (a, b) =>
		STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
		(b.due ?? 0) - (a.due ?? 0) ||
		b.score - a.score,
	shortest: (a, b) => a.minutes - b.minutes || b.score - a.score,
};

export type LibraryQuery = {
	/** A group. */
	kind?: EntryGroup;
	/** A topic slug. */
	topic?: string;
	starred?: "yes" | "no";
	new?: "yes" | "no";
	/** Entries whose `day` is on or after this local day. */
	since?: string;
	/** Case-insensitive, in the title, summary, topic title and kind. */
	q?: string;
	sort: LibrarySort;
	limit: number;
	offset: number;
};

export type Library = {
	entries: Entry[];
	total: number;
	all: number;
	/** Counts of the unfiltered set, so the filter chips stay fixed. */
	counts: {
		groups: Record<EntryGroup, number>;
		topics: { slug: string; title: string; n: number }[];
	};
	latestDay: string | null;
	latestCounts: { added: number; changed: number };
};

/** The newest day's counts: entries added that day, and those only changed. */
function updateCounts(entries: readonly Entry[], day: string | null) {
	const onDay = entries.filter((e) => day !== null && e.day === day);
	const added = onDay.filter((e) => e.addedDay === day).length;
	return { added, changed: onDay.length - added };
}

/** Filters, sorts (ties by id) and pages the entries; counts cover the unfiltered set. */
export function library(
	entries: readonly Entry[],
	query: LibraryQuery,
): Library {
	const needle = query.q?.toLowerCase();
	const matches = (e: Entry) =>
		(!query.kind || e.group === query.kind) &&
		(!query.topic || e.topic?.slug === query.topic) &&
		(!query.starred || e.starred === (query.starred === "yes")) &&
		(!query.new || (e.state === "new") === (query.new === "yes")) &&
		(!query.since || e.day >= query.since) &&
		(!needle ||
			[
				e.title,
				e.summary ?? "",
				e.topic?.title ?? "",
				KIND_LABEL[e.kind],
				e.subtype ?? "",
			].some((text) => text.toLowerCase().includes(needle)));
	const sorted = entries
		.filter(matches)
		.sort((a, b) => SORTS[query.sort](a, b) || byId(a, b));
	const groups = Object.fromEntries(ENTRY_GROUPS.map((g) => [g, 0])) as Record<
		EntryGroup,
		number
	>;
	const topics = new Map<string, { slug: string; title: string; n: number }>();
	for (const e of entries) {
		groups[e.group]++;
		if (e.topic) {
			const t = topics.get(e.topic.slug) ?? { ...e.topic, n: 0 };
			t.n++;
			topics.set(e.topic.slug, t);
		}
	}
	const day = latestDay(entries);
	return {
		entries: sorted.slice(query.offset, query.offset + query.limit),
		total: sorted.length,
		all: entries.length,
		counts: {
			groups,
			topics: [...topics.values()].sort(
				(a, b) => b.n - a.n || a.slug.localeCompare(b.slug),
			),
		},
		latestDay: day,
		latestCounts: updateCounts(entries, day),
	};
}

// ----------------------------------------------------------------- home

export type Highlight = { entry: Entry; reasons: string[] };
export type HotEntry = {
	entry: Entry;
	demand: number;
	inPlay: number;
	activeCount: number;
	mastery: number | null;
	gap: number;
	urgency: number;
	score: number;
};
export type HomeParts = {
	highlight: Highlight | null;
	upNext: Entry[];
	new: {
		day: string | null;
		added: number;
		changed: number;
		entries: Entry[];
	};
	hot: HotEntry[];
	starred: Entry[];
	byKind: {
		group: EntryGroup;
		total: number;
		new: number;
		due: number;
		done: number;
	}[];
};

export const UP_NEXT_MAX = 8;
/** Up next shows at most this many entries of one topic before the others. */
export const UP_NEXT_PER_TOPIC = 2;
export const NEW_MAX = 8;
export const HOT_MAX = 5;

const untried = (e: Entry) => e.state === "new" || e.state === "notTried";

function reasonsFor(
	snapshot: Snapshot,
	entry: Entry,
	score: TopicScore | undefined,
): string[] {
	const reasons: string[] = [];
	if (entry.topic && score && score.inPlay > 0)
		reasons.push(
			`${entry.topic.title} is asked for by ${score.inPlay} of your ${snapshot.activeCount} application${snapshot.activeCount === 1 ? "" : "s"}`,
		);
	if (untried(entry))
		reasons.push(
			entry.kind === "drill"
				? "You have not run this drill"
				: entry.group === "exercise"
					? "You have not tried this exercise"
					: "You have not tried this yet",
		);
	else if (entry.state === "inProgress") reasons.push("You left it half done");
	else if (entry.state === "due" && entry.due)
		reasons.push(
			entry.due === 1 ? "1 card is due" : `${entry.due} cards are due`,
		);
	const near = sessionInterview(snapshot);
	const slug = entry.topic?.slug;
	const topic = snapshot.topics.find((t) => t.row.slug === slug);
	if (near && topic && topicOf(snapshot, topic, new Set([near.submissionId])))
		reasons.push(
			`The ${near.submission.companyName} interview is ${inDays(
				daysBetween(snapshot.now, near.at, snapshot.timeZone),
			)}`,
		);
	return reasons;
}

/** The home's parts (design 6.1), from the snapshot and the entries. */
export function homeParts(
	snapshot: Snapshot,
	entries: readonly Entry[],
): HomeParts {
	const scores = new Map(scoreTopics(snapshot).map((s) => [s.slug, s]));
	const day = latestDay(entries);
	// Only what Start leads to something to do is recommended: a topic page
	// counts when one of its pieces does.
	const busy = new Set(
		entries.flatMap((e) =>
			e.kind !== "topic" && e.group !== "prep" && e.topic && hasWork(e)
				? [e.topic.slug]
				: [],
		),
	);
	const doable = (e: Entry) =>
		e.kind === "topic" ? busy.has(e.topic?.slug ?? "") : hasWork(e);

	// Highlight: not done, no topic pages, no prep; near an interview, its
	// topics' drills and exercises first when any is not done.
	const candidates = entries.filter(
		(e) =>
			e.state !== "done" &&
			e.kind !== "topic" &&
			e.group !== "prep" &&
			doable(e),
	);
	const near = sessionInterview(snapshot);
	const nearTopics = new Set(
		near
			? snapshot.topics
					.filter((t) => topicOf(snapshot, t, new Set([near.submissionId])))
					.map((t) => t.row.slug)
			: [],
	);
	const preferred = candidates.filter(
		(e) =>
			(e.kind === "drill" || e.group === "exercise") &&
			e.topic !== null &&
			nearTopics.has(e.topic.slug),
	);
	const pick = [...(preferred.length > 0 ? preferred : candidates)].sort(
		(a, b) =>
			b.score - a.score ||
			Number(!untried(a)) - Number(!untried(b)) ||
			byId(a, b),
	)[0];

	const next = (e: Entry) =>
		e.state === "inProgress" ? 0 : e.state === "due" ? 1 : untried(e) ? 2 : 3;
	// In each group, at most UP_NEXT_PER_TOPIC per topic first, so one
	// topic's pieces do not fill the carousel; its others follow at the end
	// of the group.
	const ranked = entries
		.filter((e) => e.group !== "prep" && next(e) < 3 && doable(e))
		.sort((a, b) => next(a) - next(b) || b.score - a.score || byId(a, b));
	const upNext = [0, 1, 2]
		.flatMap((group) => {
			const taken = new Map<string, number>();
			const first: Entry[] = [];
			const later: Entry[] = [];
			for (const e of ranked.filter((x) => next(x) === group)) {
				const topic = e.topic?.slug ?? e.id;
				const n = taken.get(topic) ?? 0;
				taken.set(topic, n + 1);
				(n < UP_NEXT_PER_TOPIC ? first : later).push(e);
			}
			return [...first, ...later];
		})
		.slice(0, UP_NEXT_MAX);

	const fresh = entries
		.filter((e) => day !== null && e.day === day)
		.sort((a, b) => SORTS.newest(a, b) || byId(a, b));

	// Hot: one entry per topic, the first in the hot order.
	const seen = new Set<string>();
	const hot: HotEntry[] = [];
	for (const e of entries
		.filter((e) => e.state !== "done" && e.topic !== null && doable(e))
		.sort((a, b) => SORTS.hot(a, b) || byId(a, b))) {
		const score = scores.get((e.topic as { slug: string }).slug);
		if (!score || seen.has(score.slug)) continue;
		seen.add(score.slug);
		hot.push({
			entry: e,
			demand: score.demand,
			inPlay: score.inPlay,
			activeCount: snapshot.activeCount,
			mastery: score.mastery,
			gap: score.gap,
			urgency: score.urgency,
			score: score.score,
		});
		if (hot.length === HOT_MAX) break;
	}

	return {
		highlight: pick
			? {
					entry: pick,
					reasons: reasonsFor(
						snapshot,
						pick,
						scores.get(pick.topic?.slug ?? ""),
					),
				}
			: null,
		upNext,
		new: {
			day,
			...updateCounts(entries, day),
			entries: fresh.slice(0, NEW_MAX),
		},
		hot,
		starred: entries
			.filter((e) => e.starred)
			.sort(
				(a, b) =>
					(b.starredAt?.getTime() ?? 0) - (a.starredAt?.getTime() ?? 0) ||
					byId(a, b),
			),
		byKind: ENTRY_GROUPS.map((group) => {
			const own = entries.filter((e) => e.group === group);
			return {
				group,
				total: own.length,
				new: own.filter((e) => e.state === "new").length,
				due: own.filter((e) => e.state === "due").length,
				done: own.filter((e) => e.state === "done").length,
			};
		}),
	};
}
