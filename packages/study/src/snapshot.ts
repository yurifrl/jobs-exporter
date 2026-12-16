// What scoring, the session, home and progress read: one snapshot of the
// study tables and the tracker, built by `loadSnapshot`. The functions over
// it are pure, so the tests call them with literal snapshots. See
// "4. Scoring and the session" in docs/designs/study-st2.md.
import type { PageProblem, SeriesDataset } from "@exporter/blocks";
import { eq, isNull, max, sql } from "drizzle-orm";
import { type DatasetRow, datasetsByIds } from "./datasets.ts";
import { dayBounds } from "./day.ts";
import type { Db } from "./db.ts";
import { type Debrief, loadDebriefs } from "./debriefs.ts";
import {
	type InterviewRow,
	listInterviews,
	listTopicRows,
	type TopicRow,
} from "./demand.ts";
import type { Evidence } from "./evidence.ts";
import {
	type BlockResult,
	latestAttempts,
	masteryOf,
	pageResults,
	resultsOf,
} from "./mastery.ts";
import {
	blockDatasets,
	citedSources,
	documentProblems,
	orderedBlocks,
} from "./page-document.ts";
import type { CardRow, PageRow } from "./pages.ts";
import {
	type BankStory,
	type CvLibrary,
	type CvLine,
	NO_CV,
	NO_STORIES,
	type StoryBank,
} from "./ports.ts";
import { interviewPicks, type LastPractice, lastPractice } from "./practice.ts";
import { liveProbes, type Probe } from "./probes.ts";
import { listSources, type SourceRow } from "./sources.ts";
import {
	studyAttempts,
	studyCards,
	studyPages,
	studyReviews,
} from "./tables.ts";
import type { TrackedSubmission, Tracker } from "./tracker.ts";

export type { BlockResult };

export type SnapshotTopic = {
	row: TopicRow;
	page: Pick<PageRow, "id" | "version" | "document"> | null;
	/**
	 * Why its stored page no longer passes `checkPage` (empty when it does).
	 * Such a page reads as no blocks, so it adds nothing to a session.
	 */
	pageProblems: PageProblem[];
	/** Live cards of the topic. */
	cards: CardRow[];
	/**
	 * The newest attempt of each block of its page and of each part of one,
	 * by `attemptKey`; a clip's or plain item's carries its `watched` tick.
	 */
	latest: Map<string, BlockResult>;
	/** Drill blocks with a finished run by the user (only their runs are recorded). */
	drillsDone: Set<string>;
	mastery: number | null;
	/** The newest review or attempt of the topic. */
	lastStudiedAt: Date | null;
};

export type Snapshot = {
	now: Date;
	timeZone: string;
	topics: SnapshotTopic[];
	/** The submissions named by demand and interviews. */
	submissions: Map<number, TrackedSubmission>;
	interviews: InterviewRow[];
	/** Submissions not rejected or withdrawn. */
	activeCount: number;
	/** Cards first reviewed today. */
	introducedToday: number;
	sources: Map<number, SourceRow>;
	/** The datasets the pages' drills and exercise checks use, by ID. */
	datasets: Map<number, DatasetRow>;
	/** Every debrief with its questions (ST6), newest round first. */
	debriefs: Debrief[];
	/** The reviewed stories (ST6), by ID: a draft is never in a snapshot. */
	stories: BankStory[];
	/** The live probes with their CV lines (ST6), stale ones marked. */
	probes: Probe[];
	/** The newest practice of each story and probe, by `practiceKey`. */
	practice: Map<string, LastPractice>;
	/** The stories picked for each interview, by interview ID. */
	picks: Map<number, number[]>;
	/** The CV items topics' evidence and probes name, and their parents, by ID. */
	cvLines: Map<number, CvLine>;
};

/** The chip evidence of one topic, from the snapshot. */
export function evidenceOf(snapshot: Snapshot, topic: SnapshotTopic): Evidence {
	return {
		topic: topic.row,
		cited: topic.page ? citedSources(topic.page.document) : new Set(),
		sources: snapshot.sources,
		mastery: topic.mastery,
		tracked: snapshot.submissions,
		interviews: new Map(snapshot.interviews.map((i) => [i.submissionId, i])),
		debriefs: new Map(snapshot.debriefs.map((d) => [d.id, d])),
		activeCount: snapshot.activeCount,
		now: snapshot.now,
		timeZone: snapshot.timeZone,
	};
}

/** What a session item shows of an exercise check's dataset. */
export type ExerciseDataset = {
	id: number;
	name: string;
	title: string;
	kind: "sql" | "shell";
	data: unknown;
};

/** An exercise check's dataset of its kind, as checked when it was stored; null when missing. */
export function exerciseDataset(
	snapshot: Snapshot,
	id: number,
	kind: "sql" | "shell",
): ExerciseDataset | null {
	const row = snapshot.datasets.get(id);
	return row?.kind === kind
		? { id: row.id, name: row.name, title: row.title, kind, data: row.data }
		: null;
}

/** A drill's dataset, as checked when it was stored. */
export function datasetOf(
	snapshot: Snapshot,
	id: number,
): SeriesDataset | null {
	const row = snapshot.datasets.get(id);
	return row?.kind === "series" ? (row.data as SeriesDataset) : null;
}

export async function loadSnapshot(
	db: Db,
	tracker: Tracker,
	options: {
		now: Date;
		timeZone: string;
		/** The story bank (ST6); left out, no story. */
		stories?: StoryBank;
		/** The CV library (ST6); left out, no probe or CV evidence holds. */
		cv?: CvLibrary;
		/** More submissions to load, such as a scoped session's. */
		submissionIds?: readonly number[];
	},
): Promise<Snapshot> {
	const { now, timeZone } = options;
	const cv = options.cv ?? NO_CV;
	const [topics, pages, cards, interviews, sources, debriefs] =
		await Promise.all([
			listTopicRows(db),
			db.select().from(studyPages),
			db.select().from(studyCards).where(isNull(studyCards.retiredAt)),
			listInterviews(db),
			listSources(db),
			loadDebriefs(db),
		]);
	const [stories, probes, practice, picks] = await Promise.all([
		(options.stories ?? NO_STORIES).reviewed(),
		liveProbes(db, cv),
		lastPractice(db),
		interviewPicks(db),
	]);
	const lineIds = new Set([
		...topics.flatMap((t) => t.cvEvidence.map((e) => e.cvItemId)),
		...probes.flatMap((p) => (p.item?.parentId ? [p.item.parentId] : [])),
	]);
	for (const p of probes) lineIds.delete(p.cvItemId);
	const cvLines = new Map<number, CvLine>(
		probes.flatMap((p) => (p.item ? [[p.item.id, p.item]] : [])),
	);
	if (lineIds.size > 0)
		for (const line of await cv.items([...lineIds])) cvLines.set(line.id, line);
	const latest = await latestAttempts(
		db,
		pages.map((p) => p.id),
	);
	const datasets = await datasetsByIds(
		db,
		pages.flatMap((p) => blockDatasets(orderedBlocks(p.document))),
	);
	const reviewedAt = await db
		.select({ topicId: studyCards.topicId, at: max(studyReviews.reviewedAt) })
		.from(studyReviews)
		.innerJoin(studyCards, eq(studyCards.id, studyReviews.cardId))
		.groupBy(studyCards.topicId);
	const answeredAt = await db
		.select({
			topicId: studyAttempts.topicId,
			at: max(studyAttempts.answeredAt),
		})
		.from(studyAttempts)
		.groupBy(studyAttempts.topicId);
	const { start, end } = dayBounds(now, timeZone);
	// Cards whose first review falls today: the new cards introduced today.
	const [introduced] = await db.execute<{ n: number }>(sql`
		select count(*)::int as n from (
			select min(${studyReviews.reviewedAt}) as first
			from ${studyReviews}
			group by ${studyReviews.cardId}
		) firsts
		where first >= ${start.toISOString()}::timestamptz and first < ${end.toISOString()}::timestamptz`);

	const submissionIds = [
		...new Set([
			...topics.flatMap((t) => t.demand.map((d) => d.submissionId)),
			...interviews.map((i) => i.submissionId),
			...debriefs.map((d) => d.submissionId),
			...(options.submissionIds ?? []),
		]),
	];
	const [tracked, activeCount] = await Promise.all([
		tracker.submissions(submissionIds),
		tracker.countActive(),
	]);
	// A debrief weighs on its company's other applications too.
	const debriefed = new Set(debriefs.map((d) => d.submissionId));
	const companies = [
		...new Set(
			tracked.flatMap((s) =>
				debriefed.has(s.id) && s.companyId !== null ? [s.companyId] : [],
			),
		),
	];
	const byId = new Map(tracked.map((s) => [s.id, s]));
	for (const companyId of companies)
		for (const s of await tracker.ofCompany(companyId))
			if (!byId.has(s.id)) byId.set(s.id, s);

	const snapshotTopics = topics.map((row): SnapshotTopic => {
		const page = pages.find((p) => p.topicId === row.id) ?? null;
		const own: Map<string, BlockResult> = page
			? resultsOf(latest, page.id)
			: new Map();
		const results = page
			? pageResults(page.document, own)
			: { checks: [], drills: [] };
		const topicCards = cards.filter((c) => c.topicId === row.id);
		const times = [
			reviewedAt.find((r) => r.topicId === row.id)?.at,
			answeredAt.find((r) => r.topicId === row.id)?.at,
		].filter((t): t is Date => t instanceof Date);
		return {
			row,
			page: page
				? { id: page.id, version: page.version, document: page.document }
				: null,
			pageProblems: page ? documentProblems(page.document) : [],
			cards: topicCards,
			latest: own,
			drillsDone: new Set(
				page
					? orderedBlocks(page.document)
							.filter(([key, b]) => b.type === "Drill" && own.get(key)?.score)
							.map(([key]) => key)
					: [],
			),
			mastery: masteryOf(topicCards, results.checks, results.drills, now),
			lastStudiedAt: times.length
				? new Date(Math.max(...times.map((t) => t.getTime())))
				: null,
		};
	});
	return {
		now,
		timeZone,
		topics: snapshotTopics,
		submissions: byId,
		interviews,
		activeCount,
		introducedToday: Number(introduced?.n ?? 0),
		sources: new Map(sources.map((s) => [s.id, s])),
		datasets,
		debriefs,
		stories,
		probes,
		practice,
		picks,
		cvLines,
	};
}
