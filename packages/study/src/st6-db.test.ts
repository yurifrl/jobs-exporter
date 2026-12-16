// ST6 writes against Postgres: debriefs and their gates, tagging, the
// `debrief:` ref on a page, probes, CV evidence in setDemand, practice,
// picks, and what loadSnapshot reads through the ports. See sections 4 to 8
// of docs/designs/study-st6.md.
import { describe, expect, test } from "vitest";
import {
	type DebriefInput,
	deleteDebrief,
	loadDebriefs,
	recordDebrief,
	tagQuestion,
	updateDebrief,
} from "./debriefs.ts";
import {
	listInterviews,
	setDemand,
	setInterview,
	topicBySlug,
} from "./demand.ts";
import { getPage, putPage } from "./pages.ts";
import type { BankStory, CvLibrary, CvLine, StoryBank } from "./ports.ts";
import { interviewPicks, pickStories, practice } from "./practice.ts";
import {
	addProbes,
	listProbes,
	type ProbeInput,
	retireProbe,
} from "./probes.ts";
import { StudyNotFound, StudyRefusal } from "./refusal.ts";
import { loadSnapshot } from "./snapshot.ts";
import type { StartedBy } from "./tables.ts";
import {
	databaseUrl,
	fakeTracker,
	seedFixtures,
	TZ,
	useDatabase,
} from "./testdb.ts";
import { cvLine, story } from "./testsnapshot.ts";
import type { TrackedSubmission } from "./tracker.ts";

const NOW = new Date("2026-12-02T15:00:00Z");
const T = "k8s-networking";

async function failure(promise: Promise<unknown>): Promise<unknown> {
	return promise.then(
		() => undefined,
		(e: unknown) => e,
	);
}

/** The refusal's codes, after checking its reason. */
async function codesOf(
	promise: Promise<unknown>,
	reason: string,
): Promise<string[]> {
	const error = await failure(promise);
	expect(error).toBeInstanceOf(StudyRefusal);
	expect((error as StudyRefusal).reason).toBe(reason);
	return (error as StudyRefusal).problems.map((p) => p.code);
}

function submissions(): TrackedSubmission[] {
	const s = (
		id: number,
		stage: TrackedSubmission["stage"],
		companyId: number | null = null,
	): TrackedSubmission => ({
		id,
		title: "SRE",
		companyName: id === 1 ? "Acme Bank" : `Company ${id}`,
		companyId,
		stage,
		stageIds: [id * 10],
		stages: [stage],
		createdAt: new Date("2026-11-25T12:00:00Z"),
		enteredAt: [new Date("2026-11-25T12:00:00Z")],
	});
	return [
		s(1, "saved", 7),
		s(2, "interviewing", 7),
		s(3, "saved"),
		s(4, "saved"),
	];
}

const page = { startedBy: "page" as StartedBy, now: NOW, timeZone: TZ };
const as = (startedBy: StartedBy) => ({ ...page, startedBy });

function input(over: Partial<DebriefInput> = {}): DebriefInput {
	return {
		submissionId: 1,
		heldOn: "2026-12-01",
		kind: "technical",
		advanceStage: false,
		questions: [{ text: "How does kube-proxy work?", outcome: "blanked" }],
		...over,
	};
}

/** A CV library over a mutable list of lines. */
function cvOf(lines: CvLine[]): CvLibrary & { lines: CvLine[] } {
	return {
		lines,
		async items(ids) {
			return this.lines.filter((l) => ids.includes(l.id));
		},
	};
}

/** A story bank over a fixed list, reviewed or not. */
function bankOf(list: BankStory[]): StoryBank {
	return {
		async stories(ids) {
			return list.filter((s) => ids.includes(s.id));
		},
		async reviewed() {
			return list.filter((s) => s.reviewed);
		},
	};
}

const points = ["before and after", "over what period"];
const probeOn = (
	cvItemId: number,
	question = `Q on ${cvItemId}`,
): ProbeInput => ({
	cvItemId,
	question,
	points,
});

describe.skipIf(!databaseUrl)("ST6 (Postgres)", () => {
	const state = useDatabase();

	async function topics(tracker = fakeTracker(submissions())) {
		await setDemand(
			state.db,
			tracker,
			[
				{ slug: T, title: "Kubernetes networking", demand: [] },
				{ slug: "sql-indexes", title: "SQL indexes", demand: [] },
			],
			NOW,
		);
		return tracker;
	}

	describe("recordDebrief", () => {
		test("one refusal lists every problem together (rule: all gates in one debrief_refused)", async () => {
			const tracker = await topics();
			expect(
				await codesOf(
					recordDebrief(
						state.db,
						tracker,
						input({
							submissionId: 99,
							heldOn: "2026-12-03",
							questions: [
								{ text: "Same  question", topic: "nope", outcome: "shaky" },
								{ text: "same question", outcome: "nailed" },
							],
						}),
						page,
					),
					"debrief_refused",
				),
			).toEqual([
				"submission_unknown",
				"date_in_future",
				"topic_unknown",
				"duplicate_question",
			]);
			expect(
				await codesOf(
					recordDebrief(state.db, tracker, input({ stageId: 999 }), page),
					"debrief_refused",
				),
			).toEqual(["stage_unknown"]);
			expect(await loadDebriefs(state.db)).toEqual([]);
			// Today in São Paulo is not in the future.
			await recordDebrief(
				state.db,
				tracker,
				input({ heldOn: "2026-12-02" }),
				page,
			);
		});

		test("advanceStage at saved adds interviewing dated heldOn and the debrief points at it (rule: impliedStage, stageBefore)", async () => {
			const tracker = await topics();
			const { debrief, stageId } = await recordDebrief(
				state.db,
				tracker,
				input({ advanceStage: true }),
				page,
			);
			expect(tracker.added).toEqual([
				{
					submissionId: 1,
					stage: "interviewing",
					date: "2026-12-01",
					id: 1000,
				},
			]);
			expect(stageId).toBe(1000);
			expect(debrief.stageId).toBe(1000);
		});

		test("a recruiter screen adds screening; already interviewing or advanceStage false adds nothing", async () => {
			const tracker = await topics();
			await recordDebrief(
				state.db,
				tracker,
				input({
					submissionId: 3,
					kind: "recruiter_screen",
					advanceStage: true,
				}),
				page,
			);
			const none = await recordDebrief(
				state.db,
				tracker,
				input({ submissionId: 2, advanceStage: true }),
				page,
			);
			await recordDebrief(
				state.db,
				tracker,
				input({ submissionId: 4, advanceStage: false }),
				page,
			);
			expect(tracker.added.map((a) => [a.submissionId, a.stage])).toEqual([
				[3, "screening"],
			]);
			expect(none.stageId).toBeNull();
			expect(none.debrief.stageId).toBeNull();
		});

		test("a debrief held on or after a past interview's day ends that row; a future row stays (rule: the round is over)", async () => {
			const tracker = await topics();
			const set = (submissionId: number, at: Date) =>
				setInterview(state.db, tracker, {
					submissionId,
					at,
					setBy: "cli",
					now: NOW,
				});
			await set(1, new Date("2026-12-01T13:00:00Z"));
			await set(2, new Date("2026-12-05T13:00:00Z"));
			await set(3, new Date("2026-12-01T13:00:00Z"));
			await recordDebrief(state.db, tracker, input({ submissionId: 1 }), page);
			await recordDebrief(state.db, tracker, input({ submissionId: 2 }), page);
			// Held the day before the row's day: the row stays.
			await recordDebrief(
				state.db,
				tracker,
				input({ submissionId: 3, heldOn: "2026-11-30" }),
				page,
			);
			expect(
				(await listInterviews(state.db)).map((i) => i.submissionId).sort(),
			).toEqual([2, 3]);
		});
	});

	test("updateDebrief replaces questions whole; deleteDebrief and unknown IDs throw StudyNotFound", async () => {
		const tracker = await topics();
		const { debrief } = await recordDebrief(
			state.db,
			tracker,
			input({
				questions: [
					{ text: "One", topic: T, outcome: "blanked" },
					{ text: "Two", outcome: "nailed" },
				],
			}),
			page,
		);
		const updated = await updateDebrief(
			state.db,
			tracker,
			debrief.id,
			input({ questions: [{ text: "Three", outcome: "shaky" }] }),
			page,
		);
		expect(
			updated.debrief.questions.map((q) => [q.text, q.topic, q.outcome]),
		).toEqual([["Three", null, "shaky"]]);
		expect(
			await failure(updateDebrief(state.db, tracker, 999, input(), page)),
		).toBeInstanceOf(StudyNotFound);
		await deleteDebrief(state.db, debrief.id);
		expect(await loadDebriefs(state.db)).toEqual([]);
		expect(await failure(deleteDebrief(state.db, debrief.id))).toBeInstanceOf(
			StudyNotFound,
		);
	});

	test("updateDebrief edits questions in place: an MCP tag and the question IDs survive the owner editing another question; a removed tail question goes", async () => {
		const tracker = await topics();
		const { debrief } = await recordDebrief(
			state.db,
			tracker,
			input({
				questions: [
					{ text: "One", outcome: "blanked" },
					{ text: "Two", outcome: "nailed" },
					{ text: "Three", outcome: "shaky" },
				],
			}),
			page,
		);
		const [one, two] = debrief.questions;
		await tagQuestion(
			state.db,
			{ questionId: two?.id as number, topic: T },
			{ startedBy: "mcp" },
		);
		const updated = await updateDebrief(
			state.db,
			tracker,
			debrief.id,
			input({
				questions: [
					{ text: "One, reworded", outcome: "blanked" },
					{ text: "Two", topic: T, outcome: "nailed" },
				],
			}),
			page,
		);
		expect(
			updated.debrief.questions.map((q) => [q.id, q.text, q.topic, q.taggedBy]),
		).toEqual([
			[one?.id, "One, reworded", null, null],
			[two?.id, "Two", T, "mcp"],
		]);
		const retagged = await updateDebrief(
			state.db,
			tracker,
			debrief.id,
			input({
				questions: [
					{ text: "One, reworded", topic: T, outcome: "blanked" },
					{ text: "Two", topic: "sql-indexes", outcome: "nailed" },
				],
			}),
			page,
		);
		expect(
			retagged.debrief.questions.map((q) => [q.id, q.topic, q.taggedBy]),
		).toEqual([
			[one?.id, T, "page"],
			[two?.id, "sql-indexes", "page"],
		]);
	});

	test("tagQuestion: an AI caller tags only an untagged question; the page may retag (rule: already_tagged)", async () => {
		const tracker = await topics();
		const { debrief } = await recordDebrief(state.db, tracker, input(), page);
		const questionId = debrief.questions[0]?.id as number;
		const tagged = await tagQuestion(
			state.db,
			{ questionId, topic: T },
			{ startedBy: "mcp" },
		);
		expect(tagged).toMatchObject({ topic: T, taggedBy: "mcp" });
		expect(
			await codesOf(
				tagQuestion(
					state.db,
					{ questionId, topic: "sql-indexes" },
					{ startedBy: "mcp" },
				),
				"question_refused",
			),
		).toEqual(["already_tagged"]);
		const [after] = (await loadDebriefs(state.db))[0]?.questions ?? [];
		expect(after).toMatchObject({
			topic: T,
			text: "How does kube-proxy work?",
			outcome: "blanked",
		});
		await tagQuestion(
			state.db,
			{ questionId, topic: "sql-indexes" },
			{ startedBy: "page" },
		);
		expect((await loadDebriefs(state.db))[0]?.questions[0]).toMatchObject({
			topic: "sql-indexes",
			taggedBy: "page",
		});
		expect(
			await codesOf(
				tagQuestion(
					state.db,
					{ questionId, topic: "nope" },
					{ startedBy: "page" },
				),
				"question_refused",
			),
		).toEqual(["topic_unknown"]);
		expect(
			await failure(
				tagQuestion(
					state.db,
					{ questionId: 999, topic: T },
					{ startedBy: "page" },
				),
			),
		).toBeInstanceOf(StudyNotFound);
	});

	describe("the debrief: ref on a page", () => {
		async function seeded() {
			const tracker = fakeTracker(submissions());
			const { document } = await seedFixtures(state.db, tracker, NOW);
			const put = (ref: string) => {
				const d = structuredClone(document);
				const summary = d.elements.summary;
				if (summary?.type !== "Summary") throw new Error("no summary");
				summary.props.why = { kind: "debrief", ref };
				return putPage(state.db, tracker, { topic: T, document: d }, page);
			};
			const debriefOf = async (topic: string) =>
				(
					await recordDebrief(
						state.db,
						tracker,
						input({
							questions: [
								{ text: `About ${topic}`, topic, outcome: "blanked" },
							],
						}),
						page,
					)
				).debrief;
			return { tracker, put, debriefOf };
		}

		test("accepted when the debrief tags the page's topic, and its chip shows (rule: resolves for debrief)", async () => {
			const { tracker, put, debriefOf } = await seeded();
			const debrief = await debriefOf(T);
			await put(`debrief:${debrief.id}/topic:${T}`);
			const stored = await getPage(
				state.db,
				tracker,
				{ topic: T },
				{ now: NOW, timeZone: TZ },
			);
			expect(stored.version).toBe(2);
			expect(stored.why.summary).toEqual({
				kind: "debrief",
				text: "asked in your Acme Bank technical round on 1 Dec · blanked",
			});
			// The ref goes stale when the debrief is deleted: no chip.
			await deleteDebrief(state.db, debrief.id);
			const after = await getPage(
				state.db,
				tracker,
				{ topic: T },
				{ now: NOW, timeZone: TZ },
			);
			expect(after.why.summary).toBeUndefined();
		});

		test("ref_unresolved when the debrief tags no question with the topic; ref_topic_mismatch for another topic", async () => {
			const { put, debriefOf } = await seeded();
			const other = await debriefOf("sql-indexes");
			expect(
				await codesOf(put(`debrief:${other.id}/topic:${T}`), "page_refused"),
			).toEqual(["ref_unresolved"]);
			expect(
				await codesOf(put(`debrief:999/topic:${T}`), "page_refused"),
			).toEqual(["ref_unresolved"]);
			expect(
				await codesOf(
					put(`debrief:${other.id}/topic:sql-indexes`),
					"page_refused",
				),
			).toContain("ref_topic_mismatch");
		});
	});

	describe("probes", () => {
		const lines = () => [
			cvLine(1),
			cvLine(2, { kind: "skill" }),
			cvLine(3, { kind: "header" }),
			cvLine(4, { contentBy: "claude" }),
			cvLine(5, { picked: false }),
			cvLine(6),
			cvLine(7),
			cvLine(8, { kind: "experience" }),
		];

		test("each gate's code, all or nothing (rule: addProbes gates)", async () => {
			const cv = cvOf(lines());
			expect(
				await codesOf(
					addProbes(
						state.db,
						cv,
						[
							probeOn(1),
							probeOn(99),
							probeOn(2),
							probeOn(3),
							probeOn(4),
							probeOn(5),
						],
						as("cli"),
					),
					"probes_refused",
				),
			).toEqual([
				"cv_item_unknown",
				"cv_item_kind",
				"cv_item_kind",
				"cv_item_not_yours",
				"cv_item_unused",
			]);
			// The good probe of that batch was not stored.
			expect(await listProbes(state.db, cv, { stale: "all" })).toEqual([]);
			// An experience is a kind a probe asks about.
			await addProbes(state.db, cv, [probeOn(8)], as("cli"));
		});

		test("probe_item_full and duplicate_probe", async () => {
			const cv = cvOf(lines());
			await addProbes(
				state.db,
				cv,
				[1, 2, 3, 4, 5].map((n) => probeOn(1, `How did you measure it ${n}?`)),
				as("cli"),
			);
			expect(
				await codesOf(
					addProbes(state.db, cv, [probeOn(1, "A sixth?")], as("cli")),
					"probes_refused",
				),
			).toEqual(["probe_item_full"]);
			expect(
				await codesOf(
					addProbes(
						state.db,
						cv,
						[probeOn(6, "  HOW did you   measure it 1? ")].map((p) => ({
							...p,
							cvItemId: 1,
						})),
						as("cli"),
					),
					"probes_refused",
				),
			).toContain("duplicate_probe");
			expect(
				await codesOf(
					addProbes(
						state.db,
						cv,
						[probeOn(6, "Why that tool?"), probeOn(6, "why that  TOOL?")],
						as("cli"),
					),
					"probes_refused",
				),
			).toEqual(["duplicate_probe"]);
		});

		test("probe_cap: an AI caller's 16th today; the CLI is not capped", async () => {
			const cv = cvOf(lines());
			for (const item of [1, 6, 7])
				await addProbes(
					state.db,
					cv,
					[1, 2, 3, 4, 5].map((n) => probeOn(item, `Q${n}`)),
					as("mcp"),
				);
			expect(
				await codesOf(
					addProbes(state.db, cv, [probeOn(8, "One more")], as("mcp")),
					"probes_refused",
				),
			).toEqual(["probe_cap"]);
			await addProbes(state.db, cv, [probeOn(8, "One more")], as("cli"));
			expect(await listProbes(state.db, cv, { stale: "all" })).toHaveLength(16);
		});

		test("probe_cap: retiring an AI caller's probes frees nothing that day", async () => {
			const cv = cvOf(lines());
			for (const item of [1, 6, 7]) {
				const added = await addProbes(
					state.db,
					cv,
					[1, 2, 3, 4, 5].map((n) => probeOn(item, `Q${n}`)),
					as("mcp"),
				);
				for (const p of added) await retireProbe(state.db, cv, p.id, NOW);
			}
			expect(
				await codesOf(
					addProbes(state.db, cv, [probeOn(8, "One more")], as("mcp")),
					"probes_refused",
				),
			).toEqual(["probe_cap"]);
		});

		test("retireProbe, then already_retired; a probe goes stale when its line changes (rule: stale)", async () => {
			const cv = cvOf(lines());
			const [first, second] = await addProbes(
				state.db,
				cv,
				[probeOn(1, "A?"), probeOn(6, "B?")],
				as("cli"),
			);
			await retireProbe(state.db, cv, first?.id as number, NOW);
			expect(
				await codesOf(
					retireProbe(state.db, cv, first?.id as number, NOW),
					"probes_refused",
				),
			).toEqual(["already_retired"]);
			expect(await listProbes(state.db, cv, { stale: "yes" })).toEqual([]);
			cv.lines = cv.lines.map((l) =>
				l.id === 6 ? { ...l, text: "Cut costs by 60%" } : l,
			);
			const stale = await listProbes(state.db, cv, { stale: "yes" });
			expect(stale.map((p) => p.id)).toEqual([second?.id]);
			expect(await listProbes(state.db, cv, { stale: "no" })).toEqual([]);
		});
	});

	test("setDemand with cv: the gates, a good entry stored, cv left out keeps it (rule: evidence gate)", async () => {
		const tracker = fakeTracker(submissions());
		const cv = cvOf([
			cvLine(1, { text: "Cut  costs by 37%" }),
			cvLine(4, { contentBy: "claude" }),
			cvLine(5, { text: "Ran the on-call rota", picked: false }),
		]);
		const demand = (entries?: { cvItemId: number; quote: string }[]) =>
			setDemand(
				state.db,
				tracker,
				[
					{
						slug: T,
						title: "Kubernetes networking",
						demand: [],
						...(entries ? { cv: entries } : {}),
					},
				],
				NOW,
				cv,
			);
		expect(
			await codesOf(
				demand([
					{ cvItemId: 99, quote: "x" },
					{ cvItemId: 4, quote: "Cut costs" },
					{ cvItemId: 1, quote: "Cut costs by 40%" },
					{ cvItemId: 5, quote: "Ran the on-call rota" },
				]),
				"demand_refused",
			),
		).toEqual([
			"cv_item_unknown",
			"cv_item_not_yours",
			"cv_quote_mismatch",
			"cv_item_unused",
		]);
		await demand([{ cvItemId: 1, quote: "costs by 37%" }]);
		expect((await topicBySlug(state.db, T))?.cvEvidence).toEqual([
			{ cvItemId: 1, quote: "costs by 37%" },
		]);
		await demand();
		expect((await topicBySlug(state.db, T))?.cvEvidence).toEqual([
			{ cvItemId: 1, quote: "costs by 37%" },
		]);
	});

	describe("practice", () => {
		const bank = bankOf([story(1), { ...story(2), reviewed: false }]);
		const session = "6f1c2a7e-8a43-4c5e-9d3b-2f0a1b2c3d4e";

		test("an AI caller is answered and nothing is stored; the page records once per session (rule: ATTENDED records)", async () => {
			const telling = {
				storyId: 1,
				outcome: "shaky" as const,
				covered: [0, 2],
			};
			expect(
				await practice(state.db, bank, telling, { startedBy: "mcp", now: NOW }),
			).toEqual({ recorded: false, practiceId: null });
			expect(await state.client`select id from study_practice`).toHaveLength(0);
			const first = await practice(
				state.db,
				bank,
				{ ...telling, session },
				{ startedBy: "page", now: NOW },
			);
			const again = await practice(
				state.db,
				bank,
				{ ...telling, session },
				{ startedBy: "page", now: NOW },
			);
			expect(first.recorded).toBe(true);
			expect(again).toEqual(first);
			expect(await state.client`select id from study_practice`).toHaveLength(1);
		});

		test("story_unreviewed for a draft; point_unknown for an index past the points", async () => {
			expect(
				await codesOf(
					practice(
						state.db,
						bank,
						{ storyId: 2, outcome: "nailed", covered: [] },
						{ startedBy: "page", now: NOW },
					),
					"practice_refused",
				),
			).toEqual(["story_unreviewed"]);
			expect(
				await codesOf(
					practice(
						state.db,
						bank,
						{ storyId: 1, outcome: "nailed", covered: [0, 4] },
						{ startedBy: "page", now: NOW },
					),
					"practice_refused",
				),
			).toEqual(["point_unknown"]);
			const cv = cvOf([cvLine(1)]);
			const [p] = await addProbes(state.db, cv, [probeOn(1)], as("cli"));
			expect(
				await codesOf(
					practice(
						state.db,
						bank,
						{ probeId: p?.id as number, outcome: "nailed", covered: [2] },
						{ startedBy: "page", now: NOW },
					),
					"practice_refused",
				),
			).toEqual(["point_unknown"]);
		});
	});

	test("pickStories: the gates, picks replaced whole (rule: interview_refused)", async () => {
		const tracker = fakeTracker(submissions());
		const bank = bankOf([story(1), { ...story(2), reviewed: false }, story(3)]);
		expect(
			await codesOf(
				pickStories(state.db, bank, { submissionId: 1, storyIds: [1] }),
				"interview_refused",
			),
		).toEqual(["interview_unknown"]);
		const row = await setInterview(state.db, tracker, {
			submissionId: 1,
			at: new Date("2026-12-05T13:00:00Z"),
			setBy: "cli",
			now: NOW,
		});
		expect(
			await codesOf(
				pickStories(state.db, bank, {
					submissionId: 1,
					storyIds: [99, 2, 1, 1],
				}),
				"interview_refused",
			),
		).toEqual(["story_unknown", "story_unreviewed", "duplicate_item"]);
		await pickStories(state.db, bank, { submissionId: 1, storyIds: [1, 3] });
		await pickStories(state.db, bank, { submissionId: 1, storyIds: [3] });
		expect(await interviewPicks(state.db)).toEqual(
			new Map([[row?.id as number, [3]]]),
		);
	});

	test("loadSnapshot: only reviewed stories, and probes marked stale through the CV library (rule: ports)", async () => {
		const tracker = fakeTracker(submissions());
		const cv = cvOf([cvLine(1), cvLine(6)]);
		await addProbes(state.db, cv, [probeOn(1), probeOn(6)], as("cli"));
		cv.lines = [cvLine(1), { ...cvLine(6), text: "Changed" }];
		const snapshot = await loadSnapshot(state.db, tracker, {
			now: NOW,
			timeZone: TZ,
			stories: bankOf([story(1), { ...story(2), reviewed: false }]),
			cv,
		});
		expect(snapshot.stories.map((s) => s.id)).toEqual([1]);
		expect(snapshot.probes.map((p) => [p.cvItemId, p.stale])).toEqual([
			[1, false],
			[6, true],
		]);
	});
});
