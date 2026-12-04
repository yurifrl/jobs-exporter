// `nextSession(minutes, snapshot)`: the items of a study session, the same
// for the same snapshot and clock, never stored. Due cards first (at most 60%
// of the time when topic material would fill the rest), then each topic's new
// cards, a drill, a clip and checks, the interview's weakest topic first. See
// "nextSession(minutes, snapshot): deterministic" in docs/designs/study-st2.md
// and "4. Session and mastery" in docs/designs/study-st4.md.
import {
	attemptKey,
	type CheckProps,
	type ClipProps,
	type DrillProps,
	longestRun,
	type PlaylistClip,
	type PlaylistProps,
	playlistState,
	type ReadingProps,
	type SeriesDataset,
	STOPS_CLIP,
} from "@exporter/blocks";
import { dayBounds } from "./day.ts";
import type { InterviewRow } from "./demand.ts";
import { type Chip, chipFor, interviewText } from "./evidence.ts";
import { type ClipVideo, clipVideo } from "./fosdem.ts";
import { isNew, nextDue, type RatingName } from "./fsrs.ts";
import { orderedBlocks } from "./page-document.ts";
import type { CardRow } from "./pages.ts";
import { nearestInterview, scoreTopics, URGENCY_DAYS } from "./score.ts";
import {
	datasetOf,
	type ExerciseDataset,
	evidenceOf,
	exerciseDataset,
	type Snapshot,
	type SnapshotTopic,
} from "./snapshot.ts";
import type { SourceRow } from "./sources.ts";
import { isClosed, type TrackedSubmission } from "./tracker.ts";

/** Minutes each item is planned to take. */
export const MINUTES = {
	card: 0.5,
	choice: 1,
	numeric: 1.5,
	order: 1.5,
	sql: 4,
	manifest: 4,
	shell: 3,
} as const;
/** The check kinds done by hand (L41): they share one place per 12 minutes. */
export const HANDS_ON_KINDS = ["sql", "manifest", "shell"] as const;
/**
 * The engine-backed kinds this server can check: with no SQL engine
 * (`SQL_EXERCISES=off`) a session offers no `sql` check. The caller passes
 * it in, as it passes the engines.
 */
export type Available = { sql: boolean };

/** Minutes of session per hands-on check. */
export const HANDS_ON_EVERY_MINUTES = 12;
/** Due cards take at most this share of a session whose rest topic material would fill. */
export const DUE_SHARE = 0.6;
/** New cards: at most per session and per day. */
export const NEW_PER_SESSION = 5;
export const NEW_PER_DAY = 10;
/** A check answered right this recently is left out. */
export const RIGHT_RECENTLY_DAYS = 7;
/** At most one drill per session, and none below this many minutes. */
export const DRILL_MIN_MINUTES = 12;
/** A drill finished below full marks comes back after this many days. */
export const DRILL_RETRY_DAYS = 2;
/** A drill finished at full marks comes back after this many days. */
export const DRILL_REFRESH_DAYS = 30;
/** At most one reading per session, and none below this many minutes. */
export const READING_MIN_MINUTES = 12;
/** Characters of a passage read in a minute (about 200 words). */
export const READING_CHARS_PER_MINUTE = 1000;

const DAY_MS = 86_400_000;

export const clipMinutes = (props: { start: number; end: number }) =>
	(props.end - props.start) / 60 + 0.5;
const checksMinutes = (checks: readonly { kind: keyof typeof MINUTES }[]) =>
	checks.reduce((sum, c) => sum + MINUTES[c.kind], 0);
/** A playlist part: its clip, plus its checks (stops, per-clip) or a tick (plain). */
export function playlistMinutes(
	props: PlaylistProps,
	part: PlaylistPart,
): number {
	if (props.mode === "stops")
		return (
			(props.clip.end - props.clip.start) / 60 + checksMinutes(props.stops)
		);
	const key = "item" in part ? part.item : null;
	if (props.mode === "per-clip") {
		const item = props.items.find((i) => i.key === key);
		return item
			? (item.clip.end - item.clip.start) / 60 + checksMinutes(item.checks)
			: 0;
	}
	const item = props.items.find((i) => i.key === key);
	return item ? clipMinutes(item.clip) : 0;
}
/** The passage at about 200 words a minute (at least one), plus its checks. */
export const readingMinutes = (props: ReadingProps) =>
	Math.max(1, props.passage.length / READING_CHARS_PER_MINUTE) +
	checksMinutes(props.checks);

/** The part of a playlist a session offers: the whole stops clip, or one item. */
export type PlaylistPart =
	| { mode: "stops" }
	| { mode: "per-clip" | "plain"; item: string };
/** 1 + 1.5 per decision on its longest run: three decisions take 5.5. */
export const drillMinutes = (props: DrillProps) => 1 + 1.5 * longestRun(props);

export type SessionCard = CardRow & { topic: string };

export type SessionItem =
	| {
			kind: "card";
			card: SessionCard;
			why: Chip[];
			/** The due date each grade would give, from `f.repeat(card, now)`. */
			next: Record<RatingName, Date>;
	  }
	| {
			kind: "check";
			topic: string;
			pageVersion: number;
			block: string;
			props: CheckProps;
			source: SourceRow | null;
			why: Chip[];
			lastCorrect: boolean | null;
			/** A `sql` or `shell` check's dataset. */
			dataset?: ExerciseDataset;
	  }
	| {
			kind: "clip";
			topic: string;
			pageVersion: number;
			block: string;
			props: ClipProps;
			/** Null when its source is not a FOSDEM talk page. */
			video: ClipVideo | null;
			source: SourceRow | null;
			why: Chip[];
	  }
	| {
			kind: "playlist";
			topic: string;
			pageVersion: number;
			block: string;
			props: PlaylistProps;
			part: PlaylistPart;
			/** The part's clip video, by `attemptKey` (`<block>#clip` for stops, `<block>#<item>`). */
			videos: Record<string, ClipVideo | null>;
			/** The sources the part's clip and checks cite. */
			sources: SourceRow[];
			why: Chip[];
			/** Stop keys (stops) or item keys (per-clip, plain) already done. */
			done: string[];
	  }
	| {
			kind: "reading";
			topic: string;
			pageVersion: number;
			block: string;
			props: ReadingProps;
			source: SourceRow | null;
			why: Chip[];
			/** Check keys already answered. */
			done: string[];
	  }
	| {
			kind: "drill";
			topic: string;
			pageVersion: number;
			block: string;
			props: DrillProps;
			dataset: SeriesDataset;
			/** The drill's live cards. */
			cards: SessionCard[];
			source: SourceRow | null;
			why: Chip[];
			/** Yuri's latest run; null before the first. */
			last: { score: number; max: number; at: Date } | null;
	  };

export type SessionInterview = InterviewRow & { submission: TrackedSubmission };

export type Session = {
	minutes: number;
	plannedMinutes: number;
	/** Due cards left for another session. */
	moreDue: number;
	interview: SessionInterview | null;
	/** The topics in the session, with their mastery at the start. */
	topics: { slug: string; title: string; mastery: number | null }[];
	items: SessionItem[];
};

export function itemMinutes(item: SessionItem): number {
	if (item.kind === "card") return MINUTES.card;
	if (item.kind === "clip") return clipMinutes(item.props);
	if (item.kind === "drill") return drillMinutes(item.props);
	if (item.kind === "playlist") return playlistMinutes(item.props, item.part);
	if (item.kind === "reading") return readingMinutes(item.props);
	return MINUTES[item.props.kind];
}

/** Live reviewed cards due by the end of today, by due date then ID. */
export function dueCards(snapshot: Snapshot): SessionCard[] {
	const { end } = dayBounds(snapshot.now, snapshot.timeZone);
	return snapshot.topics
		.flatMap((t) => t.cards.map((card) => ({ ...card, topic: t.row.slug })))
		.filter((card) => !isNew(card) && card.due.getTime() < end.getTime())
		.sort((a, b) => a.due.getTime() - b.due.getTime() || a.id - b.id);
}

/**
 * The nearest interview in the next 14 days of an application still in play
 * (ties: earlier, then lower submission ID).
 */
export function sessionInterview(snapshot: Snapshot): SessionInterview | null {
	const horizon = new Date(snapshot.now.getTime() + URGENCY_DAYS * DAY_MS);
	// An application that is over (rejected, withdrawn) has no interview to prepare.
	const open = snapshot.interviews.filter((i) => {
		const submission = snapshot.submissions.get(i.submissionId);
		return submission !== undefined && !isClosed(submission.stage);
	});
	const near = nearestInterview(
		open.filter((i) => i.at.getTime() <= horizon.getTime()),
		new Set(open.map((i) => i.submissionId)),
		snapshot.now,
	);
	const submission = near
		? snapshot.submissions.get(near.submissionId)
		: undefined;
	return near && submission ? { ...near, submission } : null;
}

/**
 * The topics with a page, in session order: the interview's topics by
 * mastery (null as 0), then score, then slug; then the rest by score, slug.
 */
export function topicOrder(
	snapshot: Snapshot,
	interview: SessionInterview | null,
): SnapshotTopic[] {
	const scores = scoreTopics(snapshot);
	const scoreOf = new Map(scores.map((s) => [s.slug, s.score]));
	const withPage = snapshot.topics.filter((t) => t.page !== null);
	const byScore = (a: SnapshotTopic, b: SnapshotTopic) =>
		(scoreOf.get(b.row.slug) ?? 0) - (scoreOf.get(a.row.slug) ?? 0) ||
		a.row.slug.localeCompare(b.row.slug);
	const first = interview
		? withPage
				.filter((t) =>
					t.row.demand.some((d) => d.submissionId === interview.submissionId),
				)
				.sort((a, b) => (a.mastery ?? 0) - (b.mastery ?? 0) || byScore(a, b))
		: [];
	const rest = withPage.filter((t) => !first.includes(t)).sort(byScore);
	return [...first, ...rest];
}

function cardItem(
	snapshot: Snapshot,
	card: SessionCard,
	why: Chip[],
): SessionItem {
	return { kind: "card", card, why, next: nextDue(card, snapshot.now) };
}

/** The chips of a block: its own why, and the interview's when the topic is in its demand. */
function chipsOf(
	snapshot: Snapshot,
	topic: SnapshotTopic,
	why: Parameters<typeof chipFor>[0],
	interview: SessionInterview | null,
): Chip[] {
	const own = chipFor(why, evidenceOf(snapshot, topic));
	const chips = own ? [own] : [];
	if (
		interview &&
		why.kind !== "interview" &&
		topic.row.demand.some((d) => d.submissionId === interview.submissionId)
	) {
		chips.push({
			kind: "interview",
			text: interviewText(
				interview.submission,
				interview,
				snapshot.now,
				snapshot.timeZone,
			),
		});
	}
	return chips;
}

/** The chips of a card: those of the first deck on its page that lists it, else of the first drill. */
function cardChips(
	snapshot: Snapshot,
	topic: SnapshotTopic | undefined,
	cardId: number,
	interview: SessionInterview | null,
) {
	if (!topic?.page) return [];
	const blocks = orderedBlocks(topic.page.document);
	const deck = blocks.find(
		([, b]) => b.type === "Deck" && b.props.cards.includes(cardId),
	);
	const drill = blocks.find(
		([, b]) => b.type === "Drill" && (b.props.cards ?? []).includes(cardId),
	);
	const block = (deck ?? drill)?.[1];
	return block && block.type !== "Sources"
		? chipsOf(snapshot, topic, block.props.why, interview)
		: [];
}

/**
 * Whether a drill is due: never run by Yuri, or its latest run is below
 * full marks and older than 2 days, or at full marks and older than 30.
 */
export function drillDue(
	last: { score: number; max: number; at: Date } | null,
	now: Date,
): boolean {
	if (!last) return true;
	const days = (now.getTime() - last.at.getTime()) / DAY_MS;
	return last.score < last.max
		? days > DRILL_RETRY_DAYS
		: days > DRILL_REFRESH_DAYS;
}

/**
 * A playlist's part to offer, or null when it is done: a stops playlist
 * while a stop is undone (resumed at its first undone stop), otherwise its
 * current item (the first per-clip item whose checks are not all answered,
 * or the first plain item not watched), one per session. Keys that changed
 * in a new version count as not done.
 */
function playlistItem(
	snapshot: Snapshot,
	topic: SnapshotTopic,
	block: string,
	props: PlaylistProps,
	interview: SessionInterview | null,
): SessionItem | null {
	const state = playlistState(props, (item) =>
		topic.latest.get(attemptKey(block, item)),
	);
	if (state.current === null || !topic.page) return null;
	const video = (clip: PlaylistClip) =>
		clipVideo(snapshot.sources.get(clip.source)?.url, clip.room);
	let part: PlaylistPart;
	let videos: Record<string, ClipVideo | null>;
	let cited: number[];
	let why = props.why;
	if (props.mode === "stops") {
		part = { mode: "stops" };
		videos = { [attemptKey(block, STOPS_CLIP)]: video(props.clip) };
		cited = [props.clip.source, ...props.stops.map((s) => s.source)];
	} else {
		const items: {
			key: string;
			why?: PlaylistProps["why"];
			clip: PlaylistClip;
			checks?: { source: number }[];
		}[] = props.items;
		const item = items.find((i) => i.key === state.current);
		if (!item) return null;
		part = { mode: props.mode, item: item.key };
		videos = { [attemptKey(block, item.key)]: video(item.clip) };
		cited = [item.clip.source, ...(item.checks ?? []).map((c) => c.source)];
		why = item.why ?? props.why;
	}
	return {
		kind: "playlist",
		topic: topic.row.slug,
		pageVersion: topic.page.version,
		block,
		props,
		part,
		videos,
		sources: [...new Set(cited)].flatMap((id) => {
			const row = snapshot.sources.get(id);
			return row ? [row] : [];
		}),
		why: chipsOf(snapshot, topic, why, interview),
		done: state.done,
	};
}

/**
 * Every item a topic could add, in its order: new deck cards, new cards that
 * only a finished drill lists, a drill, video items (clips and playlist
 * parts) in page order, a reading, then hands-on checks, then the quick checks.
 */
function topicMaterial(
	snapshot: Snapshot,
	topic: SnapshotTopic,
	interview: SessionInterview | null,
	available: Available,
): SessionItem[] {
	if (!topic.page) return [];
	const { page } = topic;
	const blocks = orderedBlocks(page.document);
	const slug = topic.row.slug;
	const live = new Map(topic.cards.map((c) => [c.id, c]));
	const cards: SessionItem[] = [];
	const drillCards: SessionItem[] = [];
	const drills: SessionItem[] = [];
	const clips: SessionItem[] = [];
	const readings: SessionItem[] = [];
	// Hands-on checks come as their own group before the quick checks, each
	// group wrong first, then untried, then stale (ST2's order).
	const handsOn = {
		wrong: [] as SessionItem[],
		untried: [] as SessionItem[],
		stale: [] as SessionItem[],
	};
	const quick = {
		wrong: [] as SessionItem[],
		untried: [] as SessionItem[],
		stale: [] as SessionItem[],
	};
	const recently = snapshot.now.getTime() - RIGHT_RECENTLY_DAYS * DAY_MS;
	const inDeck = new Set(
		blocks.flatMap(([, b]) => (b.type === "Deck" ? b.props.cards : [])),
	);
	const offered = new Set<number>();
	for (const [key, block] of blocks) {
		if (block.type === "Deck") {
			for (const id of block.props.cards) {
				const card = live.get(id);
				if (card && isNew(card)) {
					cards.push(
						cardItem(
							snapshot,
							{ ...card, topic: slug },
							chipsOf(snapshot, topic, block.props.why, interview),
						),
					);
				}
			}
		} else if (block.type === "Drill") {
			const why = chipsOf(snapshot, topic, block.props.why, interview);
			// A card only this drill lists waits until the drill is finished once.
			if (topic.drillsDone.has(key)) {
				for (const id of block.props.cards ?? []) {
					const card = live.get(id);
					if (!card || !isNew(card) || inDeck.has(id) || offered.has(id))
						continue;
					offered.add(id);
					drillCards.push(cardItem(snapshot, { ...card, topic: slug }, why));
				}
			}
			const result = topic.latest.get(key);
			const last = result?.score ? { ...result.score, at: result.at } : null;
			const dataset = datasetOf(snapshot, block.props.dataset);
			if (dataset && drillDue(last, snapshot.now)) {
				drills.push({
					kind: "drill",
					topic: slug,
					pageVersion: page.version,
					block: key,
					props: block.props,
					dataset,
					cards: (block.props.cards ?? []).flatMap((id) => {
						const card = live.get(id);
						return card ? [{ ...card, topic: slug }] : [];
					}),
					source: snapshot.sources.get(block.props.source) ?? null,
					why,
					last,
				});
			}
		} else if (block.type === "Clip" && !topic.latest.get(key)?.watched) {
			const source = snapshot.sources.get(block.props.source) ?? null;
			clips.push({
				kind: "clip",
				topic: slug,
				pageVersion: page.version,
				block: key,
				props: block.props,
				video: clipVideo(source?.url, block.props.room),
				source,
				why: chipsOf(snapshot, topic, block.props.why, interview),
			});
		} else if (block.type === "Playlist") {
			const item = playlistItem(snapshot, topic, key, block.props, interview);
			if (item) clips.push(item);
		} else if (block.type === "Reading") {
			const done = block.props.checks
				.map((c) => c.key)
				.filter((k) => topic.latest.has(attemptKey(key, k)));
			if (done.length < block.props.checks.length)
				readings.push({
					kind: "reading",
					topic: slug,
					pageVersion: page.version,
					block: key,
					props: block.props,
					source: snapshot.sources.get(block.props.source) ?? null,
					why: chipsOf(snapshot, topic, block.props.why, interview),
					done,
				});
		} else if (block.type === "Check") {
			const last = topic.latest.get(key);
			const props = block.props;
			// A check this server cannot grade is not offered.
			if (props.kind === "sql" && !available.sql) continue;
			const dataset =
				props.kind === "sql" || props.kind === "shell"
					? exerciseDataset(snapshot, props.dataset, props.kind)
					: undefined;
			// A hands-on check whose dataset is missing cannot be done.
			if (dataset === null) continue;
			const item: SessionItem = {
				kind: "check",
				topic: slug,
				pageVersion: page.version,
				block: key,
				props,
				source: snapshot.sources.get(props.source) ?? null,
				why: chipsOf(snapshot, topic, props.why, interview),
				lastCorrect: last?.correct ?? null,
				...(dataset ? { dataset } : {}),
			};
			const group = isHandsOn(item) ? handsOn : quick;
			if (!last || last.correct === null) group.untried.push(item);
			else if (!last.correct) group.wrong.push(item);
			else if (last.at.getTime() < recently) group.stale.push(item);
		}
	}
	return [
		...cards,
		...drillCards,
		...drills,
		...clips,
		...readings,
		...handsOn.wrong,
		...handsOn.untried,
		...handsOn.stale,
		...quick.wrong,
		...quick.untried,
		...quick.stale,
	];
}

type Allowance = {
	newCards: number;
	/** Video items: clips and playlist parts. */
	clips: number;
	drills: number;
	readings: number;
	/** Hands-on checks (sql, manifest, shell). */
	handsOn: number;
};

/** Whether an item is a hands-on check (L41). */
function isHandsOn(item: SessionItem): boolean {
	return (
		item.kind === "check" &&
		(HANDS_ON_KINDS as readonly string[]).includes(item.props.kind)
	);
}

/**
 * Takes topic material in order, greedily, within `budget` minutes and the
 * allowance of new cards and clips (both used up as items are taken);
 * cards already in the session are skipped.
 */
function pickMaterial(
	material: SessionItem[][],
	budget: number,
	allowance: Allowance,
	inSession: Set<number>,
): SessionItem[] {
	const picked: SessionItem[] = [];
	let left = budget;
	for (const candidates of material) {
		if (left < MINUTES.card - 1e-9) break;
		for (const item of candidates) {
			if (item.kind === "card") {
				if (allowance.newCards === 0 || inSession.has(item.card.id)) continue;
			}
			if (
				(item.kind === "clip" || item.kind === "playlist") &&
				allowance.clips === 0
			)
				continue;
			if (item.kind === "reading" && allowance.readings === 0) continue;
			if (item.kind === "drill" && allowance.drills === 0) continue;
			if (isHandsOn(item) && allowance.handsOn === 0) continue;
			const cost = itemMinutes(item);
			if (cost > left + 1e-9) continue;
			picked.push(item);
			left -= cost;
			if (item.kind === "card") {
				allowance.newCards -= 1;
				inSession.add(item.card.id);
			}
			if (item.kind === "clip" || item.kind === "playlist")
				allowance.clips -= 1;
			if (item.kind === "reading") allowance.readings -= 1;
			if (item.kind === "drill") allowance.drills -= 1;
			if (isHandsOn(item)) allowance.handsOn -= 1;
		}
	}
	return picked;
}

/** The session for `minutes` (1 to 60) over the snapshot, with what this server can check. */
export function nextSession(
	minutes: number,
	snapshot: Snapshot,
	available: Available = { sql: true },
): Session {
	const interview = sessionInterview(snapshot);
	const order = topicOrder(snapshot, interview);
	const material = order.map((topic) =>
		topicMaterial(snapshot, topic, interview, available),
	);
	const allowance = (): Allowance => ({
		newCards: Math.max(
			0,
			Math.min(NEW_PER_SESSION, NEW_PER_DAY - snapshot.introducedToday),
		),
		clips: Math.floor(minutes / 12),
		drills: minutes >= DRILL_MIN_MINUTES ? 1 : 0,
		readings: minutes >= READING_MIN_MINUTES ? 1 : 0,
		handsOn: Math.floor(minutes / HANDS_ON_EVERY_MINUTES),
	});
	// Due cards leave 40% of the time to topic material only when that time
	// would really hold some: the material step, run alone on that 40% with
	// every cap, picks at least one item.
	const roomForMaterial =
		pickMaterial(material, minutes * (1 - DUE_SHARE), allowance(), new Set())
			.length > 0;

	const items: SessionItem[] = [];
	const due = dueCards(snapshot);
	const topicsBySlug = new Map(snapshot.topics.map((t) => [t.row.slug, t]));
	let dueBudget = roomForMaterial ? minutes * DUE_SHARE : minutes;
	let taken = 0;
	for (const card of due) {
		if (MINUTES.card > dueBudget + 1e-9) break;
		items.push(
			cardItem(
				snapshot,
				card,
				cardChips(snapshot, topicsBySlug.get(card.topic), card.id, interview),
			),
		);
		dueBudget -= MINUTES.card;
		taken += 1;
	}
	const inSession = new Set(
		items.flatMap((i) => (i.kind === "card" ? [i.card.id] : [])),
	);
	items.push(
		...pickMaterial(
			material,
			minutes - taken * MINUTES.card,
			allowance(),
			inSession,
		),
	);

	const seen = new Set<string>();
	const topics: Session["topics"] = [];
	for (const item of items) {
		const slug = item.kind === "card" ? item.card.topic : item.topic;
		if (seen.has(slug)) continue;
		seen.add(slug);
		const topic = topicsBySlug.get(slug);
		topics.push({
			slug,
			title: topic?.row.title ?? slug,
			mastery: topic?.mastery ?? null,
		});
	}
	return {
		minutes,
		plannedMinutes: items.reduce((sum, item) => sum + itemMinutes(item), 0),
		moreDue: due.length - taken,
		interview,
		topics,
		items,
	};
}
