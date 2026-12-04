// `study.company` (ST6): the company war room. This handler reads the
// company, its people, its linked submissions, their real stage rows and
// notes; `companyView` in `@exporter/study` computes the study parts for
// those submissions from the snapshot. Nothing is predicted and nothing is
// filled in when the data is missing. See "2. The company page" in
// docs/designs/study-st6.md.
import { companyNameKey, getCompany, listPeople } from "@exporter/companies";
import type { StudyCompany } from "@exporter/contract";
import {
	type Available,
	companyView,
	type Snapshot,
	StudyNotFound,
	type Tracker,
} from "@exporter/study";
import { submissionStages, submissions } from "@exporter/submissions";
import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { toCompany, toPerson } from "./companies.ts";
import { toDebriefView, toStoryView } from "./study.ts";
import { toStageRow } from "./submissions.ts";

/** The heading the company-brief agent writes its section under. */
export const BRIEF_HEADING = "== Company brief (agent) ==";
/** The brief's section labels, in the agent's order (agents/company-brief.yaml). */
const BRIEF_SECTIONS = [
	"Where it stands",
	"The role",
	"The company",
	"The people",
	"Questions to expect",
	"Questions to ask them",
	"Asked in earlier rounds",
	"Gaps",
];
/** At most this many linked applications are listed. */
export const APPLICATIONS_MAX = 50;

/** The label a line opens, when it opens one of the brief's sections ("- The role:", "Gaps"). */
function sectionLabel(line: string): string | null {
	const bare = line.replace(/^[\s\-*#•]+/, "").toLowerCase();
	return (
		BRIEF_SECTIONS.find((label) => {
			const lower = label.toLowerCase();
			return bare === lower || bare.startsWith(`${lower}:`);
		}) ?? null
	);
}

/**
 * The company-brief agent's section of a note: from its heading line to the
 * next `== ` heading or the end (the last such section when there are two),
 * and within it the "Questions to ask them" part. Null when there is none.
 */
export function extractBrief(
	note: string | null,
): { text: string; questionsToAsk: string | null } | null {
	if (!note) return null;
	const lines = note.split(/\r?\n/);
	const start = lines.findLastIndex((l) => l.trim() === BRIEF_HEADING);
	if (start < 0) return null;
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++)
		if ((lines[i] as string).trim().startsWith("== ")) {
			end = i;
			break;
		}
	const body = lines.slice(start + 1, end);
	const text = body.join("\n").trim();
	if (!text) return null;
	const from = body.findIndex(
		(l) => sectionLabel(l) === "Questions to ask them",
	);
	let questionsToAsk: string | null = null;
	if (from >= 0) {
		const rest = body.slice(from + 1);
		const stop = rest.findIndex((l) => sectionLabel(l) !== null);
		const head = (body[from] as string).replace(/^[^:]*:?/, "").trim();
		const part = [head, ...(stop < 0 ? rest : rest.slice(0, stop))]
			.join("\n")
			.trim();
		questionsToAsk = part || null;
	}
	return { text, questionsToAsk };
}

export type CompanyRoomDeps = {
	db: PostgresJsDatabase;
	tracker: Tracker;
	snapshot: (submissionIds?: readonly number[]) => Promise<Snapshot>;
	available: Available;
};

const keyOf = (name: string): string | null => {
	try {
		return companyNameKey(name);
	} catch {
		return null;
	}
};

export async function companyRoom(
	{ db, snapshot, available }: CompanyRoomDeps,
	companyId: number,
): Promise<StudyCompany> {
	const company = await getCompany(db, companyId);
	if (!company) throw new StudyNotFound(`No company with ID ${companyId}`);
	const [people, linked, [total]] = await Promise.all([
		listPeople(db, companyId),
		db
			.select({
				id: submissions.id,
				title: submissions.title,
				companyName: submissions.companyName,
				postingId: submissions.postingId,
				note: submissions.note,
			})
			.from(submissions)
			.where(eq(submissions.companyId, companyId))
			.orderBy(asc(submissions.id))
			.limit(APPLICATIONS_MAX),
		db
			.select({ n: count() })
			.from(submissions)
			.where(eq(submissions.companyId, companyId)),
	]);
	const ids = linked.map((s) => s.id);
	const stages = ids.length
		? await db
				.select({
					id: submissionStages.id,
					submissionId: submissionStages.submissionId,
					stage: submissionStages.stage,
					enteredAt: submissionStages.enteredAt,
					outcome: submissionStages.outcome,
					note: submissionStages.note,
					personId: submissionStages.personId,
					setBy: submissionStages.setBy,
				})
				.from(submissionStages)
				.where(inArray(submissionStages.submissionId, ids))
				.orderBy(asc(submissionStages.enteredAt), asc(submissionStages.id))
		: [];
	// With no linked application: the unlinked ones of the same name key.
	const candidates =
		ids.length === 0
			? (
					await db
						.select({
							submissionId: submissions.id,
							title: submissions.title,
							companyName: submissions.companyName,
						})
						.from(submissions)
						.where(and(isNull(submissions.companyId)))
						.orderBy(asc(submissions.id))
				).filter((s) => keyOf(s.companyName) === company.nameKey)
			: [];

	const snap = await snapshot(ids);
	const view = companyView(snap, ids, available);
	const studyOf = new Map(view.applications.map((a) => [a.submissionId, a]));
	const storyById = new Map(snap.stories.map((s) => [s.id, s]));
	const debriefSubmissions = snap.submissions;

	return {
		company: toCompany(company),
		applications: linked.map((s) => {
			const study = studyOf.get(s.id);
			const own = stages
				.filter((r) => r.submissionId === s.id)
				.map(({ submissionId: _, ...row }) => toStageRow(row));
			const interview = study?.interview ?? null;
			return {
				submissionId: s.id,
				title: s.title,
				companyName: s.companyName,
				postingId: s.postingId,
				// The newest row, as the tracker orders them; null when there is none.
				stage:
					[...own].sort(
						(a, b) => b.enteredAt.localeCompare(a.enteredAt) || b.id - a.id,
					)[0]?.stage ?? null,
				stages: own,
				interview: interview
					? {
							at: interview.at.toISOString(),
							kind: interview.kind,
							covers: interview.covers,
							stageId: interview.stageId,
							setBy: interview.setBy,
							// Only reviewed stories: a draft is never in the snapshot.
							stories: (snap.picks.get(interview.id) ?? []).flatMap((id) => {
								const story = storyById.get(id);
								return story ? [toStoryView(story)] : [];
							}),
						}
					: null,
				debriefs: (study?.debriefs ?? []).map((d) =>
					toDebriefView(d, debriefSubmissions.get(d.submissionId)),
				),
				readiness: study?.readiness ?? null,
				weakest: study?.weakest ?? null,
				blankedTopics: study?.blankedTopics ?? 0,
				topics: study?.topics ?? [],
				weakTopics: study?.weakTopics ?? [],
				brief: extractBrief(s.note),
			};
		}),
		totalApplications: total?.n ?? 0,
		candidates,
		focus: view.focus,
		shared: view.shared,
		noPosting: linked
			.filter((s) => s.postingId === null)
			.map((s) => ({ submissionId: s.id, title: s.title })),
		asked: view.asked,
		stories: view.stories.map((s) => ({
			picked: s.picked,
			story: toStoryView(s.story),
		})),
		preview: view.preview,
		shakyProbes: view.shakyProbes.map((p) => ({
			...p,
			last: { outcome: p.last.outcome, at: p.last.at.toISOString() },
		})),
		people: people.map(toPerson),
	};
}
