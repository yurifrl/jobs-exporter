// ST6 through the operations, against a real Postgres named by
// TEST_DATABASE_URL (see test-db.ts): the war room, debriefs and their
// effect on scores, the story bank's review rule, CV probes and practice.
// Without the variable, these tests are skipped. The plan's acceptance for
// ST6 is the first three tests.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import type { StartedBy } from "@exporter/contract";
import { addStage, createSubmission } from "@exporter/submissions";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { call, ORPCError } from "@orpc/server";
import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createApp } from "../app.ts";
import { allowedHosts } from "../origin.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { testDeps } from "../test-deps.ts";
import { createRouter, type RouterDeps } from "./index.ts";
import { BRIEF_HEADING, extractBrief } from "./study-company.ts";

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"study-st6.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const pong = async () => ({ reply: "pong" as const, worker: "test" });
const as = (startedBy: StartedBy) => ({ context: { startedBy } });
const page = as("page");
const cli = as("cli");
const mcp = as("mcp");
const chat = as("chat");
const TZ = "America/Sao_Paulo";

async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<
		string,
		{ reason?: string; problems?: { code: string; path: string }[] }
	>;
}

const codes = (e: { data?: { problems?: { code: string }[] } }) =>
	(e.data?.problems ?? []).map((p) => p.code);

describe("brief extraction", () => {
	test("absent: no note, no heading, or an empty section", () => {
		expect(extractBrief(null)).toBeNull();
		expect(extractBrief("Alex's own note")).toBeNull();
		expect(extractBrief(`mine\n\n${BRIEF_HEADING}\n\n`)).toBeNull();
	});

	test("present: the section after the user's note, and its questions to ask", () => {
		const note = [
			"Call Ana on Monday.",
			"",
			BRIEF_HEADING,
			"Where it stands: interviewing since 1 Dec.",
			"Questions to expect:",
			"- How do you run an incident?",
			"Questions to ask them:",
			"- How is on-call shared?",
			"- What does the SRE team own?",
			"Gaps: no posting.",
		].join("\n");
		const brief = extractBrief(note);
		expect(brief?.text.startsWith("Where it stands")).toBe(true);
		expect(brief?.text).not.toContain("Call Ana");
		expect(brief?.questionsToAsk).toBe(
			"- How is on-call shared?\n- What does the SRE team own?",
		);
	});

	test("questions to ask stop at Asked in earlier rounds", () => {
		const note = [
			BRIEF_HEADING,
			"Questions to ask them:",
			"- How is on-call shared?",
			"Asked in earlier rounds:",
			"- How does kube-proxy work? (technical, blanked)",
		].join("\n");
		expect(extractBrief(note)?.questionsToAsk).toBe("- How is on-call shared?");
	});

	test("two sections: it stops at the next heading, and the last brief wins", () => {
		const note = [
			BRIEF_HEADING,
			"The role: old brief.",
			"== Alex's notes ==",
			"keep this",
			BRIEF_HEADING,
			"The role: new brief.",
			"== Later ==",
			"not the brief",
		].join("\n");
		expect(extractBrief(note)).toEqual({
			text: "The role: new brief.",
			questionsToAsk: null,
		});
	});
});

describe.skipIf(!TEST_DATABASE_URL)("study ST6 operations (Postgres)", () => {
	let testDb: TestDatabase;
	let db: PostgresJsDatabase;
	const clock = new Date("2026-12-04T15:00:00Z");
	/** When the applications were saved, before any interview. */
	const saved = new Date("2026-11-24T15:00:00Z");
	const inThreeDays = "2026-12-07T13:00:00.000Z";

	beforeAll(async () => {
		testDb = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_study_st6_test_${process.pid}`,
		);
		db = testDb.db;
	});

	afterAll(async () => {
		await testDb?.drop();
	});

	beforeEach(async () => {
		await testDb.reset();
	});

	function deps(over: Partial<RouterDeps> = {}): RouterDeps {
		return testDeps(pong, { db, now: () => clock, ...over });
	}
	const router = () => createRouter(deps());

	/** A company with two linked applications: S1 at interviewing (a real stage row), S2 saved. */
	async function seedCompany() {
		const r = router();
		const company = await call(
			r.companies.create,
			{ name: "Acme Bank", description: "A digital bank." },
			page,
		);
		const s1 = await createSubmission(
			db,
			{ title: "SRE", companyName: "Acme Bank", setBy: "user" },
			saved,
		);
		const s2 = await createSubmission(
			db,
			{ title: "Platform Engineer", companyName: "Acme Bank", setBy: "user" },
			saved,
		);
		for (const id of [s1, s2])
			await call(r.submissions.update, { id, companyId: company.id }, page);
		const stage = await addStage(db, {
			submissionId: s1,
			stage: "interviewing",
			date: "2026-12-02",
			note: "first call with Ana",
			setBy: "user",
			now: clock,
			timeZone: TZ,
		});
		const person = await call(
			r.companies.addPerson,
			{ id: company.id, name: "Ana", role: "Recruiter" },
			page,
		);
		return { r, company, s1, s2, stage, person };
	}

	test("with a seeded submission at interviewing, study.company returns exactly its real stages, interview, debriefs and people, and invents nothing", async () => {
		const { r, company, s1, s2, person } = await seedCompany();
		await call(
			r.study.setInterview,
			{
				submissionId: s1,
				at: inThreeDays,
				kind: "technical",
				covers: "Kubernetes networking and SLOs",
			},
			mcp,
		);
		const view = await call(r.study.company, { companyId: company.id }, mcp);
		const rows = await db.execute<{
			id: number;
			submission_id: number;
			stage: string;
		}>(
			sql`select id, submission_id, stage from submission_stages order by entered_at, id`,
		);
		const one = view.applications.find((a) => a.submissionId === s1);
		const two = view.applications.find((a) => a.submissionId === s2);
		// Exactly the stage rows in the table, nothing predicted after them.
		expect(one?.stages.map((s) => [s.id, s.stage as string])).toEqual(
			[...rows]
				.filter((r) => r.submission_id === s1)
				.map((r) => [r.id, r.stage]),
		);
		expect(one?.stages.map((s) => s.stage)).toEqual(["saved", "interviewing"]);
		expect(one?.stage).toBe("interviewing");
		expect(one?.interview).toMatchObject({
			at: inThreeDays,
			kind: "technical",
			covers: "Kubernetes networking and SLOs",
			setBy: "mcp",
			stories: [],
		});
		expect(view.people.map((p) => [p.id, p.name, p.role])).toEqual([
			[person.id, "Ana", "Recruiter"],
		]);
		expect(view.focus).toBe(s1);
		// Nothing filled in where the data has nothing.
		expect(two).toMatchObject({
			stage: "saved",
			postingId: null,
			interview: null,
			debriefs: [],
			readiness: null,
			weakest: null,
			topics: [],
			weakTopics: [],
			brief: null,
		});
		expect(two?.stages.map((s) => s.stage)).toEqual(["saved"]);
		expect(view.asked).toEqual([]);
		expect(view.shared).toEqual([]);
		expect(view.stories).toEqual([]);
		expect(view.candidates).toEqual([]);
		expect(view.noPosting.map((n) => n.submissionId)).toEqual([s1, s2]);
		expect(JSON.stringify(view).toLowerCase()).not.toContain("sample");

		// Then a debrief: it is listed with its counts, and its question is asked.
		await call(
			r.study.setDemand,
			{
				topics: [
					{
						slug: "k8s-networking",
						title: "Kubernetes networking",
						demand: [{ submissionId: s2, quote: "Kubernetes networking" }],
					},
				],
			},
			mcp,
		);
		const { debrief } = await call(
			r.study.debrief,
			{
				submissionId: s1,
				heldOn: "2026-12-04",
				kind: "technical",
				advanceStage: false,
				questions: [
					{
						text: "How does a Service reach its pods?",
						topic: "k8s-networking",
						outcome: "blanked",
					},
					{ text: "Tell me about yourself", outcome: "nailed" },
				],
			},
			page,
		);
		const after = await call(r.study.company, { companyId: company.id }, mcp);
		expect(
			after.applications.find((a) => a.submissionId === s1)?.debriefs,
		).toMatchObject([
			{
				id: debrief.id,
				kind: "technical",
				heldOn: "2026-12-04",
				counts: { nailed: 1, shaky: 0, blanked: 1 },
			},
		]);
		expect(after.asked.map((q) => [q.text, q.topic, q.outcome])).toEqual([
			["How does a Service reach its pods?", "k8s-networking", "blanked"],
			["Tell me about yourself", null, "nailed"],
		]);
		expect(after.shared).toMatchObject([
			{ slug: "k8s-networking", count: 2, of: 2, asked: "blanked" },
		]);
	});

	test("an application with no stage rows has stage null, not saved", async () => {
		const { r, company, s2 } = await seedCompany();
		await db.execute(
			sql`delete from submission_stages where submission_id = ${s2}`,
		);
		const room = await call(r.study.company, { companyId: company.id }, mcp);
		const app = room.applications.find((a) => a.submissionId === s2);
		expect(app?.stages).toEqual([]);
		expect(app?.stage).toBeNull();
	});

	test("a company with no linked application: empty lists, and the unlinked submissions with the same name key as candidates", async () => {
		const r = router();
		const company = await call(r.companies.create, { name: "Acme Inc" }, page);
		const same = await createSubmission(
			db,
			{ title: "SRE", companyName: "ACME", setBy: "user" },
			clock,
		);
		await createSubmission(
			db,
			{ title: "SRE", companyName: "Other Co", setBy: "user" },
			clock,
		);
		const view = await call(r.study.company, { companyId: company.id }, page);
		expect(view).toMatchObject({
			applications: [],
			totalApplications: 0,
			focus: null,
			shared: [],
			asked: [],
			stories: [],
			people: [],
			noPosting: [],
		});
		expect(view.candidates).toEqual([
			{ submissionId: same, title: "SRE", companyName: "ACME" },
		]);
		// Its scoped session is empty, not the unscoped one.
		expect(view.preview.minutes).toBe(0);
		const scopedSession = await call(
			r.study.nextSession,
			{ companyId: company.id },
			page,
		);
		expect(scopedSession.items).toEqual([]);
		const missing = await failure(
			call(r.study.company, { companyId: 999 }, page),
		);
		expect(missing.code).toBe("NOT_FOUND");
	});

	test("a debrief's questions raise those topics' scores; advanceStage adds an interviewing row dated heldOn", async () => {
		const r = router();
		const s1 = await createSubmission(
			db,
			{ title: "SRE", companyName: "Acme Bank", setBy: "user" },
			saved,
		);
		const s2 = await createSubmission(
			db,
			{ title: "Platform", companyName: "Acme", setBy: "user" },
			saved,
		);
		const s3 = await createSubmission(
			db,
			{ title: "SRE", companyName: "Globex", setBy: "user" },
			saved,
		);
		await addStage(db, {
			submissionId: s3,
			stage: "interviewing",
			setBy: "user",
			now: clock,
			timeZone: TZ,
		});
		const entry = (submissionId: number) => ({ submissionId, quote: "x" });
		await call(
			r.study.setDemand,
			{
				topics: [
					{ slug: "topic-a", title: "A", demand: [entry(s1)] },
					{ slug: "topic-b", title: "B", demand: [entry(s2)] },
					{
						slug: "topic-d",
						title: "D",
						demand: [entry(s1), entry(s2), entry(s3)],
					},
				],
			},
			mcp,
		);
		const scores = async () =>
			new Map(
				(await call(r.study.listTopics, {}, mcp)).topics.map((t) => [
					t.slug,
					t,
				]),
			);
		const before = await scores();
		const { debrief, stage } = await call(
			r.study.debrief,
			{
				submissionId: s1,
				heldOn: "2026-12-03",
				kind: "technical",
				advanceStage: true,
				questions: [
					{ text: "B question", topic: "topic-b", outcome: "blanked" },
					{ text: "A question", topic: "topic-a", outcome: "nailed" },
				],
			},
			cli,
		);
		const after = await scores();
		expect(after.get("topic-b")?.demandShare).toBeGreaterThan(
			before.get("topic-b")?.demandShare as number,
		);
		expect(after.get("topic-b")?.score).toBeGreaterThan(
			before.get("topic-b")?.score as number,
		);
		expect(after.get("topic-b")?.gap).toBeGreaterThanOrEqual(0.8);
		expect(after.get("topic-b")?.asked).toBe("blanked");
		expect(after.get("topic-a")?.score).toBeGreaterThanOrEqual(
			before.get("topic-a")?.score as number,
		);
		// The stage row: interviewing, dated the day of the round, and the debrief's stage.
		const rows = await db.execute<{ id: number; stage: string; day: string }>(
			sql`select id, stage, to_char(entered_at at time zone 'UTC', 'YYYY-MM-DD') as day
				from submission_stages where submission_id = ${s1} order by entered_at, id`,
		);
		expect(rows.map((r) => [r.stage, r.day])).toEqual([
			["saved", "2026-11-24"],
			["interviewing", "2026-12-03"],
		]);
		const [tracked] = (await call(r.study.listTopics, {}, mcp)).topics
			.filter((t) => t.slug === "topic-b")
			.map((t) => t.inPlay);
		expect(tracked).toBe(2);
		expect(stage).toEqual({ id: rows[1]?.id as number, stage: "interviewing" });
		expect(debrief.stageId).toBe(rows[1]?.id as number);
		const listed = await call(r.study.listDebriefs, { submissionId: s1 }, mcp);
		expect(listed.debriefs.map((d) => d.id)).toEqual([debrief.id]);
	});

	test("advanceStage on a submission saved today for a round three days ago, twice: one interviewing row, never a duplicate", async () => {
		const r = router();
		const s1 = await createSubmission(
			db,
			{ title: "SRE", companyName: "Acme Bank", setBy: "user" },
			clock,
		);
		const debrief = (text: string) =>
			call(
				r.study.debrief,
				{
					submissionId: s1,
					heldOn: "2026-12-01",
					kind: "technical",
					advanceStage: true,
					questions: [{ text, outcome: "nailed" }],
				},
				cli,
			);
		const first = await debrief("First question");
		const second = await debrief("Second question");
		const rows = await db.execute<{ stage: string }>(
			sql`select stage from submission_stages where submission_id = ${s1} order by entered_at, id`,
		);
		expect(rows.map((row) => row.stage).sort()).toEqual([
			"interviewing",
			"saved",
		]);
		expect(first.stage?.stage).toBe("interviewing");
		expect(second.stage).toBeNull();
	});

	test("the user's debriefs are theirs: debrief, updateDebrief, deleteDebrief and reviewStory are refused from MCP and chat, listDebriefs is open, and MCP does not list them", async () => {
		const r = router();
		const s1 = await createSubmission(
			db,
			{ title: "SRE", companyName: "Acme Bank", setBy: "user" },
			clock,
		);
		const input = {
			submissionId: s1,
			heldOn: "2026-12-04",
			kind: "behavioural" as const,
			advanceStage: false,
			questions: [{ text: "A conflict you had", outcome: "shaky" as const }],
		};
		const { debrief } = await call(r.study.debrief, input, page);
		for (const who of [mcp, chat]) {
			for (const refused of [
				call(r.study.debrief, input, who),
				call(r.study.updateDebrief, { id: debrief.id, ...input }, who),
				call(r.study.deleteDebrief, { id: debrief.id }, who),
				call(r.profile.reviewStory, { ids: [1] }, who),
			]) {
				const error = await failure(refused);
				expect(error.code).toBe("FORBIDDEN");
				expect(error.data?.reason).toBe("attended_only");
			}
			const open = await call(r.study.listDebriefs, {}, who);
			expect(open.debriefs.map((d) => d.id)).toEqual([debrief.id]);
		}
		const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
		const client = new Client({ name: "st6-test", version: "0.0.0" });
		await client.connect(
			new StreamableHTTPClientTransport(new URL("http://localhost:4400/mcp"), {
				fetch: (url, init) => {
					const request = new Request(String(url), init);
					request.headers.set("host", "localhost:4400");
					return app.fetch(request);
				},
			}),
		);
		try {
			const names = (await client.listTools()).tools.map((t) => t.name);
			for (const name of [
				"study_company",
				"study_listDebriefs",
				"study_tagQuestion",
				"study_suggestTopics",
				"study_pickStories",
				"study_addProbes",
				"study_listProbes",
				"study_retireProbe",
				"study_practice",
				"profile_listStories",
				"profile_setStory",
				"profile_deleteStory",
			])
				expect(names).toContain(name);
			for (const name of [
				"study_debrief",
				"study_updateDebrief",
				"study_deleteDebrief",
				"profile_reviewStory",
			])
				expect(names).not.toContain(name);
		} finally {
			await client.close();
		}
		// The gates: every problem at once; then stage_unknown alone.
		const many = await failure(
			call(
				r.study.debrief,
				{
					...input,
					submissionId: 999,
					heldOn: "2026-12-05",
					questions: [
						{ text: "Same", topic: "no-such-topic", outcome: "nailed" },
						{ text: " same ", outcome: "nailed" },
					],
				},
				page,
			),
		);
		expect(many.data?.reason).toBe("debrief_refused");
		expect(codes(many).sort()).toEqual([
			"date_in_future",
			"duplicate_question",
			"submission_unknown",
			"topic_unknown",
		]);
		const stage = await failure(
			call(r.study.debrief, { ...input, stageId: 999 }, page),
		);
		expect(codes(stage)).toEqual(["stage_unknown"]);
		// An AI caller tags only an untagged question, and never twice.
		await call(
			r.study.setDemand,
			{ topics: [{ slug: "conflict", title: "Conflict", demand: [] }] },
			mcp,
		);
		const question = debrief.questions[0]?.id as number;
		const tagged = await call(
			r.study.tagQuestion,
			{ questionId: question, topic: "conflict" },
			mcp,
		);
		expect(tagged.question).toMatchObject({
			topic: "conflict",
			taggedBy: "mcp",
			text: "A conflict you had",
			outcome: "shaky",
		});
		const again = await failure(
			call(
				r.study.tagQuestion,
				{ questionId: question, topic: "conflict" },
				chat,
			),
		);
		expect(again.data?.reason).toBe("question_refused");
		expect(codes(again)).toEqual(["already_tagged"]);
		const retag = await call(
			r.study.tagQuestion,
			{ questionId: question, topic: "conflict" },
			page,
		);
		expect(retag.question.taggedBy).toBe("page");
	});

	test("an unreviewed story is not shown as the user's: not pickable, not in a mock, not in the war room, until they review it", async () => {
		const { r, company, s1 } = await seedCompany();
		await call(
			r.study.setInterview,
			{ submissionId: s1, at: inThreeDays, kind: "behavioural" },
			page,
		);
		const story = {
			title: "Cut the cloud bill",
			situation: "Costs grew 40% in a year.",
			task: "Bring them down without slowing teams.",
			action: "Rightsized clusters and added budgets per team.",
			result: "37% lower in a quarter.",
			competencies: ["ownership" as const, "delivery" as const],
		};
		const draft = (
			await call(
				r.profile.setStory,
				{ ...story, originNote: "Alex's words in the chat on 3 Dec" },
				mcp,
			)
		).story;
		expect(draft).toMatchObject({ origin: "ai", reviewed: false });
		const unpicked = await failure(
			call(
				r.study.pickStories,
				{ submissionId: s1, storyIds: [draft.id] },
				mcp,
			),
		);
		expect(unpicked.data?.reason).toBe("interview_refused");
		expect(codes(unpicked)).toEqual(["story_unreviewed"]);
		const mock = await call(
			r.study.nextSession,
			{ companyId: company.id, preset: "mock", round: "behavioural" },
			page,
		);
		expect(mock.items.filter((i) => i.kind === "story")).toEqual([]);
		const room = await call(r.study.company, { companyId: company.id }, page);
		expect(room.stories).toEqual([]);
		expect(JSON.stringify(room)).not.toContain(story.title);
		// An AI caller cannot practise it or review it either.
		const practised = await failure(
			call(
				r.study.practice,
				{ storyId: draft.id, outcome: "nailed", covered: [0, 1, 2, 3] },
				page,
			),
		);
		expect(codes(practised)).toEqual(["story_unreviewed"]);

		await call(r.profile.reviewStory, { ids: [draft.id] }, page);
		const picked = await call(
			r.study.pickStories,
			{ submissionId: s1, storyIds: [draft.id] },
			mcp,
		);
		expect(picked.stories.map((s) => [s.id, s.reviewed])).toEqual([
			[draft.id, true],
		]);
		const mock2 = await call(
			r.study.nextSession,
			{ companyId: company.id, preset: "mock" },
			page,
		);
		expect(mock2.round).toBe("behavioural");
		expect(mock2.items.filter((i) => i.kind === "card")).toEqual([]);
		expect(
			mock2.items.flatMap((i) =>
				i.kind === "story" ? [[i.story.id, i.picked]] : [],
			),
		).toEqual([[draft.id, true]]);
		const room2 = await call(r.study.company, { companyId: company.id }, page);
		expect(room2.stories.map((s) => [s.story.id, s.picked])).toEqual([
			[draft.id, true],
		]);
		expect(
			room2.applications.find((a) => a.submissionId === s1)?.interview?.stories,
		).toMatchObject([{ id: draft.id }]);
		// The user's story: an AI caller may neither edit nor delete it.
		const edit = await failure(
			call(
				r.profile.setStory,
				{ ...story, id: draft.id, originNote: "x" },
				mcp,
			),
		);
		expect(edit.data?.reason).toBe("story_refused");
		expect(codes(edit)).toEqual(["story_not_draft"]);
		const del = await failure(
			call(r.profile.deleteStory, { id: draft.id }, chat),
		);
		expect(codes(del)).toEqual(["story_not_draft"]);
	});

	test("probes: every gate, a rewording no CV picks is unused, a changed CV line makes the probe stale; practice by an AI caller is not recorded, a retry records once", async () => {
		const r = router();
		const parents = await call(
			r.cv.setItems,
			{
				items: [
					{
						kind: "experience",
						slug: "c6-sre",
						title: "SRE at Acme",
						period: "2024 to now",
					},
					{ kind: "skill", slug: "skill-go", title: "Go", weight: 7 },
				],
			},
			page,
		);
		const bullets = await call(
			r.cv.setItems,
			{
				items: [
					{
						kind: "bullet",
						slug: "cut-costs",
						parentId: "c6-sre",
						text: "Cut cloud costs by 37% in a quarter",
					},
				],
			},
			page,
		);
		const items = [...parents.items, ...bullets.items];
		const id = (slug: string) =>
			items.find((i) => i.slug === slug)?.id as number;
		await call(
			r.cv.createVersion,
			{ name: "Main", itemIds: ["c6-sre", "skill-go"], withBullets: "yes" },
			page,
		);
		const copy = (await call(r.cv.duplicateItem, { id: "cut-costs" }, page))
			.item;
		const claude = (
			await call(
				r.cv.setItems,
				{
					items: [
						{
							kind: "bullet",
							slug: "claude-line",
							parentId: "c6-sre",
							text: "Led the platform",
						},
					],
				},
				mcp,
			)
		).items[0]?.id as number;
		const probe = (
			cvItemId: number,
			question = "How did you measure 37%?",
		) => ({
			cvItemId,
			question,
			points: ["Before and after, over what period", "What you changed first"],
		});
		const refused = await failure(
			call(
				r.study.addProbes,
				{
					probes: [
						probe(9999),
						probe(id("skill-go")),
						probe(claude),
						probe(copy.id),
						probe(id("cut-costs")),
						probe(id("cut-costs"), "how did   you MEASURE 37%?"),
					],
				},
				mcp,
			),
		);
		expect(refused.data?.reason).toBe("probes_refused");
		// Claude's line is neither theirs nor picked; the copy is a rewording no CV picks.
		expect(refused.data?.problems?.map((p) => [p.path, p.code])).toEqual([
			["/probes/0/cvItemId", "cv_item_unknown"],
			["/probes/1/cvItemId", "cv_item_kind"],
			["/probes/2/cvItemId", "cv_item_not_yours"],
			["/probes/2/cvItemId", "cv_item_unused"],
			["/probes/3/cvItemId", "cv_item_unused"],
			["/probes/5/question", "duplicate_probe"],
		]);
		expect((await call(r.study.listProbes, {}, page)).probes).toEqual([]);
		const added = await call(
			r.study.addProbes,
			{
				probes: [
					probe(id("cut-costs")),
					probe(id("cut-costs"), "Why that order?"),
					probe(id("cut-costs"), "Who agreed to it?"),
					probe(id("cut-costs"), "What broke?"),
					probe(id("cut-costs"), "What would you do again?"),
				],
			},
			mcp,
		);
		expect(added.probes.every((p) => !p.stale)).toBe(true);
		const full = await failure(
			call(
				r.study.addProbes,
				{ probes: [probe(id("cut-costs"), "Sixth?")] },
				page,
			),
		);
		expect(codes(full)).toEqual(["probe_item_full"]);
		const cap = await failure(
			call(
				r.study.addProbes,
				{
					probes: Array.from({ length: 11 }, (_, i) =>
						probe(id("c6-sre"), `Question ${i}`),
					),
				},
				mcp,
			),
		);
		expect(codes(cap)).toContain("probe_cap");

		// Practice: an AI caller is answered and nothing is stored; a retry in a session records once.
		const first = added.probes[0]?.id as number;
		const ai = await call(
			r.study.practice,
			{ probeId: first, outcome: "blanked", covered: [0] },
			mcp,
		);
		expect(ai).toEqual({ recorded: false, practiceId: null });
		const session = "6f1c2a7e-8a4b-4c1e-9d2f-0a1b2c3d4e5f";
		const once = await call(
			r.study.practice,
			{ probeId: first, outcome: "shaky", covered: [0], session },
			page,
		);
		const twice = await call(
			r.study.practice,
			{ probeId: first, outcome: "shaky", covered: [0], session },
			page,
		);
		expect(once.recorded).toBe(true);
		expect(twice).toEqual(once);
		const [count] = await db.execute<{ n: number }>(
			sql`select count(*)::int as n from study_practice`,
		);
		expect(count?.n).toBe(1);
		const point = await failure(
			call(
				r.study.practice,
				{ probeId: first, outcome: "nailed", covered: [4] },
				page,
			),
		);
		expect(codes(point)).toEqual(["point_unknown"]);
		const listed = await call(
			r.study.listProbes,
			{ cvItemId: id("cut-costs") },
			mcp,
		);
		expect(listed.probes.find((p) => p.id === first)?.last?.outcome).toBe(
			"shaky",
		);

		// The CV line changes: its probes go stale and leave sessions.
		await call(
			r.cv.setItems,
			{
				items: [
					{ id: "cut-costs", text: "Cut cloud costs by 41% in a quarter" },
				],
			},
			page,
		);
		const stale = await call(r.study.listProbes, { stale: "yes" }, mcp);
		expect(stale.probes.map((p) => p.id).sort((a, b) => a - b)).toEqual(
			added.probes.map((p) => p.id).sort((a, b) => a - b),
		);
		expect(
			(await call(r.study.listProbes, { stale: "no" }, mcp)).probes,
		).toEqual([]);
		const retired = await call(r.study.retireProbe, { id: first }, mcp);
		expect(retired.probe.retiredAt).not.toBeNull();
		const twiceRetired = await failure(
			call(r.study.retireProbe, { id: first }, mcp),
		);
		expect(codes(twiceRetired)).toEqual(["already_retired"]);
	});

	test("CV evidence: a quote not in the item's text is cv_quote_mismatch, a good one lowers the gap by 0.8, and it stops counting when the line changes", async () => {
		const r = router();
		await call(
			r.cv.setItems,
			{
				items: [{ kind: "experience", slug: "acme-sre", title: "SRE at Acme" }],
			},
			page,
		);
		const { items } = await call(
			r.cv.setItems,
			{
				items: [
					{
						kind: "bullet",
						slug: "k8s-line",
						parentId: "acme-sre",
						text: "Ran   Kubernetes clusters for 40 teams",
					},
				],
			},
			page,
		);
		const bullet = items.find((i) => i.slug === "k8s-line")?.id as number;
		const topic = (quote: string) => ({
			slug: "k8s-ops",
			title: "Kubernetes operations",
			demand: [],
			cv: [{ cvItemId: bullet, quote }],
		});
		const unused = await failure(
			call(
				r.study.setDemand,
				{ topics: [topic("Ran Kubernetes clusters")] },
				mcp,
			),
		);
		expect(codes(unused)).toEqual(["cv_item_unused"]);
		await call(
			r.cv.createVersion,
			{ name: "Main", itemIds: ["acme-sre"], withBullets: "yes" },
			page,
		);
		const bad = await failure(
			call(r.study.setDemand, { topics: [topic("Ran Nomad clusters")] }, mcp),
		);
		expect(bad.data?.reason).toBe("demand_refused");
		expect(codes(bad)).toEqual(["cv_quote_mismatch"]);
		const missing = await failure(
			call(
				r.study.setDemand,
				{
					topics: [
						{
							...topic("x"),
							cv: [{ cvItemId: 9999, quote: "Ran Kubernetes clusters" }],
						},
					],
				},
				mcp,
			),
		);
		expect(codes(missing)).toEqual(["cv_item_unknown"]);
		const { topics } = await call(
			r.study.setDemand,
			{ topics: [topic("Ran Kubernetes clusters")] },
			mcp,
		);
		expect(topics[0]?.cvEvidence).toEqual([
			{ cvItemId: bullet, quote: "Ran Kubernetes clusters" },
		]);
		const gap = async () =>
			(await call(r.study.listTopics, {}, mcp)).topics.find(
				(t) => t.slug === "k8s-ops",
			);
		expect(await gap()).toMatchObject({ cvFactor: 0.8, gap: 0.8 });
		await call(
			r.cv.setItems,
			{ items: [{ id: "k8s-line", text: "Ran Nomad clusters for 40 teams" }] },
			page,
		);
		expect(await gap()).toMatchObject({ cvFactor: 1, gap: 1 });
	});
});
