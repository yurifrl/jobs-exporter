// `nextSession(minutes, snapshot)`: the items of a study session, the same
// for the same snapshot and clock, never stored. Due cards first (at most 60%
// of the time when topic material would fill the rest), then each topic's new
// cards, a drill, a clip and checks, the interview's weakest topic first. See
// "nextSession(minutes, snapshot): deterministic" in docs/designs/study-st2.md
// and "4. Session and mastery" in docs/designs/study-st4.md.
import {
	type CheckProps,
	type ClipProps,
	type DrillProps,
	longestRun,
	type SeriesDataset,
} from "@exporter/blocks";
import { dayBounds } from "./day.ts";
import type { InterviewRow } from "./demand.ts";
import { type Chip, chipFor, interviewText } from "./evidence.ts";
import { isNew, nextDue, type RatingName } from "./fsrs.ts";
import { orderedBlocks } from "./page-document.ts";
import type { CardRow } from "./pages.ts";
import { nearestInterview, scoreTopics, URGENCY_DAYS } from "./score.ts";
import {
	datasetOf,
	evidenceOf,
	type Snapshot,
	type SnapshotTopic,
} from "./snapshot.ts";
import type { SourceRow } from "./sources.ts";
import { youtubeVideoId } from "./sources.ts";
import { isClosed, type TrackedSubmission } from "./tracker.ts";

/** Minutes each item is planned to take. */
export const MINUTES = {
	card: 0.5,
	choice: 1,
	numeric: 1.5,
	order: 1.5,
} as const;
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

const DAY_MS = 86_400_000;

export const clipMinutes = (props: ClipProps) =>
	(props.end - props.start) / 60 + 0.5;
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
	  }
	| {
			kind: "clip";
			topic: string;
			pageVersion: number;
			block: string;
			props: ClipProps;
			videoId: string | null;
			source: SourceRow | null;
			why: Chip[];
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
 * Every item a topic could add, in its order: new deck cards, new cards that
 * only a finished drill lists, a drill, clips, then checks.
 */
function topicMaterial(
	snapshot: Snapshot,
	topic: SnapshotTopic,
	interview: SessionInterview | null,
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
	const wrong: SessionItem[] = [];
	const untried: SessionItem[] = [];
	const stale: SessionItem[] = [];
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
		} else if (block.type === "Clip" && !topic.watched.has(key)) {
			const source = snapshot.sources.get(block.props.source) ?? null;
			clips.push({
				kind: "clip",
				topic: slug,
				pageVersion: page.version,
				block: key,
				props: block.props,
				videoId: source ? youtubeVideoId(source.url) : null,
				source,
				why: chipsOf(snapshot, topic, block.props.why, interview),
			});
		} else if (block.type === "Check") {
			const last = topic.latest.get(key);
			const item: SessionItem = {
				kind: "check",
				topic: slug,
				pageVersion: page.version,
				block: key,
				props: block.props,
				source: snapshot.sources.get(block.props.source) ?? null,
				why: chipsOf(snapshot, topic, block.props.why, interview),
				lastCorrect: last?.correct ?? null,
			};
			if (!last || last.correct === null) untried.push(item);
			else if (!last.correct) wrong.push(item);
			else if (last.at.getTime() < recently) stale.push(item);
		}
	}
	return [
		...cards,
		...drillCards,
		...drills,
		...clips,
		...wrong,
		...untried,
		...stale,
	];
}

type Allowance = { newCards: number; clips: number; drills: number };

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
			if (item.kind === "clip" && allowance.clips === 0) continue;
			if (item.kind === "drill" && allowance.drills === 0) continue;
			const cost = itemMinutes(item);
			if (cost > left + 1e-9) continue;
			picked.push(item);
			left -= cost;
			if (item.kind === "card") {
				allowance.newCards -= 1;
				inSession.add(item.card.id);
			}
			if (item.kind === "clip") allowance.clips -= 1;
			if (item.kind === "drill") allowance.drills -= 1;
		}
	}
	return picked;
}

/** The session for `minutes` (1 to 60) over the snapshot. */
export function nextSession(minutes: number, snapshot: Snapshot): Session {
	const interview = sessionInterview(snapshot);
	const order = topicOrder(snapshot, interview);
	const material = order.map((topic) =>
		topicMaterial(snapshot, topic, interview),
	);
	const allowance = (): Allowance => ({
		newCards: Math.max(
			0,
			Math.min(NEW_PER_SESSION, NEW_PER_DAY - snapshot.introducedToday),
		),
		clips: Math.floor(minutes / 12),
		drills: minutes >= DRILL_MIN_MINUTES ? 1 : 0,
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
