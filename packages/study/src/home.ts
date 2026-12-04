// The home screen's data (`study.home`): the nearest interview, what 5, 12
// and 30 minutes would hold, readiness per application, the ranked topics,
// the last 14 days and the counts. A read with no side effects.
import { and, gte, lt, sql } from "drizzle-orm";
import { addDays, dayOf, startOfDay } from "./day.ts";
import type { Db } from "./db.ts";
import { isNew } from "./fsrs.ts";
import { scoreTopics, type TopicScore, topicSubmissions } from "./score.ts";
import {
	type Available,
	dueCards,
	HANDS_ON_KINDS,
	nextSession,
	type Session,
	type SessionInterview,
	sessionInterview,
} from "./session.ts";
import type { Snapshot } from "./snapshot.ts";
import type { RoundKind } from "./tables.ts";
import { studyAttempts, studyReviews } from "./tables.ts";
import { isClosed } from "./tracker.ts";

export const PREVIEW_MINUTES = [5, 12, 30] as const;
export const HISTORY_DAYS = 14;

export type Preview = {
	cards: number;
	/** Video items: clips and playlist parts. */
	clips: number;
	/** Quick checks (choice, numeric, order). */
	checks: number;
	/** Hands-on checks (sql, manifest, shell). */
	handsOn: number;
	drills: number;
	readings: number;
	/** Stories to tell and CV probes to answer (ST6). */
	stories: number;
	probes: number;
	minutes: number;
};

/** "How did the <company> <kind> round go?" (ST6): an interview past, with no debrief since. */
export type DebriefDue = {
	submissionId: number;
	title: string;
	companyName: string;
	kind: RoundKind | null;
	at: Date;
};

export type Readiness = {
	submissionId: number;
	title: string;
	companyName: string;
	/** Mean mastery of its demanded topics, null counted as 0. */
	readiness: number;
	/** Its demanded topic with the lowest mastery. */
	weakest: string;
	interviewAt: Date | null;
};

export type TopicSummary = TopicScore & {
	row: Snapshot["topics"][number]["row"];
	pageVersion: number | null;
	/** Why its stored page no longer passes `checkPage`; empty when it does. */
	pageProblems: Snapshot["topics"][number]["pageProblems"];
	cards: { live: number; new: number; due: number };
};

export type Home = {
	today: string;
	interview: SessionInterview | null;
	previews: Record<(typeof PREVIEW_MINUTES)[number], Preview>;
	readiness: Readiness[];
	topics: TopicSummary[];
	minutesByDay: { day: string; minutes: number }[];
	counts: { topics: number; pages: number; cards: number; due: number };
	/** The earliest due date of the live reviewed cards; null when none was reviewed. */
	nextDueAt: Date | null;
	/** Rounds held with no debrief since, oldest first (ST6). */
	debriefDue: DebriefDue[];
};

/** Each topic with its score and card counts, highest score first. */
export function topicSummaries(snapshot: Snapshot): TopicSummary[] {
	const due = dueCards(snapshot);
	return scoreTopics(snapshot).map((score) => {
		const topic = snapshot.topics.find(
			(t) => t.row.slug === score.slug,
		) as Snapshot["topics"][number];
		return {
			...score,
			row: topic.row,
			pageVersion: topic.page?.version ?? null,
			pageProblems: topic.pageProblems,
			cards: {
				live: topic.cards.length,
				new: topic.cards.filter(isNew).length,
				due: due.filter((c) => c.topicId === topic.row.id).length,
			},
		};
	});
}

/** The topics a submission asks for: its demand, and its debriefs' tags (ST6). */
export function topicsOfSubmission(
	snapshot: Snapshot,
	submissionId: number,
): Snapshot["topics"] {
	return snapshot.topics.filter((t) =>
		topicSubmissions(snapshot, t).some((s) => s.id === submissionId),
	);
}

/** Interviews whose time passed, of open applications, with no debrief held on or after their day. */
export function debriefDue(snapshot: Snapshot): DebriefDue[] {
	return snapshot.interviews
		.filter((i) => i.at.getTime() < snapshot.now.getTime())
		.flatMap((i): DebriefDue[] => {
			const submission = snapshot.submissions.get(i.submissionId);
			if (!submission || isClosed(submission.stage)) return [];
			const day = dayOf(i.at, snapshot.timeZone);
			const debriefed = snapshot.debriefs.some(
				(d) => d.submissionId === i.submissionId && d.heldOn >= day,
			);
			return debriefed
				? []
				: [
						{
							submissionId: submission.id,
							title: submission.title,
							companyName: submission.companyName,
							kind: i.kind,
							at: i.at,
						},
					];
		})
		.sort(
			(a, b) =>
				a.at.getTime() - b.at.getTime() || a.submissionId - b.submissionId,
		);
}

export function readiness(snapshot: Snapshot): Readiness[] {
	const out: Readiness[] = [];
	for (const submission of snapshot.submissions.values()) {
		if (isClosed(submission.stage)) continue;
		const topics = topicsOfSubmission(snapshot, submission.id);
		if (topics.length === 0) continue;
		const weakest = [...topics].sort(
			(a, b) =>
				(a.mastery ?? 0) - (b.mastery ?? 0) ||
				a.row.slug.localeCompare(b.row.slug),
		)[0] as (typeof topics)[number];
		const interview = snapshot.interviews.find(
			(i) =>
				i.submissionId === submission.id &&
				i.at.getTime() >= snapshot.now.getTime(),
		);
		out.push({
			submissionId: submission.id,
			title: submission.title,
			companyName: submission.companyName,
			readiness:
				topics.reduce((sum, t) => sum + (t.mastery ?? 0), 0) / topics.length,
			weakest: weakest.row.slug,
			interviewAt: interview?.at ?? null,
		});
	}
	const at = (r: Readiness) =>
		r.interviewAt?.getTime() ?? Number.POSITIVE_INFINITY;
	return out.sort((a, b) => at(a) - at(b) || a.submissionId - b.submissionId);
}

/** Minutes studied per local day over the last 14 days, oldest first, from reviews and attempts. */
export async function minutesByDay(
	db: Db,
	options: { now: Date; timeZone: string },
): Promise<{ day: string; minutes: number }[]> {
	const today = dayOf(options.now, options.timeZone);
	const days = Array.from({ length: HISTORY_DAYS }, (_, i) =>
		addDays(today, i - HISTORY_DAYS + 1),
	);
	const start = startOfDay(days[0] as string, options.timeZone).toISOString();
	const end = startOfDay(addDays(today, 1), options.timeZone).toISOString();
	const zone = options.timeZone;
	const perDay = async (
		table: typeof studyReviews | typeof studyAttempts,
		at: typeof studyReviews.reviewedAt | typeof studyAttempts.answeredAt,
	) =>
		db
			.select({
				day: sql<string>`to_char(${at} at time zone ${zone}, 'YYYY-MM-DD')`,
				ms: sql<number>`coalesce(sum(${table.durationMs}), 0)::float8`,
			})
			.from(table)
			.where(and(gte(at, new Date(start)), lt(at, new Date(end))))
			.groupBy(sql`1`);
	const rows = [
		...(await perDay(studyReviews, studyReviews.reviewedAt)),
		...(await perDay(studyAttempts, studyAttempts.answeredAt)),
	];
	return days.map((day) => ({
		day,
		minutes:
			Math.round(
				rows
					.filter((r) => r.day === day)
					.reduce((sum, r) => sum + Number(r.ms), 0) / 6000,
			) / 10,
	}));
}

function earliestDue(snapshot: Snapshot): Date | null {
	let earliest: Date | null = null;
	for (const topic of snapshot.topics)
		for (const card of topic.cards)
			if (!isNew(card) && (!earliest || card.due < earliest))
				earliest = card.due;
	return earliest;
}

/** What a session holds, counted by kind. */
export function previewOf(session: Session): Preview {
	const count = (kind: string) =>
		session.items.filter((i) => i.kind === kind).length;
	const handsOn = session.items.filter(
		(i) =>
			i.kind === "check" &&
			(HANDS_ON_KINDS as readonly string[]).includes(i.props.kind),
	).length;
	return {
		cards: count("card"),
		clips: count("clip") + count("playlist"),
		checks: count("check") - handsOn,
		handsOn,
		drills: count("drill"),
		readings: count("reading"),
		stories: count("story"),
		probes: count("probe"),
		minutes: session.plannedMinutes,
	};
}

export function home(
	snapshot: Snapshot,
	history: { day: string; minutes: number }[],
	available: Available = { sql: true },
): Home {
	const previews = Object.fromEntries(
		PREVIEW_MINUTES.map((m) => [
			m,
			previewOf(nextSession(m, snapshot, available)),
		]),
	) as Home["previews"];
	return {
		today: dayOf(snapshot.now, snapshot.timeZone),
		interview: sessionInterview(snapshot),
		previews,
		readiness: readiness(snapshot),
		topics: topicSummaries(snapshot),
		minutesByDay: history,
		counts: {
			topics: snapshot.topics.length,
			pages: snapshot.topics.filter((t) => t.page !== null).length,
			cards: snapshot.topics.reduce((sum, t) => sum + t.cards.length, 0),
			due: dueCards(snapshot).length,
		},
		nextDueAt: earliestDue(snapshot),
		debriefDue: debriefDue(snapshot),
	};
}
