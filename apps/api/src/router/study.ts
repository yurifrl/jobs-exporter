// The study operations (ST2). The handlers wire `@exporter/study` to the
// tracker: `trackerOn` reads `submissions` and `submission_stages` here, so
// the study package never imports the submissions package. See
// "5. Operations" in docs/designs/study-st2.md.
import {
	pageShape,
	pageWritingRules,
	type SeriesDataset,
	seriesDataset,
} from "@exporter/blocks";
import {
	CARD_STATES,
	type CardView,
	type DatasetSummary,
	type DatasetView,
	type FlagView,
	type InterviewView,
	type SessionItem as SessionItemView,
	type SourceView,
	type StudyPage,
	type StudySession,
	type TopicSummary as TopicSummaryView,
	type TopicView,
} from "@exporter/contract";
import {
	addCards,
	addFlag,
	answer as answerBlock,
	type CardWithTopic,
	type DatasetWithUse,
	deleteCard,
	deletePage,
	type FlagWithTopic,
	getPage,
	grade,
	home,
	type InterviewRow,
	listCards,
	listDatasets,
	listFlags,
	listSources,
	loadSnapshot,
	minutesByDay,
	nextSession,
	patchPage,
	progress,
	putDataset,
	putPage,
	putSources,
	type RatingName,
	resetProgress,
	retireCard,
	type Session,
	type Snapshot,
	type SourceRow,
	type StoredPage,
	StudyNotFound,
	StudyRefusal,
	setDemand,
	setInterview,
	studyPages,
	type TopicRow,
	type TopicSummary,
	type TrackedSubmission,
	type Tracker,
	topicSummaries,
	VersionConflict,
} from "@exporter/study";
import { submissionStages, submissions } from "@exporter/submissions";
import { ORPCError } from "@orpc/server";
import { desc, inArray, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { z } from "zod";
import { os } from "./base.ts";

export type StudyDeps = {
	db: PostgresJsDatabase;
	now: () => Date;
	timeZone: string;
};

/** The tracker as the study package sees it, on this database. */
export function trackerOn(db: PostgresJsDatabase): Tracker {
	return {
		async submissions(ids) {
			if (ids.length === 0) return [];
			const rows = await db
				.select({
					id: submissions.id,
					title: submissions.title,
					companyName: submissions.companyName,
				})
				.from(submissions)
				.where(inArray(submissions.id, ids));
			if (rows.length === 0) return [];
			const stages = await db
				.select({
					id: submissionStages.id,
					submissionId: submissionStages.submissionId,
					stage: submissionStages.stage,
				})
				.from(submissionStages)
				.where(
					inArray(
						submissionStages.submissionId,
						rows.map((r) => r.id),
					),
				)
				.orderBy(desc(submissionStages.enteredAt), desc(submissionStages.id));
			return rows.map((row): TrackedSubmission => {
				const own = stages.filter((s) => s.submissionId === row.id);
				return {
					...row,
					stage: own[0]?.stage ?? "saved",
					stageIds: own.map((s) => s.id),
				};
			});
		},
		async countActive() {
			const [count] = await db.execute<{ n: number }>(sql`
				select count(*)::int as n
				from submissions s
				left join lateral (
					select stage from submission_stages st
					where st.submission_id = s.id
					order by st.entered_at desc, st.id desc
					limit 1
				) current on true
				where coalesce(current.stage, 'saved') not in ('rejected', 'withdrawn')`);
			return Number(count?.n ?? 0);
		},
	};
}

const iso = (date: Date | null) => date?.toISOString() ?? null;

export function toSourceView(row: SourceRow): SourceView {
	return {
		id: row.id,
		url: row.url,
		title: row.title,
		tier: row.tier,
		readAt: iso(row.readAt),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export function toTopicView(
	row: TopicRow,
	pageVersion: number | null,
): TopicView {
	return {
		id: row.id,
		slug: row.slug,
		title: row.title,
		demand: row.demand,
		demandSetAt: iso(row.demandSetAt),
		pageVersion,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export function toCardView(card: CardWithTopic): CardView {
	return {
		id: card.id,
		topic: card.topic,
		sourceId: card.sourceId,
		front: card.front,
		back: card.back,
		state: CARD_STATES[card.state] ?? "new",
		due: card.due.toISOString(),
		stability: card.stability,
		difficulty: card.difficulty,
		reps: card.reps,
		lapses: card.lapses,
		lastReview: iso(card.lastReview),
		retiredAt: iso(card.retiredAt),
		replacedBy: card.replacedBy,
		createdBy: card.createdBy,
		createdAt: card.createdAt.toISOString(),
	};
}

export function toDatasetView(row: DatasetWithUse): DatasetView {
	return {
		id: row.id,
		name: row.name,
		title: row.title,
		kind: row.kind,
		data: row.data as DatasetView["data"],
		createdBy: row.createdBy,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		usedBy: row.usedBy,
	};
}

function toDatasetSummary(row: DatasetWithUse): DatasetSummary {
	const { data, ...view } = toDatasetView(row);
	const series = data as SeriesDataset;
	return {
		...view,
		points: series.axis.points,
		series: series.series.map((s) => s.key),
		logs: series.logs?.length ?? 0,
	};
}

function toStudyPage(page: StoredPage, currentVersion: number): StudyPage {
	return {
		topic: toTopicView(page.topic, currentVersion),
		version: page.version,
		writtenBy: page.writtenBy,
		updatedAt: page.updatedAt.toISOString(),
		document: page.document as StudyPage["document"],
		cards: Object.fromEntries(
			page.cards.map((card) => [
				String(card.id),
				toCardView({ ...card, topic: page.topic.slug }),
			]),
		),
		sources: Object.fromEntries(
			page.sources.map((s) => [String(s.id), toSourceView(s)]),
		),
		why: page.why,
		lastAttempts: Object.fromEntries(
			Object.entries(page.lastAttempts).map(([key, a]) => [
				key,
				{
					correct: a.correct,
					at: a.at.toISOString(),
					...(a.score ? { score: a.score } : {}),
				},
			]),
		),
		datasets: Object.fromEntries(
			Object.entries(page.datasets).map(([id, row]) => [
				id,
				toDatasetView(row),
			]),
		),
		changed: page.changed,
		videoIds: page.videoIds,
		problems: page.problems,
	};
}

/** What a refusal asks to send again. */
const AGAIN: Record<string, string> = {
	page_refused: "the page",
	cards_refused: "the cards",
	sources_refused: "the sources",
	demand_refused: "the topics",
	dataset_refused: "the dataset",
	interview_refused: "the interview",
};

/** The most problems the message spells out. */
const MESSAGE_PROBLEMS = 20;
/** The most problems `data.problems` carries; `data.more` counts the rest. */
const DATA_PROBLEMS = 100;

/** Runs a study call, turning the study package's errors into oRPC errors. */
async function answer<T>(name: string, run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (error instanceof StudyRefusal) {
			const { problems, reason } = error;
			const lines = problems
				.slice(0, MESSAGE_PROBLEMS)
				.map((p) => `- ${p.path}: ${p.message}`);
			if (problems.length > MESSAGE_PROBLEMS)
				lines.push(`and ${problems.length - MESSAGE_PROBLEMS} more`);
			const count = `${problems.length} ${problems.length === 1 ? "problem" : "problems"}`;
			throw new ORPCError("BAD_REQUEST", {
				message: `Refused "${name}": ${count}. Fix these and send ${AGAIN[reason] ?? "it"} again:\n${lines.join("\n")}`,
				data: {
					reason,
					problems: problems.slice(0, DATA_PROBLEMS),
					more: Math.max(0, problems.length - DATA_PROBLEMS),
				},
			});
		}
		if (error instanceof VersionConflict) {
			throw new ORPCError("CONFLICT", {
				message: `Refused "${name}": ${error.message}`,
				data: { reason: "version_conflict", version: error.version },
			});
		}
		if (error instanceof StudyNotFound) {
			throw new ORPCError("NOT_FOUND", { message: error.message });
		}
		throw error;
	}
}

function toInterviewView(
	row: InterviewRow,
	submission: TrackedSubmission | undefined,
): InterviewView {
	return {
		submissionId: row.submissionId,
		stageId: row.stageId,
		at: row.at.toISOString(),
		setBy: row.setBy,
		title: submission?.title ?? "",
		companyName: submission?.companyName ?? "",
		stage: submission?.stage ?? "saved",
	};
}

function toTopicSummary(
	summary: TopicSummary,
	snapshot: Snapshot,
): TopicSummaryView {
	const demandCount = new Set(summary.row.demand.map((d) => d.submissionId))
		.size;
	return {
		...toTopicView(summary.row, summary.pageVersion),
		demandCount,
		inPlay: summary.inPlay,
		activeCount: snapshot.activeCount,
		mastery: summary.mastery,
		score: summary.score,
		demandShare: summary.demand,
		gap: summary.gap,
		urgency: summary.urgency,
		cards: summary.cards,
		nearestInterview: summary.interview
			? toInterviewView(
					summary.interview,
					snapshot.submissions.get(summary.interview.submissionId),
				)
			: null,
		pageProblems: summary.pageProblems,
	};
}

function nextView(next: Record<RatingName, Date>) {
	return {
		again: next.again.toISOString(),
		hard: next.hard.toISOString(),
		good: next.good.toISOString(),
		easy: next.easy.toISOString(),
	};
}

function toSession(session: Session): StudySession {
	const items = session.items.map((item): SessionItemView => {
		if (item.kind === "card") {
			return {
				kind: "card",
				card: toCardView(item.card),
				why: item.why,
				next: {
					again: item.next.again.toISOString(),
					hard: item.next.hard.toISOString(),
					good: item.next.good.toISOString(),
					easy: item.next.easy.toISOString(),
				},
			};
		}
		const common = {
			topic: item.topic,
			pageVersion: item.pageVersion,
			block: item.block,
			props: item.props as Record<string, unknown>,
			source: item.source ? toSourceView(item.source) : null,
			why: item.why,
		};
		if (item.kind === "drill") {
			return {
				kind: "drill",
				...common,
				dataset: item.dataset as Record<string, unknown>,
				cards: item.cards.map(toCardView),
				last: item.last
					? { ...item.last, at: item.last.at.toISOString() }
					: null,
			};
		}
		return item.kind === "check"
			? { kind: "check", ...common, lastCorrect: item.lastCorrect }
			: { kind: "clip", ...common, videoId: item.videoId };
	});
	return {
		minutes: session.minutes,
		plannedMinutes: session.plannedMinutes,
		moreDue: session.moreDue,
		interview: session.interview
			? toInterviewView(session.interview, session.interview.submission)
			: null,
		topics: session.topics,
		items,
	};
}

function toFlagView(flag: FlagWithTopic): FlagView {
	return {
		id: flag.id,
		cardId: flag.cardId,
		topic: flag.topic,
		block: flag.blockKey,
		note: flag.note,
		startedBy: flag.startedBy,
		createdAt: flag.createdAt.toISOString(),
		resolvedAt: iso(flag.resolvedAt),
		resolution: flag.resolution,
	};
}

export function studyRouter({ db, now, timeZone }: StudyDeps) {
	const tracker = trackerOn(db);
	const snapshot = () => loadSnapshot(db, tracker, { now: now(), timeZone });

	async function pageVersions(
		topicIds: number[],
	): Promise<Map<number, number>> {
		if (topicIds.length === 0) return new Map();
		const rows = await db
			.select({ topicId: studyPages.topicId, version: studyPages.version })
			.from(studyPages)
			.where(inArray(studyPages.topicId, topicIds));
		return new Map(rows.map((r) => [r.topicId, r.version]));
	}

	async function readPage(topic: string, version?: number): Promise<StudyPage> {
		const page = await getPage(
			db,
			tracker,
			{ topic, version },
			{ now: now(), timeZone },
		);
		const current =
			(await pageVersions([page.topic.id])).get(page.topic.id) ?? page.version;
		return toStudyPage(page, current);
	}

	return {
		catalog: os.study.catalog.handler(async () => ({
			rules: pageWritingRules(),
			schema: z.toJSONSchema(pageShape) as Record<string, unknown>,
			datasetSchema: z.toJSONSchema(seriesDataset) as Record<string, unknown>,
		})),

		listSources: os.study.listSources.handler(async ({ input }) => ({
			sources: (await listSources(db, { tier: input.tier })).map(toSourceView),
		})),

		putSources: os.study.putSources.handler(({ input }) =>
			answer("study.putSources", async () => {
				const rows = await putSources(
					db,
					input.sources.map((s) => ({
						url: s.url,
						title: s.title,
						tier: s.tier,
						...(s.readAt === undefined
							? {}
							: { readAt: s.readAt === null ? null : new Date(s.readAt) }),
					})),
					now(),
				);
				return { sources: rows.map(toSourceView) };
			}),
		),

		putDataset: os.study.putDataset.handler(({ input, context }) =>
			answer("study.putDataset", async () => ({
				dataset: toDatasetView(
					await putDataset(db, input, {
						startedBy: context.startedBy,
						now: now(),
					}),
				),
			})),
		),

		listDatasets: os.study.listDatasets.handler(async ({ input }) => ({
			datasets: (await listDatasets(db, { kind: input.kind })).map(
				toDatasetSummary,
			),
		})),

		setDemand: os.study.setDemand.handler(({ input }) =>
			answer("study.setDemand", async () => {
				const topics = await setDemand(db, tracker, input.topics, now());
				const versions = await pageVersions(topics.map((t) => t.id));
				return {
					topics: topics.map((t) => toTopicView(t, versions.get(t.id) ?? null)),
				};
			}),
		),

		setInterview: os.study.setInterview.handler(({ input, context }) =>
			answer("study.setInterview", async () => {
				const row = await setInterview(db, tracker, {
					submissionId: input.submissionId,
					stageId: input.stageId ?? null,
					at: input.at === null ? null : new Date(input.at),
					setBy: context.startedBy,
					now: now(),
				});
				if (!row) return { interview: null };
				const [submission] = await tracker.submissions([row.submissionId]);
				return { interview: toInterviewView(row, submission) };
			}),
		),

		listCards: os.study.listCards.handler(async ({ input }) => ({
			cards: (await listCards(db, input)).map(toCardView),
		})),

		addCards: os.study.addCards.handler(({ input, context }) =>
			answer("study.addCards", async () => ({
				cards: (
					await addCards(db, input.cards, {
						startedBy: context.startedBy,
						now: now(),
						timeZone,
					})
				).map(toCardView),
			})),
		),

		retireCard: os.study.retireCard.handler(({ input, context }) =>
			answer("study.retireCard", async () => {
				const { card, pagesChanged } = await retireCard(db, tracker, input, {
					startedBy: context.startedBy,
					now: now(),
					timeZone,
				});
				return { card: toCardView(card), pagesChanged };
			}),
		),

		deleteCard: os.study.deleteCard.handler(({ input, context }) =>
			answer("study.deleteCard", async () => {
				await deleteCard(db, tracker, input.id, {
					startedBy: context.startedBy,
					now: now(),
					timeZone,
				});
				return {};
			}),
		),

		getPage: os.study.getPage.handler(({ input }) =>
			answer("study.getPage", () => readPage(input.topic, input.version)),
		),

		putPage: os.study.putPage.handler(({ input, context }) =>
			answer("study.putPage", async () => {
				await putPage(
					db,
					tracker,
					{
						topic: input.topic,
						document: input.document,
						expectedVersion: input.expectedVersion,
					},
					{ startedBy: context.startedBy, now: now(), timeZone },
				);
				return readPage(input.topic);
			}),
		),

		patchPage: os.study.patchPage.handler(({ input, context }) =>
			answer("study.patchPage", async () => {
				await patchPage(
					db,
					tracker,
					{
						topic: input.topic,
						ops: input.ops,
						expectedVersion: input.expectedVersion,
					},
					{ startedBy: context.startedBy, now: now(), timeZone },
				);
				return readPage(input.topic);
			}),
		),

		deletePage: os.study.deletePage.handler(({ input }) =>
			answer("study.deletePage", async () => {
				await deletePage(db, input.topic);
				return {};
			}),
		),

		listTopics: os.study.listTopics.handler(async () => {
			const snap = await snapshot();
			return {
				topics: topicSummaries(snap).map((t) => toTopicSummary(t, snap)),
			};
		}),

		progress: os.study.progress.handler(async ({ input }) => ({
			topics: progress(await snapshot(), input.topic).map((t) => ({
				...t,
				failedChecks: t.failedChecks.map((f) => ({
					...f,
					lastAt: f.lastAt.toISOString(),
				})),
				lastStudiedAt: iso(t.lastStudiedAt),
			})),
		})),

		nextSession: os.study.nextSession.handler(async ({ input }) =>
			toSession(nextSession(input.minutes, await snapshot())),
		),

		grade: os.study.grade.handler(({ input, context }) =>
			answer("study.grade", async () => {
				const { card, review, recorded, next } = await grade(db, input, {
					startedBy: context.startedBy,
					now: now(),
				});
				return {
					card: toCardView(card),
					review: review
						? { id: review.id, reviewedAt: review.reviewedAt.toISOString() }
						: null,
					recorded,
					next: nextView(next),
				};
			}),
		),

		answer: os.study.answer.handler(({ input, context }) =>
			answer("study.answer", () =>
				answerBlock(db, input, { startedBy: context.startedBy, now: now() }),
			),
		),

		flag: os.study.flag.handler(({ input, context }) =>
			answer("study.flag", async () => {
				const target =
					input.cardId !== undefined
						? { cardId: input.cardId, note: input.note }
						: {
								topic: input.topic as string,
								block: input.block as string,
								note: input.note,
							};
				return {
					flag: toFlagView(
						await addFlag(db, target, {
							startedBy: context.startedBy,
							now: now(),
						}),
					),
				};
			}),
		),

		listFlags: os.study.listFlags.handler(async ({ input }) => ({
			flags: (await listFlags(db, input.open)).map(toFlagView),
		})),

		home: os.study.home.handler(async () => {
			const snap = await snapshot();
			const view = home(
				snap,
				await minutesByDay(db, { now: snap.now, timeZone }),
			);
			return {
				today: view.today,
				interview: view.interview
					? toInterviewView(view.interview, view.interview.submission)
					: null,
				previews: {
					"5": view.previews[5],
					"12": view.previews[12],
					"30": view.previews[30],
				},
				readiness: view.readiness.map((r) => ({
					...r,
					interviewAt: iso(r.interviewAt),
				})),
				topics: view.topics.map((t) => toTopicSummary(t, snap)),
				minutesByDay: view.minutesByDay,
				counts: view.counts,
				nextDueAt: iso(view.nextDueAt),
			};
		}),

		resetProgress: os.study.resetProgress.handler(({ input }) =>
			answer("study.resetProgress", () =>
				resetProgress(db, { topic: input.topic, now: now() }),
			),
		),
	};
}
