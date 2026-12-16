// The study parts of the company war room (`study.company`, ST6), computed
// from the snapshot for a company's submissions: readiness per role, the
// topics the roles share, what the user was asked, the stories for the next
// round, what a scoped session would hold, and what the night-before sheet
// needs. Only what the data holds: no predicted stage, no guessed field. The
// router adds the company record, its people, the stage rows and the brief.
// See "2. The company page" in docs/designs/study-st6.md.
import type { Debrief } from "./debriefs.ts";
import type { InterviewRow } from "./demand.ts";
import { type Preview, previewOf, topicsOfSubmission } from "./home.ts";
import { orderedBlocks } from "./page-document.ts";
import type { BankStory, CvLine } from "./ports.ts";
import { type LastPractice, practiceKey } from "./practice.ts";
import { debriefsOf, scoreTopics, worstOutcome } from "./score.ts";
import { type Available, nextSession, storyOrder } from "./session.ts";
import type { Snapshot, SnapshotTopic } from "./snapshot.ts";
import { type Outcome, STAGES } from "./tables.ts";
import { isClosed } from "./tracker.ts";

/** The war room's preview of a session scoped to the company. */
export const COMPANY_PREVIEW_MINUTES = 12;
/** At most this many debrief questions come back. */
export const ASKED_MAX = 200;
/** The stories shown for the next round. */
export const STORIES_SHOWN = 3;
/** The weakest topics the night-before sheet lists. */
export const SHEET_TOPICS = 3;

export type ApplicationStudy = {
	submissionId: number;
	/** Mean mastery of its topics (null counted as 0); null when it has no topic yet. */
	readiness: number | null;
	/** Its topic with the lowest mastery; null when it has none. */
	weakest: string | null;
	/** Its topics a debrief of its own marked blanked. */
	blankedTopics: number;
	/** Its topics: its demand, and its debriefs' tags. */
	topics: string[];
	/** The interview row, if any (past or to come). */
	interview: InterviewRow | null;
	/** Its debriefs, newest round first. */
	debriefs: Debrief[];
	/** The 3 weakest of its topics (debrief blanked, then shaky, then mastery), with their pages' Summary lines. */
	weakTopics: {
		slug: string;
		title: string;
		mastery: number | null;
		summary: string[];
	}[];
};

export type SharedTopic = {
	slug: string;
	title: string;
	/** How many of the company's open applications ask for it (demand or a debrief's tag). */
	count: number;
	/** The company's open applications. */
	of: number;
	mastery: number | null;
	/** The worst outcome of the topic in this company's debriefs; null when never asked here. */
	asked: Outcome | null;
	/** Each open role's line that asks for it. */
	quotes: { submissionId: number; quote: string }[];
};

export type AskedQuestion = {
	questionId: number;
	debriefId: number;
	submissionId: number;
	kind: Debrief["kind"];
	heldOn: string;
	text: string;
	outcome: Outcome;
	/** Null when untagged. */
	topic: string | null;
};

export type CompanyStudy = {
	applications: ApplicationStudy[];
	/** The application the page opens on: the nearest interview, then the most advanced stage, then the lowest ID; null when none. */
	focus: number | null;
	shared: SharedTopic[];
	asked: AskedQuestion[];
	/** Reviewed stories for the focus's next round: its picks, else the fallback ranking. */
	stories: { story: BankStory; picked: boolean }[];
	/** What a 12-minute session scoped to the company would hold. */
	preview: Preview;
	/** Probes whose last answer was blanked or shaky, for the sheet. */
	shakyProbes: {
		probeId: number;
		question: string;
		cvItem: Pick<CvLine, "id" | "slug" | "title" | "text">;
		last: LastPractice;
	}[];
};

const rankOf = (outcome: Outcome | null) =>
	outcome === "blanked" ? 0 : outcome === "shaky" ? 1 : 2;

/** The Summary lines of a topic's page; none when it has no page or no Summary. */
function summaryLines(topic: SnapshotTopic): string[] {
	if (!topic.page) return [];
	for (const [, block] of orderedBlocks(topic.page.document))
		if (block.type === "Summary") return [...block.props.lines];
	return [];
}

export function companyView(
	snapshot: Snapshot,
	submissionIds: readonly number[],
	available: Available = { sql: true },
): CompanyStudy {
	const ids = new Set(submissionIds);
	const tracked = submissionIds.flatMap((id) => {
		const s = snapshot.submissions.get(id);
		return s ? [s] : [];
	});
	const open = tracked.filter((s) => !isClosed(s.stage));
	const interviewOf = (id: number) =>
		snapshot.interviews.find((i) => i.submissionId === id) ?? null;

	const applications = submissionIds.map((id): ApplicationStudy => {
		const topics = topicsOfSubmission(snapshot, id);
		const own = (t: SnapshotTopic) =>
			worstOutcome(
				debriefsOf(snapshot, t.row.id)
					.filter((d) => d.debrief.submissionId === id)
					.map((d) => d.outcome),
			);
		const byMastery = [...topics].sort(
			(a, b) =>
				(a.mastery ?? 0) - (b.mastery ?? 0) ||
				a.row.slug.localeCompare(b.row.slug),
		);
		const weak = [...topics]
			.sort(
				(a, b) =>
					rankOf(own(a)) - rankOf(own(b)) ||
					(a.mastery ?? 0) - (b.mastery ?? 0) ||
					a.row.slug.localeCompare(b.row.slug),
			)
			.slice(0, SHEET_TOPICS);
		return {
			submissionId: id,
			readiness: topics.length
				? topics.reduce((sum, t) => sum + (t.mastery ?? 0), 0) / topics.length
				: null,
			weakest: byMastery[0]?.row.slug ?? null,
			blankedTopics: topics.filter((t) => own(t) === "blanked").length,
			topics: topics.map((t) => t.row.slug),
			interview: interviewOf(id),
			debriefs: snapshot.debriefs.filter((d) => d.submissionId === id),
			weakTopics: weak.map((t) => ({
				slug: t.row.slug,
				title: t.row.title,
				mastery: t.mastery,
				summary: summaryLines(t),
			})),
		};
	});

	const now = snapshot.now.getTime();
	const nextAt = (id: number) => {
		const at = interviewOf(id)?.at.getTime();
		return at !== undefined && at >= now ? at : Number.POSITIVE_INFINITY;
	};
	const stageRank = (id: number) => {
		const stage = snapshot.submissions.get(id)?.stage;
		return stage && !isClosed(stage) ? STAGES.indexOf(stage) : -1;
	};
	const focus =
		[...submissionIds].sort(
			(a, b) => nextAt(a) - nextAt(b) || stageRank(b) - stageRank(a) || a - b,
		)[0] ?? null;

	const scores = new Map(scoreTopics(snapshot).map((s) => [s.slug, s.score]));
	const openIds = new Set(open.map((s) => s.id));
	const shared = snapshot.topics
		.flatMap((topic): (SharedTopic & { score: number })[] => {
			const asking = open.filter((s) =>
				topicsOfSubmission(snapshot, s.id).includes(topic),
			);
			if (asking.length === 0) return [];
			return [
				{
					slug: topic.row.slug,
					title: topic.row.title,
					count: asking.length,
					of: open.length,
					mastery: topic.mastery,
					asked: worstOutcome(
						debriefsOf(snapshot, topic.row.id)
							.filter((d) => ids.has(d.debrief.submissionId))
							.map((d) => d.outcome),
					),
					quotes: topic.row.demand.filter((d) => openIds.has(d.submissionId)),
					score: scores.get(topic.row.slug) ?? 0,
				},
			];
		})
		.sort(
			(a, b) =>
				b.count - a.count || b.score - a.score || a.slug.localeCompare(b.slug),
		)
		.map(({ score: _, ...t }) => t);

	const asked = snapshot.debriefs
		.filter((d) => ids.has(d.submissionId))
		.flatMap((d) =>
			d.questions.map(
				(q): AskedQuestion => ({
					questionId: q.id,
					debriefId: d.id,
					submissionId: d.submissionId,
					kind: d.kind,
					heldOn: d.heldOn,
					text: q.text,
					outcome: q.outcome,
					topic: q.topic,
				}),
			),
		)
		.slice(0, ASKED_MAX);

	const focusInterview = focus !== null ? interviewOf(focus) : null;
	const focusSubmission =
		focus !== null ? snapshot.submissions.get(focus) : undefined;
	const stories = storyOrder(
		snapshot,
		focusInterview && focusSubmission
			? { ...focusInterview, submission: focusSubmission }
			: null,
		false,
	).slice(0, STORIES_SHOWN);

	const preview = previewOf(
		nextSession(COMPANY_PREVIEW_MINUTES, snapshot, available, {
			submissionIds,
			// No application: an empty preview, not the unscoped session's.
			scoped: true,
		}),
	);

	const shakyProbes = snapshot.probes.flatMap((p) => {
		const last = snapshot.practice.get(practiceKey("probe", p.id));
		if (!p.item || p.stale || !last || last.outcome === "nailed") return [];
		return [
			{
				probeId: p.id,
				question: p.question,
				cvItem: {
					id: p.item.id,
					slug: p.item.slug,
					title: p.item.title,
					text: p.item.text,
				},
				last,
			},
		];
	});

	return {
		applications,
		focus,
		shared,
		asked,
		stories,
		preview,
		shakyProbes,
	};
}
