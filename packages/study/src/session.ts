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
import { type Chip, chipFor, debriefText, interviewText } from "./evidence.ts";
import { type ClipVideo, clipVideo } from "./fosdem.ts";
import { isNew, nextDue, type RatingName } from "./fsrs.ts";
import { orderedBlocks } from "./page-document.ts";
import type { CardRow } from "./pages.ts";
import type { BankStory } from "./ports.ts";
import { type LastPractice, practiceDue, practiceKey } from "./practice.ts";
import type { Probe } from "./probes.ts";
import {
	debriefsOf,
	nearestInterview,
	scoreTopics,
	URGENCY_DAYS,
	worstOutcome,
} from "./score.ts";
import {
	datasetOf,
	type ExerciseDataset,
	evidenceOf,
	exerciseDataset,
	type Snapshot,
	type SnapshotTopic,
} from "./snapshot.ts";
import type { SourceRow } from "./sources.ts";
import { contentWords } from "./suggest.ts";
import type { RoundKind } from "./tables.ts";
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
	story: 3,
	probe: 2,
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
			/** The user's latest run; null before the first. */
			last: { score: number; max: number; at: Date } | null;
	  }
	| {
			/** "Tell it in two minutes" (ST6): a reviewed story, never a draft. */
			kind: "story";
			story: BankStory;
			/** Picked for the session's interview. */
			picked: boolean;
			why: Chip[];
			/** The user's latest telling; null before the first. */
			last: LastPractice | null;
	  }
	| {
			/** "Answer as you would in the interview" (ST6): a question on a CV line. */
			kind: "probe";
			probe: { id: number; question: string; points: string[] };
			cvItem: {
				id: number;
				slug: string;
				title: string | null;
				text: string | null;
			};
			why: Chip[];
			/** The user's latest answer; null before the first. */
			last: LastPractice | null;
	  };

/** What the chips of a session's items name: its interview, and the submissions whose debriefs count. */
type ChipContext = {
	interview: SessionInterview | null;
	debriefFor: ReadonlySet<number>;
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
	/** A scoped session's submissions (ST6); empty when not scoped. */
	scope: number[];
	/** `mock` for a mock interview (ST6). */
	preset: "mock" | null;
	/** A mock's round kind: the one asked for, else the interview's, else other. */
	round: RoundKind | null;
};

/** An item's topic: a card's, a block's; null for a story or a probe (ST6). */
export function itemTopic(item: SessionItem): string | null {
	if (item.kind === "card") return item.card.topic;
	if (item.kind === "story" || item.kind === "probe") return null;
	return item.topic;
}

export function itemMinutes(item: SessionItem): number {
	if (item.kind === "card") return MINUTES.card;
	if (item.kind === "clip") return clipMinutes(item.props);
	if (item.kind === "drill") return drillMinutes(item.props);
	if (item.kind === "playlist") return playlistMinutes(item.props, item.part);
	if (item.kind === "reading") return readingMinutes(item.props);
	if (item.kind === "story") return MINUTES.story;
	if (item.kind === "probe") return MINUTES.probe;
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

/** Whether a topic is asked for by one of these submissions: its demand, or a debrief's tag. */
export function topicOf(
	snapshot: Snapshot,
	topic: SnapshotTopic,
	submissionIds: ReadonlySet<number>,
): boolean {
	return (
		topic.row.demand.some((d) => submissionIds.has(d.submissionId)) ||
		debriefsOf(snapshot, topic.row.id).some((d) =>
			submissionIds.has(d.debrief.submissionId),
		)
	);
}

/**
 * The topics with a page, in session order. First the topics of the focus
 * (the interview's submission, or a scoped session's submissions): those a
 * debrief of theirs marked blanked, then shaky (ST6), then the others by
 * mastery (null as 0), then score, then slug. Then the rest by score, slug;
 * a scoped session has no rest.
 */
export function topicOrder(
	snapshot: Snapshot,
	focus: ReadonlySet<number>,
	scoped = false,
): SnapshotTopic[] {
	const scores = scoreTopics(snapshot);
	const scoreOf = new Map(scores.map((s) => [s.slug, s.score]));
	const withPage = snapshot.topics.filter((t) => t.page !== null);
	const byScore = (a: SnapshotTopic, b: SnapshotTopic) =>
		(scoreOf.get(b.row.slug) ?? 0) - (scoreOf.get(a.row.slug) ?? 0) ||
		a.row.slug.localeCompare(b.row.slug);
	const rank = (t: SnapshotTopic) => {
		const worst = worstOutcome(
			debriefsOf(snapshot, t.row.id)
				.filter((d) => focus.has(d.debrief.submissionId))
				.map((d) => d.outcome),
		);
		return worst === "blanked" ? 0 : worst === "shaky" ? 1 : 2;
	};
	const first = withPage
		.filter((t) => topicOf(snapshot, t, focus))
		.sort(
			(a, b) =>
				rank(a) - rank(b) ||
				(a.mastery ?? 0) - (b.mastery ?? 0) ||
				byScore(a, b),
		);
	if (scoped) return first;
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
	ctx: ChipContext,
): Chip[] {
	const own = chipFor(why, evidenceOf(snapshot, topic));
	const chips = own ? [own] : [];
	const { interview } = ctx;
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
	// The newest debrief of the session's submissions that asked about it.
	if (why.kind !== "debrief") {
		const asked = debriefsOf(snapshot, topic.row.id).find((d) =>
			ctx.debriefFor.has(d.debrief.submissionId),
		);
		if (asked)
			chips.push({
				kind: "debrief",
				text: debriefText(
					asked.debrief,
					topic.row.slug,
					snapshot.submissions.get(asked.debrief.submissionId),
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
	ctx: ChipContext,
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
		? chipsOf(snapshot, topic, block.props.why, ctx)
		: [];
}

/**
 * Whether a drill is due: never run by the user, or its latest run is below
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
	ctx: ChipContext,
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
		why: chipsOf(snapshot, topic, why, ctx),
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
	ctx: ChipContext,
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
							chipsOf(snapshot, topic, block.props.why, ctx),
						),
					);
				}
			}
		} else if (block.type === "Drill") {
			const why = chipsOf(snapshot, topic, block.props.why, ctx);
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
				why: chipsOf(snapshot, topic, block.props.why, ctx),
			});
		} else if (block.type === "Playlist") {
			const item = playlistItem(snapshot, topic, key, block.props, ctx);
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
					why: chipsOf(snapshot, topic, block.props.why, ctx),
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
				why: chipsOf(snapshot, topic, props.why, ctx),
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

/**
 * What a session is about (ST6): a company's or one submission's
 * applications, and for a mock interview the preset and round kind.
 */
export type SessionScope = {
	/** The scoped submissions; empty means no scope, unless `companyId` is set. */
	submissionIds: readonly number[];
	/** True: scoped even with no submission (a company with no application gives an empty session). */
	scoped?: boolean;
	/** One submission was asked for: the interview is its own. */
	submissionId?: number;
	preset?: "mock";
	round?: RoundKind;
};

/** A story or probe is offered in an ordinary session when an interview is this close. */
export const PRACTICE_INTERVIEW_DAYS = 7;
/** Minutes of an ordinary session per story or probe, then. */
export const PRACTICE_EVERY_MINUTES = 12;
/** A mock's minutes when not given. */
export const MOCK_MINUTES = 20;
/** The rounds whose practice is telling stories; the others answer probes. */
const STORY_ROUNDS: readonly RoundKind[] = [
	"behavioural",
	"hiring_manager",
	"recruiter_screen",
];

/** A scoped session's interview: the submission's own, else the company's nearest (still to come). */
function scopedInterview(
	snapshot: Snapshot,
	scope: SessionScope,
): SessionInterview | null {
	const ids = new Set(
		scope.submissionId !== undefined
			? [scope.submissionId]
			: scope.submissionIds,
	);
	const open = snapshot.interviews.filter((i) => {
		const submission = snapshot.submissions.get(i.submissionId);
		return submission !== undefined && !isClosed(submission.stage);
	});
	const near = nearestInterview(open, ids, snapshot.now);
	const submission = near
		? snapshot.submissions.get(near.submissionId)
		: undefined;
	return near && submission ? { ...near, submission } : null;
}

/** The interview chip of a story or probe, when the session has an interview. */
function practiceChips(
	snapshot: Snapshot,
	interview: SessionInterview | null,
): Chip[] {
	return interview
		? [
				{
					kind: "interview",
					text: interviewText(
						interview.submission,
						interview,
						snapshot.now,
						snapshot.timeZone,
					),
				},
			]
		: [];
}

/**
 * The reviewed stories in the order a session takes them: those picked for
 * the interview first, then the fallback ranking (section 5): a word shared
 * with what the round covers, a competency not yet covered by those chosen,
 * practised longest ago (never first), then by ID. With `dueOnly`, only
 * those the practice schedule offers.
 */
export function storyOrder(
	snapshot: Snapshot,
	interview: SessionInterview | null,
	dueOnly: boolean,
): { story: BankStory; picked: boolean }[] {
	const lastOf = (id: number) =>
		snapshot.practice.get(practiceKey("story", id)) ?? null;
	const usable = snapshot.stories.filter(
		(s) => s.reviewed && (!dueOnly || practiceDue(lastOf(s.id), snapshot.now)),
	);
	const byId = new Map(usable.map((s) => [s.id, s]));
	const pickedIds = interview ? (snapshot.picks.get(interview.id) ?? []) : [];
	const out = pickedIds.flatMap((id) => {
		const story = byId.get(id);
		return story ? [{ story, picked: true }] : [];
	});
	const covers = new Set(contentWords(interview?.covers ?? ""));
	const words = (s: BankStory) =>
		contentWords(
			[
				s.title,
				s.situation,
				s.task,
				s.action,
				s.result,
				...s.competencies,
			].join(" "),
		);
	const rest = usable.filter((s) => !pickedIds.includes(s.id));
	const covered = new Set(out.flatMap((o) => o.story.competencies));
	while (rest.length > 0) {
		const key = (s: BankStory) => [
			words(s).some((w) => covers.has(w)) ? 0 : 1,
			s.competencies.some((c) => !covered.has(c)) ? 0 : 1,
			lastOf(s.id)?.at.getTime() ?? Number.NEGATIVE_INFINITY,
			s.id,
		];
		rest.sort((a, b) => {
			const ka = key(a);
			const kb = key(b);
			for (let i = 0; i < ka.length; i++)
				if (ka[i] !== kb[i]) return (ka[i] as number) - (kb[i] as number);
			return 0;
		});
		const next = rest.shift() as BankStory;
		for (const c of next.competencies) covered.add(c);
		out.push({ story: next, picked: false });
	}
	return out;
}

/**
 * The fresh live probes in the order a session takes them: those the
 * practice schedule offers first (with `dueOnly`, only those), then by the
 * CV's order, the most recent experience first: the experience or project
 * position, then the item's own, then the probe ID.
 */
export function probeOrder(snapshot: Snapshot, dueOnly: boolean): Probe[] {
	const lastOf = (id: number) =>
		snapshot.practice.get(practiceKey("probe", id)) ?? null;
	const place = (p: Probe) => {
		const item = p.item as NonNullable<Probe["item"]>;
		const parent =
			item.parentId !== null ? snapshot.cvLines.get(item.parentId) : undefined;
		return [
			parent?.position ?? item.position,
			item.parentId === null ? -1 : item.position,
			p.id,
		];
	};
	return snapshot.probes
		.filter((p) => p.item !== null && !p.stale)
		.map((p) => ({ p, due: practiceDue(lastOf(p.id), snapshot.now) }))
		.filter(({ due }) => due || !dueOnly)
		.sort((a, b) => {
			if (a.due !== b.due) return a.due ? -1 : 1;
			const pa = place(a.p);
			const pb = place(b.p);
			for (let i = 0; i < pa.length; i++)
				if (pa[i] !== pb[i]) return (pa[i] as number) - (pb[i] as number);
			return 0;
		})
		.map(({ p }) => p);
}

function storyItem(
	snapshot: Snapshot,
	entry: { story: BankStory; picked: boolean },
	why: Chip[],
): SessionItem {
	return {
		kind: "story",
		story: entry.story,
		picked: entry.picked,
		why,
		last: snapshot.practice.get(practiceKey("story", entry.story.id)) ?? null,
	};
}

function probeItem(snapshot: Snapshot, probe: Probe, why: Chip[]): SessionItem {
	const item = probe.item as NonNullable<Probe["item"]>;
	return {
		kind: "probe",
		probe: { id: probe.id, question: probe.question, points: probe.points },
		cvItem: {
			id: item.id,
			slug: item.slug,
			title: item.title,
			text: item.text,
		},
		why,
		last: snapshot.practice.get(practiceKey("probe", probe.id)) ?? null,
	};
}

/**
 * A mock interview (ST6): no flash cards, and the mix of the round kind,
 * filled greedily in order within the minutes (section 7). The first step of
 * a technical mix takes at most two checks per weak topic, so the drill and
 * the probes still fit.
 */
function mockItems(
	snapshot: Snapshot,
	minutes: number,
	round: RoundKind,
	order: SnapshotTopic[],
	ctx: ChipContext,
	available: Available,
): SessionItem[] {
	const items: SessionItem[] = [];
	let left = minutes;
	const take = (item: SessionItem): boolean => {
		const cost = itemMinutes(item);
		if (cost > left + 1e-9) return false;
		items.push(item);
		left -= cost;
		return true;
	};
	const why = practiceChips(snapshot, ctx.interview);
	const stories = storyOrder(snapshot, ctx.interview, false);
	const probes = probeOrder(snapshot, false);
	const takeStories = (n: number) => {
		let taken = 0;
		for (const entry of stories) {
			if (taken === n) break;
			if (
				items.some((i) => i.kind === "story" && i.story.id === entry.story.id)
			)
				continue;
			if (take(storyItem(snapshot, entry, why))) taken += 1;
		}
	};
	const takeProbes = (n: number) => {
		let taken = 0;
		for (const probe of probes) {
			if (taken === n) break;
			if (items.some((i) => i.kind === "probe" && i.probe.id === probe.id))
				continue;
			if (take(probeItem(snapshot, probe, why))) taken += 1;
		}
	};
	const material = new Map(
		order.map((t) => [t.row.slug, topicMaterial(snapshot, t, ctx, available)]),
	);
	const checksOf = (topics: SnapshotTopic[]) =>
		topics.flatMap((t) =>
			(material.get(t.row.slug) ?? []).filter((i) => i.kind === "check"),
		);
	const inMock = (item: SessionItem) =>
		items.some(
			(i) =>
				i.kind === item.kind &&
				"block" in i &&
				"block" in item &&
				i.topic === item.topic &&
				i.block === item.block,
		);
	const takeChecks = (
		candidates: SessionItem[],
		perTopic = Number.POSITIVE_INFINITY,
	) => {
		const count = new Map<string, number>();
		for (const item of candidates) {
			if (item.kind !== "check" || inMock(item)) continue;
			const n = count.get(item.topic) ?? 0;
			if (n >= perTopic) continue;
			if (take(item)) count.set(item.topic, n + 1);
		}
	};
	if (round === "technical" || round === "system_design") {
		const weak = order.slice(0, 3);
		const checks = checksOf(weak);
		const lastCorrect = (i: SessionItem) =>
			i.kind === "check" ? i.lastCorrect : null;
		takeChecks(
			[
				...checks.filter((i) => lastCorrect(i) === false),
				...checks.filter((i) => lastCorrect(i) === null),
			],
			2,
		);
		if (left >= DRILL_MIN_MINUTES) {
			const drill = weak
				.flatMap((t) => material.get(t.row.slug) ?? [])
				.find((i) => i.kind === "drill");
			if (drill) take(drill);
		}
		takeProbes(2);
		takeChecks(checksOf(order));
	} else if (round === "coding") {
		const checks = checksOf(order);
		takeChecks([
			...checks.filter(isHandsOn),
			...checks.filter((i) => !isHandsOn(i)),
		]);
	} else if (round === "behavioural" || round === "hiring_manager") {
		takeStories(4);
		takeProbes(3);
	} else if (round === "recruiter_screen") {
		takeStories(2);
		takeProbes(4);
	} else {
		takeStories(2);
		takeProbes(2);
		takeChecks(checksOf(order));
	}
	return items;
}

/**
 * The session for `minutes` (1 to 60) over the snapshot, with what this
 * server can check; scoped to a company's or a submission's applications, or
 * a mock interview, when `scope` says so (ST6). The same snapshot gives the
 * same items.
 */
export function nextSession(
	minutes: number,
	snapshot: Snapshot,
	available: Available = { sql: true },
	scope: SessionScope = { submissionIds: [] },
): Session {
	const scoped = scope.scoped === true || scope.submissionIds.length > 0;
	const interview = scoped
		? scopedInterview(snapshot, scope)
		: sessionInterview(snapshot);
	const focus = new Set<number>(
		scoped ? scope.submissionIds : interview ? [interview.submissionId] : [],
	);
	const ctx: ChipContext = { interview, debriefFor: focus };
	const order = topicOrder(snapshot, focus, scoped);
	const topicsBySlug = new Map(snapshot.topics.map((t) => [t.row.slug, t]));
	const preset = scope.preset ?? null;
	const round = preset ? (scope.round ?? interview?.kind ?? "other") : null;
	const finish = (items: SessionItem[], moreDue: number): Session => {
		const seen = new Set<string>();
		const topics: Session["topics"] = [];
		for (const item of items) {
			const slug = itemTopic(item);
			if (slug === null || seen.has(slug)) continue;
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
			moreDue,
			interview,
			topics,
			items,
			scope: [...scope.submissionIds],
			preset,
			round,
		};
	};
	// A scope with no application (a company with none) has nothing to
	// study, the mock included: never material from elsewhere.
	if (scoped && scope.submissionIds.length === 0) return finish([], 0);
	if (preset === "mock")
		return finish(
			mockItems(snapshot, minutes, round as RoundKind, order, ctx, available),
			0,
		);

	// An interview within 7 days: one story or probe per 12 minutes, its
	// time set aside first, the items played last.
	const practice: SessionItem[] = [];
	const soon =
		interview !== null &&
		interview.at.getTime() - snapshot.now.getTime() <=
			PRACTICE_INTERVIEW_DAYS * DAY_MS;
	if (soon && minutes >= PRACTICE_EVERY_MINUTES) {
		const n = Math.floor(minutes / PRACTICE_EVERY_MINUTES);
		const why = practiceChips(snapshot, interview);
		const candidates =
			interview.kind !== null && STORY_ROUNDS.includes(interview.kind)
				? storyOrder(snapshot, interview, true).map((e) =>
						storyItem(snapshot, e, why),
					)
				: probeOrder(snapshot, true).map((p) => probeItem(snapshot, p, why));
		practice.push(...candidates.slice(0, n));
	}
	const budget =
		minutes - practice.reduce((sum, item) => sum + itemMinutes(item), 0);

	const material = order.map((topic) =>
		topicMaterial(snapshot, topic, ctx, available),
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
		pickMaterial(material, budget * (1 - DUE_SHARE), allowance(), new Set())
			.length > 0;

	const items: SessionItem[] = [];
	// A scoped session takes only its topics' due cards; the others stay due.
	const inScope = new Set(order.map((t) => t.row.slug));
	const due = dueCards(snapshot).filter(
		(card) => !scoped || inScope.has(card.topic),
	);
	let dueBudget = roomForMaterial ? budget * DUE_SHARE : budget;
	let taken = 0;
	for (const card of due) {
		if (MINUTES.card > dueBudget + 1e-9) break;
		items.push(
			cardItem(
				snapshot,
				card,
				cardChips(snapshot, topicsBySlug.get(card.topic), card.id, ctx),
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
			budget - taken * MINUTES.card,
			allowance(),
			inSession,
		),
	);
	items.push(...practice);
	return finish(items, due.length - taken);
}
