// What a block's `why.ref` stands on, and the chip text the app writes from
// it (Problem 4: the agent sends no numbers). See "How each why.ref
// resolves" in docs/designs/study-st2.md.
import {
	type PageDocument,
	parseRef,
	type Why,
	type WhyRef,
} from "@exporter/blocks";
import { daysBetween } from "./day.ts";
import type { Db } from "./db.ts";
import { type InterviewRow, interviewsFor, type TopicRow } from "./demand.ts";
import { type Block, shapedBlocks } from "./page-document.ts";
import { type SourceRow, sourceNeeds, sourcesByIds } from "./sources.ts";
import { isClosed, type TrackedSubmission, type Tracker } from "./tracker.ts";

/** Below this, a topic is weak enough for a `weakness` ref. */
export const WEAK_BELOW = 0.7;

export type Chip = { kind: Why["kind"]; text: string };

export type Evidence = {
	topic: TopicRow;
	/** The source IDs the page's `Sources` block lists. */
	cited: Set<number>;
	sources: Map<number, SourceRow>;
	mastery: number | null;
	/** The submissions named by the topic's demand and by interview refs. */
	tracked: Map<number, TrackedSubmission>;
	/** Upcoming interviews by submission ID. */
	interviews: Map<number, InterviewRow>;
	/** Submissions not rejected or withdrawn. */
	activeCount: number;
	now: Date;
	timeZone: string;
};

/** Every source ID and submission ID a page's refs and blocks name. */
function namedIds(blocks: [string, Block][]) {
	const sources: number[] = [];
	const submissions: number[] = [];
	for (const [, block] of blocks) {
		if (block.type === "Sources") {
			sources.push(...block.props.items);
			continue;
		}
		sources.push(...sourceNeeds(block).map((need) => need.source));
		const whys = [block.props.why];
		if (block.type === "Playlist" && block.props.mode !== "stops")
			for (const item of block.props.items) if (item.why) whys.push(item.why);
		for (const why of whys) {
			const ref = parseRef(why.ref);
			if (ref?.kind === "source") sources.push(ref.source);
			if (ref?.kind === "interview") submissions.push(ref.submission);
		}
	}
	return { sources, submissions };
}

export async function loadEvidence(
	db: Db,
	tracker: Tracker,
	options: {
		topic: TopicRow;
		/** Its strict shape holds (`pageShape`). */
		document: PageDocument;
		mastery: number | null;
		/** More source IDs to load (a deck's card sources). */
		moreSources?: readonly number[];
		now: Date;
		timeZone: string;
	},
): Promise<Evidence> {
	const blocks = shapedBlocks(options.document);
	const named = namedIds(blocks);
	const submissionIds = [
		...new Set([
			...options.topic.demand.map((d) => d.submissionId),
			...named.submissions,
		]),
	];
	const [tracked, interviews, activeCount, sources] = await Promise.all([
		tracker.submissions(submissionIds),
		interviewsFor(db, submissionIds),
		tracker.countActive(),
		sourcesByIds(db, [...named.sources, ...(options.moreSources ?? [])]),
	]);
	const cited = new Set<number>();
	for (const [, block] of blocks) {
		if (block.type === "Sources")
			for (const id of block.props.items) cited.add(id);
	}
	return {
		topic: options.topic,
		cited,
		sources,
		mastery: options.mastery,
		tracked: new Map(tracked.map((s) => [s.id, s])),
		interviews: new Map(interviews.map((i) => [i.submissionId, i])),
		activeCount,
		now: options.now,
		timeZone: options.timeZone,
	};
}

/** The topic's demand submissions that are still in play (the N of "N of M"). */
export function liveDemand(evidence: Evidence): number {
	const ids = new Set(evidence.topic.demand.map((d) => d.submissionId));
	return [...ids].filter((id) => {
		const s = evidence.tracked.get(id);
		return s !== undefined && !isClosed(s.stage);
	}).length;
}

/** Whether a parsed ref has evidence behind it. */
export function resolves(ref: WhyRef, evidence: Evidence): boolean {
	switch (ref.kind) {
		case "demand":
			return liveDemand(evidence) > 0;
		case "source":
			return evidence.sources.has(ref.source) && evidence.cited.has(ref.source);
		case "weakness":
			return evidence.mastery !== null && evidence.mastery < WEAK_BELOW;
		case "interview":
			return (
				evidence.tracked.get(ref.submission)?.stageIds.includes(ref.stage) ??
				false
			);
	}
}

/** "today", "tomorrow" or "in 3 days". */
export function inDays(days: number): string {
	if (days <= 0) return "today";
	if (days === 1) return "tomorrow";
	return `in ${days} days`;
}

/** The text of a submission's interview chip. */
export function interviewText(
	submission: TrackedSubmission,
	interview: InterviewRow | undefined,
	now: Date,
	timeZone: string,
): string {
	if (
		interview &&
		interview.at.getTime() >= now.getTime() &&
		!isClosed(submission.stage)
	) {
		const days = daysBetween(now, interview.at, timeZone);
		return `${submission.companyName} ${submission.title} interview ${inDays(days)}`;
	}
	return `${submission.companyName} · ${submission.stage}`;
}

/**
 * The chip a block's why shows, written from the data its ref resolves to;
 * null when the ref no longer resolves (the demand ended, the topic got
 * strong, the source went), so no chip ever states what is not true.
 */
export function chipFor(why: Why, evidence: Evidence): Chip | null {
	const ref = parseRef(why.ref);
	if (!ref || !resolves(ref, evidence)) return null;
	const text = (): string => {
		switch (ref.kind) {
			case "demand":
				return `in ${liveDemand(evidence)} of ${evidence.activeCount} of your postings`;
			case "weakness":
				return `your mastery ${Math.round((evidence.mastery as number) * 100)}%`;
			case "source":
				return `source: ${evidence.sources.get(ref.source)?.title}`;
			case "interview":
				return interviewText(
					evidence.tracked.get(ref.submission) as TrackedSubmission,
					evidence.interviews.get(ref.submission),
					evidence.now,
					evidence.timeZone,
				);
		}
	};
	return { kind: why.kind, text: text() };
}
