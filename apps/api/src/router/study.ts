// The study operations (ST2). The handlers wire `@exporter/study` to the
// tracker: `trackerOn` reads `submissions` and `submission_stages` here, so
// the study package never imports the submissions package. See
// "5. Operations" in docs/designs/study-st2.md.
import {
	DATASET_KINDS,
	datasetSchemas,
	pageShape,
	pageWritingRules,
	type SeriesDataset,
	type ShellDataset,
	type SqlDataset,
	seriesDataset,
} from "@exporter/blocks";
import {
	CARD_STATES,
	type CardView,
	type DatasetSummary,
	type DatasetView,
	type DebriefView,
	type EntryView,
	type FlagView,
	type InterviewView,
	type ProbeView,
	type SessionItem as SessionItemView,
	type SourceView,
	type StoryView,
	type StudyPage,
	type StudySession,
	type TopicSummary as TopicSummaryView,
	type TopicView,
} from "@exporter/contract";
import { cvItems, cvPicks } from "@exporter/cv";
import { listStories, type StoredStory } from "@exporter/profile";
import { type FetchLike, fosdemFetch } from "@exporter/sources";
import {
	addCards,
	addFlag,
	addProbes,
	answer as answerBlock,
	type BankStory,
	blockDates,
	buildEntries,
	type CardWithTopic,
	type Cue,
	type CvLibrary,
	type DatasetWithUse,
	type DatesCache,
	type Debrief,
	dayOf,
	deleteCard,
	deleteDebrief,
	deletePage,
	EngineBusy,
	type Engines,
	EngineUnavailable,
	type Entry,
	type FlagWithTopic,
	FOSDEM_SUBTITLES_FROM,
	fosdemMedia,
	fosdemMediaUrl,
	fosdemTalkUrl,
	getLayout,
	getPage,
	grade,
	home,
	homeParts,
	type InterviewRow,
	impliedStage,
	lastPractice,
	library,
	listCards,
	listDatasets,
	listFlags,
	listProbes,
	listSources,
	listStars,
	listTopicRows,
	loadDebriefs,
	loadSnapshot,
	MOCK_MINUTES,
	minutesByDay,
	nextSession,
	type Outcome,
	type Probe,
	parseVtt,
	patchPage,
	pickStories,
	practice,
	progress,
	putDataset,
	putPage,
	putSources,
	type RatingName,
	recordDebrief,
	resetProgress,
	retireCard,
	retireProbe,
	runExercise,
	type Session,
	type SessionScope,
	type Snapshot,
	type SourceRow,
	type StoredPage,
	type StoryBank,
	StudyNotFound,
	StudyRefusal,
	setDemand,
	setInterview,
	setLayout,
	star,
	studyPages,
	suggestTopics,
	type TopicRow,
	type TopicSummary,
	type TrackedSubmission,
	type Tracker,
	tagQuestion,
	topicSummaries,
	updateDebrief,
	VersionConflict,
	windowCues,
} from "@exporter/study";
import { addStage, submissionStages, submissions } from "@exporter/submissions";
import { ORPCError } from "@orpc/server";
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { z } from "zod";
import { os } from "./base.ts";
import { companyRoom } from "./study-company.ts";

export type StudyDeps = {
	db: PostgresJsDatabase;
	now: () => Date;
	timeZone: string;
	/** The HTTP under `fosdemFetch` for `study.transcript`; left out, the global fetch. */
	fosdemHttp?: FetchLike;
	/** How `study.transcript` waits between FOSDEM requests; left out, a timer. */
	fosdemSleep?: (ms: number) => Promise<void>;
	/** The exercise engines (`createEngines`); left out, sql checks are refused as engine_unavailable. */
	engines?: Engines;
};

/** How long `study.transcript` keeps a talk's cues, and how many talks. */
export const TRANSCRIPT_CACHE_MS = 30 * 60_000;
export const TRANSCRIPT_CACHE_TALKS = 16;
/** The least time between two requests to FOSDEM. */
export const TRANSCRIPT_GAP_MS = 1000;
/** The most distinct talks fetched from FOSDEM in an hour, per process. */
export const TRANSCRIPT_TALKS_PER_HOUR = 30;
const HOUR_MS = 60 * 60_000;

type CachedTalk = {
	at: number;
	cues: Cue[];
	media: { webm: boolean; mp4: boolean };
};

type TranscriptReason =
	| "transcript_refused"
	| "no_subtitles"
	| "transcript_failed"
	| "transcript_busy";

function transcriptError(
	code: "BAD_REQUEST" | "NOT_FOUND" | "BAD_GATEWAY" | "TOO_MANY_REQUESTS",
	reason: TranscriptReason,
	message: string,
): ORPCError<string, { reason: string }> {
	return new ORPCError(code, { message, data: { reason } });
}

/**
 * `study.transcript` (L34): a FOSDEM talk's subtitles, read through
 * `fosdemFetch` (GET of the `.vtt`, a HEAD on each video file, never a
 * download), parsed, kept in a small cache, and cut to a window.
 *
 * Politeness: simultaneous misses on one talk share one fetch; misses go
 * through one queue, one talk at a time, with at least TRANSCRIPT_GAP_MS
 * between requests; at most TRANSCRIPT_TALKS_PER_HOUR distinct talks are
 * fetched in an hour (then `transcript_busy`). `clock` and `sleep` are
 * injected by tests.
 */
export function transcriptReader(
	http: FetchLike | undefined,
	{
		clock = Date.now,
		sleep = (ms: number) =>
			new Promise<void>((resolve) => setTimeout(resolve, ms)),
	}: { clock?: () => number; sleep?: (ms: number) => Promise<void> } = {},
) {
	const cache = new Map<string, CachedTalk>();
	const inFlight = new Map<string, Promise<CachedTalk>>();
	/** Talk key to when it was last fetched, for the hourly cap. */
	const fetched = new Map<string, number>();
	let queue: Promise<unknown> = Promise.resolve();
	let lastRequest = Number.NEGATIVE_INFINITY;

	async function request(url: string, method: "GET" | "HEAD") {
		const wait = lastRequest + TRANSCRIPT_GAP_MS - clock();
		if (wait > 0) await sleep(wait);
		try {
			return await fosdemFetch(url, { method }, http ? { fetch: http } : {});
		} finally {
			lastRequest = clock();
		}
	}

	async function fetchTalk(
		key: string,
		talk: { year: number; room: string; slug: string },
	): Promise<CachedTalk> {
		const media = fosdemMedia(talk, talk.room);
		let vtt: Awaited<ReturnType<typeof fosdemFetch>>;
		try {
			vtt = await request(media.vtt, "GET");
		} catch (error) {
			throw transcriptError(
				"BAD_GATEWAY",
				"transcript_failed",
				`FOSDEM's subtitle file could not be read: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		if (vtt.status === 404)
			throw transcriptError(
				"NOT_FOUND",
				"no_subtitles",
				`FOSDEM has no subtitles at ${media.vtt} (a wrong room or slug, or no subtitles): no clip from this talk`,
			);
		if (vtt.status !== 200 || vtt.body === null)
			throw transcriptError(
				"BAD_GATEWAY",
				"transcript_failed",
				`FOSDEM answered ${vtt.status}${vtt.location ? " (a redirect, not followed)" : ""} for ${media.vtt}`,
			);
		const cues = parseVtt(vtt.body);
		if (cues === null || cues.length === 0)
			throw transcriptError(
				"BAD_GATEWAY",
				"transcript_failed",
				`${media.vtt} is not a WebVTT file with cues`,
			);
		// video.fosdem.org redirects a video to a mirror: a redirect with a
		// Location means the file is there (V3). Only a 404 says it is not;
		// anything else (a thrown request, another status) is not known, and
		// the talk is then not cached so the next call asks again.
		const exists = async (url: string): Promise<boolean | null> => {
			try {
				const r = await request(url, "HEAD");
				if (
					r.status === 200 ||
					(r.status >= 300 && r.status < 400 && r.location !== null)
				)
					return true;
				return r.status === 404 ? false : null;
			} catch {
				return null;
			}
		};
		const webm = await exists(media.webm);
		const mp4 = await exists(media.mp4);
		const loaded: CachedTalk = {
			at: clock(),
			cues,
			media: { webm: webm === true, mp4: mp4 === true },
		};
		if (webm !== null && mp4 !== null) {
			cache.delete(key);
			cache.set(key, loaded);
			while (cache.size > TRANSCRIPT_CACHE_TALKS) {
				const oldest = cache.keys().next().value;
				if (oldest === undefined) break;
				cache.delete(oldest);
			}
		}
		return loaded;
	}

	function load(talk: {
		year: number;
		room: string;
		slug: string;
	}): Promise<CachedTalk> {
		const key = `${talk.year}/${talk.room}/${talk.slug}`;
		const hit = cache.get(key);
		if (hit && clock() - hit.at < TRANSCRIPT_CACHE_MS)
			return Promise.resolve(hit);
		const pending = inFlight.get(key);
		if (pending) return pending;
		for (const [k, at] of fetched)
			if (clock() - at >= HOUR_MS) fetched.delete(k);
		if (!fetched.has(key) && fetched.size >= TRANSCRIPT_TALKS_PER_HOUR)
			return Promise.reject(
				transcriptError(
					"TOO_MANY_REQUESTS",
					"transcript_busy",
					`study.transcript has read ${TRANSCRIPT_TALKS_PER_HOUR} distinct FOSDEM talks in the last hour, its most; read a talk already read, or try again later`,
				),
			);
		fetched.set(key, clock());
		const run = queue.then(() => fetchTalk(key, talk));
		queue = run.catch(() => undefined);
		const shared = run.finally(() => inFlight.delete(key));
		inFlight.set(key, shared);
		return shared;
	}
	return async (input: { url: string; from?: number; to?: number }) => {
		const talk = fosdemMediaUrl(input.url);
		if (!talk || talk.year < FOSDEM_SUBTITLES_FROM)
			throw transcriptError(
				"BAD_REQUEST",
				"transcript_refused",
				talk
					? `FOSDEM publishes subtitles from ${FOSDEM_SUBTITLES_FROM} on; ${talk.year} has none`
					: `"${input.url}" is not a FOSDEM talk file https://video.fosdem.org/<year>/<room>/<slug>.av1.webm, .mp4 or .vtt`,
			);
		const from = input.from ?? 0;
		const to = input.to ?? 86_400;
		if (from >= to)
			throw transcriptError(
				"BAD_REQUEST",
				"transcript_refused",
				`from (${from}) must be before to (${to})`,
			);
		const { cues, media } = await load(talk);
		const window = windowCues(cues, from, to);
		return {
			talk: {
				year: talk.year,
				room: talk.room,
				slug: talk.slug,
				talkUrl: fosdemTalkUrl(talk),
			},
			media,
			cues: window.cues,
			from,
			to,
			truncated: window.truncated,
			nextFrom: window.nextFrom,
			total: {
				cues: cues.length,
				seconds: cues.reduce((m, c) => Math.max(m, c.end), 0),
			},
		};
	};
}

/** The most submissions of one company the study package reads. */
const COMPANY_SUBMISSIONS_MAX = 50;

/** The tracker as the study package sees it, on this database. */
export function trackerOn(
	db: PostgresJsDatabase,
	clock: { now: () => Date; timeZone: string },
): Tracker {
	async function tracked(
		rows: {
			id: number;
			title: string;
			companyName: string;
			companyId: number | null;
			createdAt: Date;
		}[],
	): Promise<TrackedSubmission[]> {
		if (rows.length === 0) return [];
		const stages = await db
			.select({
				id: submissionStages.id,
				submissionId: submissionStages.submissionId,
				stage: submissionStages.stage,
				enteredAt: submissionStages.enteredAt,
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
				stages: own.map((s) => s.stage),
				enteredAt: own.map((s) => s.enteredAt),
			};
		});
	}
	const columns = {
		id: submissions.id,
		title: submissions.title,
		companyName: submissions.companyName,
		companyId: submissions.companyId,
		createdAt: submissions.createdAt,
	};
	return {
		async submissions(ids) {
			if (ids.length === 0) return [];
			return tracked(
				await db
					.select(columns)
					.from(submissions)
					.where(inArray(submissions.id, ids)),
			);
		},
		async ofCompany(companyId) {
			return tracked(
				await db
					.select(columns)
					.from(submissions)
					.where(eq(submissions.companyId, companyId))
					.orderBy(asc(submissions.id))
					.limit(COMPANY_SUBMISSIONS_MAX),
			);
		},
		async addStage(tx, input) {
			// Inside the debrief's transaction: `addStage` opens a savepoint on it.
			const stage = await addStage(tx as PostgresJsDatabase, {
				submissionId: input.submissionId,
				stage: input.stage,
				date: input.date,
				setBy: "user",
				now: clock.now(),
				timeZone: clock.timeZone,
			});
			return stage?.id ?? null;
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

/** A stored story as the study package reads it. */
export function toBankStory(row: StoredStory): BankStory {
	return {
		id: row.id,
		title: row.title,
		situation: row.situation,
		task: row.task,
		action: row.action,
		result: row.result,
		competencies: row.competencies,
		cvItemId: row.cvItemId,
		origin: row.origin,
		originNote: row.originNote,
		reviewed: row.reviewedAt !== null,
		reviewedAt: row.reviewedAt,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

export function toStoryView(story: BankStory): StoryView {
	return {
		id: story.id,
		title: story.title,
		situation: story.situation,
		task: story.task,
		action: story.action,
		result: story.result,
		competencies: story.competencies as StoryView["competencies"],
		cvItemId: story.cvItemId,
		origin: story.origin,
		originNote: story.originNote,
		reviewed: story.reviewed,
		reviewedAt: iso(story.reviewedAt),
		createdAt: story.createdAt.toISOString(),
		updatedAt: story.updatedAt.toISOString(),
	};
}

/** The story bank as the study package sees it, on `packages/profile`. */
export function storyBankOn(db: PostgresJsDatabase): StoryBank {
	return {
		async stories(ids) {
			return (await listStories(db, { ids })).map(toBankStory);
		},
		async reviewed() {
			return (await listStories(db, { reviewed: true })).map(toBankStory);
		},
	};
}

/**
 * The CV library as the study package sees it, on `packages/cv`. An item is
 * picked when a CV picks it with a settled pick (not one Claude proposed and
 * the user has not settled).
 */
export function cvLibraryOn(db: PostgresJsDatabase): CvLibrary {
	return {
		async items(ids) {
			if (ids.length === 0) return [];
			const rows = await db
				.select({
					id: cvItems.id,
					slug: cvItems.slug,
					kind: cvItems.kind,
					parentId: cvItems.parentId,
					position: cvItems.position,
					title: cvItems.title,
					text: cvItems.text,
					contentBy: cvItems.contentBy,
				})
				.from(cvItems)
				.where(inArray(cvItems.id, ids));
			if (rows.length === 0) return [];
			const picked = await db
				.selectDistinct({ itemId: cvPicks.itemId })
				.from(cvPicks)
				.where(
					and(
						inArray(
							cvPicks.itemId,
							rows.map((r) => r.id),
						),
						or(isNull(cvPicks.pending), ne(cvPicks.pending, "added")),
					),
				);
			const pickedIds = new Set(picked.map((p) => p.itemId));
			return rows.map((row) => ({ ...row, picked: pickedIds.has(row.id) }));
		},
	};
}

const iso = (date: Date | null) => date?.toISOString() ?? null;

/** An entry as the contract has it: ISO timestamps, no `starredAt`. */
function toEntryView({ starredAt: _, ...entry }: Entry): EntryView {
	return {
		...entry,
		addedAt: entry.addedAt.toISOString(),
		changedAt: entry.changedAt.toISOString(),
	};
}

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
		cvEvidence: row.cvEvidence,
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
	if (row.kind === "sql") {
		const sql = data as SqlDataset;
		return {
			...view,
			tables: sql.tables.map((t) => t.name),
			rows: sql.tables.reduce((n, t) => n + t.rows.length, 0),
		};
	}
	if (row.kind === "shell")
		return { ...view, commands: (data as ShellDataset).commands.length };
	const series = data as SeriesDataset;
	return {
		...view,
		points: series.axis.points,
		series: series.series.map((s) => s.key),
		logs: series.logs?.length ?? 0,
	};
}

function toStudyPage(
	page: StoredPage,
	currentVersion: number,
	sqlExercises: boolean,
): StudyPage {
	return {
		sqlExercises,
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
					...(a.watched === undefined ? {} : { watched: a.watched }),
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
		videos: page.videos,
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
	debrief_refused: "the debrief",
	question_refused: "the tag",
	probes_refused: "the probes",
	practice_refused: "the practice",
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
		if (error instanceof EngineBusy) {
			throw new ORPCError("TOO_MANY_REQUESTS", {
				message: `Refused "${name}": ${error.message}`,
				data: { reason: "engine_busy" },
			});
		}
		// The engine did not start in time: no verdict on the query or the dataset.
		if (error instanceof EngineUnavailable) {
			throw new ORPCError("SERVICE_UNAVAILABLE", {
				message: `Refused "${name}": ${error.message}`,
				data: { reason: "engine_unavailable", retry: true },
			});
		}
		if (
			error instanceof StudyRefusal &&
			error.reason === "engine_unavailable"
		) {
			throw new ORPCError("SERVICE_UNAVAILABLE", {
				message: `Refused "${name}": ${error.problems.map((p) => p.message).join("; ")}`,
				data: { reason: "engine_unavailable", problems: error.problems },
			});
		}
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
		kind: row.kind,
		covers: row.covers,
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
		asked: summary.asked,
		cvFactor: summary.cvFactor,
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

export function toDebriefView(
	debrief: Debrief,
	submission: TrackedSubmission | undefined,
): DebriefView {
	const count = (outcome: Outcome) =>
		debrief.questions.filter((q) => q.outcome === outcome).length;
	return {
		id: debrief.id,
		submissionId: debrief.submissionId,
		title: submission?.title ?? "",
		companyName: submission?.companyName ?? "",
		stageId: debrief.stageId,
		kind: debrief.kind,
		heldOn: debrief.heldOn,
		note: debrief.note,
		createdBy: debrief.createdBy,
		createdAt: debrief.createdAt.toISOString(),
		updatedAt: debrief.updatedAt.toISOString(),
		counts: {
			nailed: count("nailed"),
			shaky: count("shaky"),
			blanked: count("blanked"),
		},
		questions: debrief.questions.map((q) => ({
			id: q.id,
			position: q.position,
			text: q.text,
			topic: q.topic,
			taggedBy: q.taggedBy,
			outcome: q.outcome,
		})),
	};
}

function toProbeView(
	probe: Probe,
	last: Map<string, { outcome: Outcome; at: Date }>,
): ProbeView {
	return {
		id: probe.id,
		cvItemId: probe.cvItemId,
		cvItem: probe.item
			? {
					slug: probe.item.slug,
					kind: probe.item.kind,
					title: probe.item.title,
					text: probe.item.text,
				}
			: null,
		question: probe.question,
		points: probe.points,
		stale: probe.stale,
		createdBy: probe.createdBy,
		createdAt: probe.createdAt.toISOString(),
		retiredAt: iso(probe.retiredAt),
		last: lastView(last.get(`probe:${probe.id}`) ?? null),
	};
}

const lastView = (last: { outcome: Outcome; at: Date } | null) =>
	last ? { outcome: last.outcome, at: last.at.toISOString() } : null;

function toSession(session: Session): StudySession {
	const items = session.items.map((item): SessionItemView => {
		if (item.kind === "story")
			return {
				kind: "story",
				story: toStoryView(item.story),
				picked: item.picked,
				why: item.why,
				last: lastView(item.last),
			};
		if (item.kind === "probe")
			return {
				kind: "probe",
				probe: item.probe,
				cvItem: item.cvItem,
				why: item.why,
				last: lastView(item.last),
			};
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
			source:
				"source" in item && item.source ? toSourceView(item.source) : null,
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
		if (item.kind === "playlist") {
			const { source: _none, ...rest } = common;
			return {
				kind: "playlist",
				...rest,
				part: item.part,
				videos: item.videos,
				sources: item.sources.map(toSourceView),
				done: item.done,
			};
		}
		if (item.kind === "reading")
			return { kind: "reading", ...common, done: item.done };
		return item.kind === "check"
			? {
					kind: "check",
					...common,
					lastCorrect: item.lastCorrect,
					...(item.dataset
						? {
								dataset: {
									...item.dataset,
									data: item.dataset.data as Record<string, unknown>,
								},
							}
						: {}),
				}
			: { kind: "clip", ...common, video: item.video };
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
		scope: session.scope,
		preset: session.preset,
		round: session.round,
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

export function studyRouter({
	db,
	now,
	timeZone,
	fosdemHttp,
	fosdemSleep,
	engines = {},
}: StudyDeps) {
	const tracker = trackerOn(db, { now, timeZone });
	const stories = storyBankOn(db);
	const cv = cvLibraryOn(db);
	const readTranscript = transcriptReader(
		fosdemHttp,
		fosdemSleep ? { sleep: fosdemSleep } : {},
	);
	const snapshot = (submissionIds?: readonly number[]) =>
		loadSnapshot(db, tracker, {
			now: now(),
			timeZone,
			stories,
			cv,
			submissionIds,
		});
	// What this server can check: sessions, home and entries leave out what it cannot.
	const available = { sql: engines.sql !== undefined };
	// Block dates by page, kept between calls (the package refreshes a page's
	// only when its version moved).
	const datesCache: DatesCache = new Map();
	/** Every entry of a snapshot, with the stars as they are now. */
	async function entriesOf(snap: Snapshot) {
		const pages = snap.topics.flatMap((t) =>
			t.page ? [{ id: t.page.id, version: t.page.version }] : [],
		);
		return buildEntries(
			snap,
			await blockDates(db, pages, datesCache),
			await listStars(db),
			available,
		);
	}

	/**
	 * A session's scope from its input: a submission (its own interview), or
	 * a company's applications. An unknown submission or a company with no
	 * application gives an empty scope, so the session is not scoped.
	 */
	async function scopeOf(input: {
		companyId?: number;
		submissionId?: number;
		preset?: "mock";
		round?: SessionScope["round"];
	}): Promise<SessionScope> {
		const base = {
			...(input.preset ? { preset: input.preset } : {}),
			...(input.round ? { round: input.round } : {}),
		};
		if (input.submissionId !== undefined) {
			const [submission] = await tracker.submissions([input.submissionId]);
			if (!submission)
				throw new StudyNotFound(`No submission with ID ${input.submissionId}`);
			return {
				...base,
				submissionIds: [submission.id],
				submissionId: submission.id,
			};
		}
		if (input.companyId !== undefined) {
			const list = await tracker.ofCompany(input.companyId);
			return {
				...base,
				scoped: true,
				submissionIds: list.map((s) => s.id),
			};
		}
		return { ...base, submissionIds: [] };
	}

	/** Debriefs with their submissions' titles and companies. */
	async function debriefViews(debriefs: Debrief[]): Promise<DebriefView[]> {
		const tracked = new Map(
			(
				await tracker.submissions([
					...new Set(debriefs.map((d) => d.submissionId)),
				])
			).map((s) => [s.id, s]),
		);
		return debriefs.map((d) => toDebriefView(d, tracked.get(d.submissionId)));
	}

	async function debriefOutput(debrief: Debrief, stageId: number | null) {
		const [view] = await debriefViews([debrief]);
		const stage =
			stageId === null
				? null
				: {
						id: stageId,
						stage:
							(
								await db
									.select({ stage: submissionStages.stage })
									.from(submissionStages)
									.where(eq(submissionStages.id, stageId))
							)[0]?.stage ?? impliedStage(debrief.kind),
					};
		return { debrief: view as DebriefView, stage };
	}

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
		return toStudyPage(page, current, available.sql);
	}

	return {
		catalog: os.study.catalog.handler(async () => ({
			rules: pageWritingRules(),
			schema: z.toJSONSchema(pageShape) as Record<string, unknown>,
			datasetSchema: z.toJSONSchema(seriesDataset) as Record<string, unknown>,
			datasetSchemas: Object.fromEntries(
				DATASET_KINDS.map((kind) => [
					kind,
					z.toJSONSchema(datasetSchemas[kind]) as Record<string, unknown>,
				]),
			),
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
						engines,
					}),
				),
			})),
		),

		transcript: os.study.transcript.handler(({ input }) =>
			readTranscript(input),
		),

		listDatasets: os.study.listDatasets.handler(async ({ input }) => ({
			datasets: (await listDatasets(db, { kind: input.kind })).map(
				toDatasetSummary,
			),
		})),

		setDemand: os.study.setDemand.handler(({ input }) =>
			answer("study.setDemand", async () => {
				const topics = await setDemand(db, tracker, input.topics, now(), cv);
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
					kind: input.kind,
					covers: input.covers,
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
					{ startedBy: context.startedBy, now: now(), timeZone, engines },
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
					{ startedBy: context.startedBy, now: now(), timeZone, engines },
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

		nextSession: os.study.nextSession.handler(({ input }) =>
			answer("study.nextSession", async () => {
				const scope = await scopeOf(input);
				const minutes =
					input.minutes ?? (input.preset === "mock" ? MOCK_MINUTES : 12);
				return toSession(
					nextSession(
						minutes,
						await snapshot(scope.submissionIds),
						available,
						scope,
					),
				);
			}),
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
				answerBlock(db, input, {
					startedBy: context.startedBy,
					now: now(),
					engines,
				}),
			),
		),

		runExercise: os.study.runExercise.handler(({ input, context }) =>
			answer("study.runExercise", () =>
				runExercise(db, input, { startedBy: context.startedBy, engines }),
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

		library: os.study.library.handler(async ({ input }) => {
			const snap = await snapshot();
			const result = library(await entriesOf(snap), input);
			return {
				...result,
				entries: result.entries.map(toEntryView),
				today: dayOf(snap.now, timeZone),
			};
		}),

		star: os.study.star.handler(({ input }) =>
			answer("study.star", async () =>
				star(
					db,
					input,
					new Set((await entriesOf(await snapshot())).map((e) => e.id)),
				),
			),
		),

		setHomeLayout: os.study.setHomeLayout.handler(({ input }) =>
			setLayout(db, input),
		),

		home: os.study.home.handler(async () => {
			const snap = await snapshot();
			const parts = homeParts(snap, await entriesOf(snap));
			const view = home(
				snap,
				await minutesByDay(db, { now: snap.now, timeZone }),
				available,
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
				debriefDue: view.debriefDue.map((d) => ({
					...d,
					at: d.at.toISOString(),
				})),
				highlight: parts.highlight
					? {
							...parts.highlight,
							entry: toEntryView(parts.highlight.entry),
						}
					: null,
				upNext: parts.upNext.map(toEntryView),
				new: { ...parts.new, entries: parts.new.entries.map(toEntryView) },
				hot: parts.hot.map((h) => ({ ...h, entry: toEntryView(h.entry) })),
				starred: parts.starred.map(toEntryView),
				byKind: parts.byKind,
				layout: await getLayout(db),
			};
		}),

		company: os.study.company.handler(({ input }) =>
			answer("study.company", () =>
				companyRoom({ db, tracker, snapshot, available }, input.companyId),
			),
		),

		debrief: os.study.debrief.handler(({ input, context }) =>
			answer("study.debrief", async () => {
				const { debrief, stageId } = await recordDebrief(db, tracker, input, {
					startedBy: context.startedBy,
					now: now(),
					timeZone,
				});
				return debriefOutput(debrief, stageId);
			}),
		),

		updateDebrief: os.study.updateDebrief.handler(({ input, context }) =>
			answer("study.updateDebrief", async () => {
				const { id, ...fields } = input;
				const { debrief, stageId } = await updateDebrief(
					db,
					tracker,
					id,
					fields,
					{ startedBy: context.startedBy, now: now(), timeZone },
				);
				return debriefOutput(debrief, stageId);
			}),
		),

		deleteDebrief: os.study.deleteDebrief.handler(({ input }) =>
			answer("study.deleteDebrief", async () => {
				await deleteDebrief(db, input.id);
				return {};
			}),
		),

		listDebriefs: os.study.listDebriefs.handler(({ input }) =>
			answer("study.listDebriefs", async () => {
				let ids: number[] | undefined;
				if (input.companyId !== undefined)
					ids = (await tracker.ofCompany(input.companyId)).map((s) => s.id);
				if (input.submissionId !== undefined)
					ids = (ids ?? [input.submissionId]).filter(
						(id) => id === input.submissionId,
					);
				const debriefs = await loadDebriefs(
					db,
					ids === undefined ? {} : { submissionIds: ids },
				);
				return { debriefs: await debriefViews(debriefs) };
			}),
		),

		tagQuestion: os.study.tagQuestion.handler(({ input, context }) =>
			answer("study.tagQuestion", async () => ({
				question: await tagQuestion(db, input, {
					startedBy: context.startedBy,
				}),
			})),
		),

		suggestTopics: os.study.suggestTopics.handler(async ({ input }) => ({
			topics: suggestTopics(
				input.text,
				(await listTopicRows(db)).map((t) => ({
					slug: t.slug,
					title: t.title,
					quotes: t.demand.map((d) => d.quote),
				})),
			),
		})),

		pickStories: os.study.pickStories.handler(({ input }) =>
			answer("study.pickStories", async () => {
				const ids = await pickStories(db, stories, input);
				const found = new Map(
					(await stories.stories(ids)).map((s) => [s.id, s]),
				);
				return {
					submissionId: input.submissionId,
					stories: ids.flatMap((id) => {
						const story = found.get(id);
						return story ? [toStoryView(story)] : [];
					}),
				};
			}),
		),

		addProbes: os.study.addProbes.handler(({ input, context }) =>
			answer("study.addProbes", async () => ({
				probes: (
					await addProbes(db, cv, input.probes, {
						startedBy: context.startedBy,
						now: now(),
						timeZone,
					})
				).map((p) => toProbeView(p, new Map())),
			})),
		),

		listProbes: os.study.listProbes.handler(async ({ input }) => {
			const [probes, last] = await Promise.all([
				listProbes(db, cv, input),
				lastPractice(db),
			]);
			return { probes: probes.map((p) => toProbeView(p, last)) };
		}),

		retireProbe: os.study.retireProbe.handler(({ input }) =>
			answer("study.retireProbe", async () => ({
				probe: toProbeView(
					await retireProbe(db, cv, input.id, now()),
					await lastPractice(db),
				),
			})),
		),

		practice: os.study.practice.handler(({ input, context }) =>
			answer("study.practice", () =>
				practice(db, stories, input, {
					startedBy: context.startedBy,
					now: now(),
				}),
			),
		),

		resetProgress: os.study.resetProgress.handler(({ input }) =>
			answer("study.resetProgress", () =>
				resetProgress(db, { topic: input.topic, now: now() }),
			),
		),
	};
}
