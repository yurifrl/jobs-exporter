// The study operations against a real Postgres named by TEST_DATABASE_URL
// (see test-db.ts). Without the variable, these tests are skipped.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import type { StartedBy } from "@exporter/contract";
import {
	FIXTURE_DATASET,
	FIXTURE_DRILL_SOURCE,
	FIXTURE_DRILL_TOPIC,
	FIXTURE_SOURCES,
	FIXTURE_TOPICS,
	fixtureCards,
	fixtureDrillCards,
	fixtureDrillPage,
	fixturePage,
} from "@exporter/study";
import { addStage, createSubmission } from "@exporter/submissions";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { call, ORPCError } from "@orpc/server";
import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createApp } from "../app.ts";
import { studyRefResolver } from "../chat.ts";
import { allowedHosts } from "../origin.ts";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { testDeps } from "../test-deps.ts";
import { renderUiTool } from "../ui.ts";
import { createRouter, listImplemented, type RouterDeps } from "./index.ts";

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"study.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

// biome-ignore lint/suspicious/noExplicitAny: tests edit arbitrary JSON
type Json = any;

const BASE = "http://localhost:4400";
const HOST = { host: "localhost:4400" };
const pong = async () => ({ reply: "pong" as const, worker: "test" });

const as = (startedBy: StartedBy) => ({ context: { startedBy } });
const cli = as("cli");
const page = as("page");
const mcp = as("mcp");
const chat = as("chat");

/** What a call failed with. */
async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<
		string,
		{ reason?: string; problems?: { code: string }[]; version?: number }
	>;
}

describe.skipIf(!TEST_DATABASE_URL)("study operations (Postgres)", () => {
	let testDb: TestDatabase;
	let db: PostgresJsDatabase;
	const clock = new Date("2026-12-02T12:00:00Z");

	beforeAll(async () => {
		testDb = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_study_test_${process.pid}`,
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

	/** The fixtures through the operations, as the skill would call them. */
	async function seed() {
		const r = router();
		const submissionId = await createSubmission(
			db,
			{ title: "SRE", companyName: "Acme Bank", setBy: "user" },
			clock,
		);
		const stage = await addStage(db, {
			submissionId,
			stage: "interviewing",
			setBy: "user",
			now: clock,
			timeZone: "America/Sao_Paulo",
		});
		const { sources } = await call(
			r.study.putSources,
			{ sources: FIXTURE_SOURCES },
			mcp,
		);
		const ids = sources.map((s) => s.id);
		const [k8s, sql, video] = ids as [number, number, number];
		const { topics } = await call(
			r.study.setDemand,
			{
				topics: FIXTURE_TOPICS.map((t) => ({
					...t,
					demand: [{ submissionId, quote: "Kubernetes and SQL" }],
				})),
			},
			mcp,
		);
		const { cards } = await call(
			r.study.addCards,
			{ cards: fixtureCards({ k8s, sql }) },
			mcp,
		);
		const k8sCards = cards
			.filter((c) => c.topic === "k8s-networking")
			.map((c) => c.id);
		const document = fixturePage({
			primary: k8s,
			video,
			cards: k8sCards.slice(0, 4),
		});
		return {
			r,
			submissionId,
			stageId: stage?.id as number,
			ids,
			topics,
			cards,
			k8sCards,
			document,
		};
	}

	test("the authoring calls in order write a page that reads back with its cards, sources and chips", async () => {
		const { r, document, topics, k8sCards, submissionId, stageId } =
			await seed();
		expect(topics.map((t) => [t.slug, t.pageVersion])).toEqual([
			["k8s-networking", null],
			["sql-indexes", null],
		]);
		const doc = structuredClone(document) as Json;
		doc.elements.summary.props.why = {
			kind: "demand",
			ref: "topic:k8s-networking/demand",
		};
		doc.elements.dns.props.why = {
			kind: "interview",
			ref: `submission:${submissionId}/stage:${stageId}`,
		};
		const written = await call(
			r.study.putPage,
			{
				topic: "k8s-networking",
				document: doc as never,
				expectedVersion: null,
			},
			mcp,
		);
		expect(written.version).toBe(1);
		expect(written.writtenBy).toBe("mcp");
		expect(written.topic.pageVersion).toBe(1);
		expect(Object.keys(written.cards).map(Number)).toEqual(
			k8sCards.slice(0, 4),
		);
		expect(written.why.summary).toEqual({
			kind: "demand",
			text: "in 1 of 1 of your postings",
		});
		expect(written.why.dns).toEqual({
			kind: "interview",
			text: "Acme Bank · interviewing",
		});

		const at = new Date(clock.getTime() + 3 * 86_400_000).toISOString();
		const { interview } = await call(
			r.study.setInterview,
			{ submissionId, stageId, at },
			mcp,
		);
		expect(interview).toMatchObject({
			submissionId,
			stageId,
			setBy: "mcp",
			companyName: "Acme Bank",
			stage: "interviewing",
		});
		const read = await call(r.study.getPage, { topic: "k8s-networking" }, mcp);
		expect(read.why.dns?.text).toBe("Acme Bank SRE interview in 3 days");
		expect(read.videos["kube-proxy"]?.webm).toBe(
			"https://video.fosdem.org/2025/ud2120/fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation.av1.webm",
		);
		expect(
			await call(r.study.setInterview, { submissionId, at: null }, mcp),
		).toEqual({ interview: null });

		const listed = await call(r.study.listCards, { topic: "sql-indexes" }, mcp);
		expect(listed.cards.map((c) => c.state)).toEqual([
			"new",
			"new",
			"new",
			"new",
		]);
	});

	test("a refusal comes back as 400 with reason page_refused and every problem", async () => {
		const { r, document } = await seed();
		const doc = structuredClone(document) as Json;
		doc.elements["kube-proxy"].props.end = 1;
		doc.elements.cards.props.cards.push(9999);
		doc.elements.dns.props.source = 9999;
		const error = await failure(
			call(
				r.study.putPage,
				{ topic: "k8s-networking", document: doc as never },
				mcp,
			),
		);
		expect(error.code).toBe("BAD_REQUEST");
		expect(error.status).toBe(400);
		expect(error.data?.reason).toBe("page_refused");
		expect(error.data?.problems?.map((p) => p.code).sort()).toEqual([
			"card_unknown",
			"clip_bad_range",
			"source_unknown",
		]);
		expect(error.message).toStartWith(
			'Refused "study.putPage": 3 problems. Fix these and send the page again:\n- ',
		);
		await failure(call(r.study.getPage, { topic: "k8s-networking" }, mcp)).then(
			(e) => expect(e.code).toBe("NOT_FOUND"),
		);
	});

	test("a refusal carries at most 100 problems, and says how many more there are", async () => {
		const { r } = await seed();
		const elements: Record<string, unknown> = {
			page: {
				type: "Page",
				props: { topic: "k8s-networking", title: "K" },
				children: ["a-0"],
			},
		};
		for (let i = 0; i < 150; i++)
			elements[`a-${i}`] = { type: "Nope", props: {} };
		const error = await failure(
			call(
				r.study.putPage,
				{ topic: "k8s-networking", document: { root: "page", elements } },
				page,
			),
		);
		const data = error.data as { problems: unknown[]; more: number };
		expect(data.problems).toHaveLength(100);
		expect(data.more).toBeGreaterThanOrEqual(50);
		expect(error.message).toContain(`${100 + data.more} problems`);
	});

	test("a version mismatch is a 409 with the current version", async () => {
		const { r, document } = await seed();
		await call(
			r.study.putPage,
			{ topic: "k8s-networking", document: document as never },
			mcp,
		);
		const error = await failure(
			call(
				r.study.putPage,
				{
					topic: "k8s-networking",
					document: document as never,
					expectedVersion: 4,
				},
				mcp,
			),
		);
		expect(error.code).toBe("CONFLICT");
		expect(error.data).toEqual({ reason: "version_conflict", version: 1 });
		expect(error.message).toBe(
			'Refused "study.putPage": version_conflict: the page is at version 1, not 4',
		);
	});

	test("setInterview for an unknown submission is a 400 submission_unknown, as setDemand answers", async () => {
		const { r } = await seed();
		const error = await failure(
			call(
				r.study.setInterview,
				{ submissionId: 9999, at: "2026-12-05T12:00:00Z" },
				page,
			),
		);
		expect(error.status).toBe(400);
		expect(error.data?.reason).toBe("interview_refused");
		expect(error.data?.problems?.map((p) => p.code)).toEqual([
			"submission_unknown",
		]);
	});

	test("addCards refusals carry cards_refused; putSources refuses LinkedIn", async () => {
		const { r, ids } = await seed();
		const cards = await failure(
			call(
				r.study.addCards,
				{
					cards: [
						{ topic: "nope", front: "Q", back: "A", source: ids[0] as number },
					],
				},
				mcp,
			),
		);
		expect(cards.data?.reason).toBe("cards_refused");
		const sources = await failure(
			call(
				r.study.putSources,
				{
					sources: [
						{
							url: "https://www.linkedin.com/in/someone",
							title: "L",
							tier: "curated",
						},
					],
				},
				mcp,
			),
		);
		expect(sources.data?.problems?.map((p) => p.code)).toEqual([
			"linkedin_refused",
		]);
	});

	test("deletePage and deleteCard are refused from MCP and the chat, and work from the page", async () => {
		const { r, document, k8sCards } = await seed();
		await call(
			r.study.putPage,
			{ topic: "k8s-networking", document: document as never },
			mcp,
		);
		for (const who of [mcp, chat]) {
			const page = await failure(
				call(r.study.deletePage, { topic: "k8s-networking" }, who),
			);
			expect(page.code).toBe("FORBIDDEN");
			expect(page.data?.reason).toBe("attended_only");
			const card = await failure(
				call(r.study.deleteCard, { id: k8sCards[0] as number }, who),
			);
			expect(card.data?.reason).toBe("attended_only");
		}
		expect(
			await call(r.study.deleteCard, { id: k8sCards[0] as number }, page),
		).toEqual({});
		const read = await call(r.study.getPage, { topic: "k8s-networking" }, cli);
		expect(read.version).toBe(2);
		expect(Object.keys(read.cards).map(Number)).toEqual(k8sCards.slice(1, 4));
		expect(
			await call(r.study.deletePage, { topic: "k8s-networking" }, cli),
		).toEqual({});
	});

	test("a stored page that no longer passes does not take down the reads; getPage returns it with its problems", async () => {
		const { r, document } = await seed();
		await call(r.study.putPage, { topic: "k8s-networking", document }, page);
		const broken = structuredClone(document) as Json;
		delete broken.elements.summary.props.why;
		await db.execute(
			sql`update study_pages set document = ${JSON.stringify(broken)}::jsonb`,
		);
		await db.execute(
			sql`update study_page_revisions set document = ${JSON.stringify(broken)}::jsonb`,
		);
		const home = await call(r.study.home, {}, page);
		const k8s = home.topics.find((t) => t.slug === "k8s-networking");
		expect(k8s?.pageProblems.map((p) => p.code)).toEqual(["invalid_block"]);
		const { topics } = await call(r.study.listTopics, {}, page);
		expect(topics).toHaveLength(2);
		const session = await call(r.study.nextSession, { minutes: 12 }, page);
		expect(
			session.items.filter((i) => "topic" in i && i.topic === "k8s-networking"),
		).toEqual([]);
		const read = await call(r.study.getPage, { topic: "k8s-networking" }, page);
		expect(read.problems.map((p) => p.code)).toEqual(["invalid_block"]);
		expect(read.document).toEqual(broken);
	});

	test("study.transcript through the router: the injected HTTP, the window, and no_subtitles as NOT_FOUND", async () => {
		const requests: string[] = [];
		const vtt =
			"WEBVTT\n\n00:01.000 --> 00:03.000\nhello\n\n00:10.000 --> 00:12.000\nworld\n";
		const r = createRouter(
			deps({
				fosdemHttp: async (input, init) => {
					requests.push(`${init?.method} ${String(input)}`);
					if (String(input).includes("missing"))
						return new Response("", { status: 404 });
					return init?.method === "HEAD"
						? new Response(null, {
								status: 302,
								headers: { location: "https://mirror.example/x" },
							})
						: new Response(vtt, { status: 200 });
				},
			}),
		);
		const url =
			"https://video.fosdem.org/2025/ud2120/fosdem-2025-1-talk.av1.webm";
		const out = await call(r.study.transcript, { url, from: 5, to: 20 }, mcp);
		expect(out).toMatchObject({
			talk: {
				year: 2025,
				room: "ud2120",
				slug: "fosdem-2025-1-talk",
				talkUrl:
					"https://archive.fosdem.org/2025/schedule/event/fosdem-2025-1-talk",
			},
			media: { webm: true, mp4: true },
			cues: [{ start: 10, end: 12, text: "world" }],
			truncated: false,
			nextFrom: null,
			total: { cues: 2, seconds: 12 },
		});
		expect(requests).toEqual([
			"GET https://video.fosdem.org/2025/ud2120/fosdem-2025-1-talk.vtt",
			"HEAD https://video.fosdem.org/2025/ud2120/fosdem-2025-1-talk.av1.webm",
			"HEAD https://video.fosdem.org/2025/ud2120/fosdem-2025-1-talk.mp4",
		]);
		const missing = await failure(
			call(
				r.study.transcript,
				{ url: "https://video.fosdem.org/2025/ud2120/missing.vtt" },
				mcp,
			),
		);
		expect(missing.code).toBe("NOT_FOUND");
		expect(missing.data?.reason).toBe("no_subtitles");
	});

	test("home with an empty database: zero counts and no interview", async () => {
		const view = await call(router().study.home, {}, mcp);
		expect(view.counts).toEqual({ topics: 0, pages: 0, cards: 0, due: 0 });
		expect(view.nextDueAt).toBeNull();
		expect(view.interview).toBeNull();
		expect(view.previews["12"]).toEqual({
			cards: 0,
			clips: 0,
			checks: 0,
			handsOn: 0,
			drills: 0,
			readings: 0,
			stories: 0,
			probes: 0,
			minutes: 0,
		});
		expect(view.debriefDue).toEqual([]);
		expect(view.minutesByDay).toHaveLength(14);
	});

	test("studying through the operations: session, grade, answer, flag, topics, progress, home", async () => {
		const { r, document, submissionId, stageId, k8sCards } = await seed();
		await call(
			r.study.putPage,
			{ topic: "k8s-networking", document: document as never },
			mcp,
		);
		await call(
			r.study.setInterview,
			{
				submissionId,
				stageId,
				at: new Date(clock.getTime() + 3 * 86_400_000).toISOString(),
			},
			mcp,
		);
		const session = await call(r.study.nextSession, {}, page);
		expect(session.minutes).toBe(12);
		expect(session.interview?.companyName).toBe("Acme Bank");
		expect(session.items.map((i) => i.kind)).toEqual([
			"card",
			"card",
			"card",
			"card",
			"clip",
			"check",
			"check",
			"check",
		]);
		const first = session.items[0];
		expect(first?.kind === "card" && first.why.map((c) => c.text)).toEqual([
			"source: Kubernetes docs: Service",
			"Acme Bank SRE interview in 3 days",
		]);

		const id = "4f1d7f7a-3c9e-4c55-9b0c-2f8d3b8e6a11";
		const graded = await call(
			r.study.grade,
			{
				id: k8sCards[0] as number,
				rating: "good",
				session: id,
				durationMs: 3000,
			},
			page,
		);
		expect(graded.card.state).toBe("learning");
		const repeated = await call(
			r.study.grade,
			{ id: k8sCards[0] as number, rating: "easy", session: id },
			page,
		);
		expect(repeated.review?.id).toBe(graded.review?.id);
		const reshown = await call(
			r.study.grade,
			{ id: k8sCards[0] as number, rating: "good", session: id, pass: 1 },
			page,
		);
		expect(reshown.review?.id).not.toBe(graded.review?.id);
		expect(Date.parse(reshown.next.easy)).toBeGreaterThan(
			Date.parse(reshown.next.again),
		);

		const verdict = await call(
			r.study.answer,
			{
				topic: "k8s-networking",
				block: "mtu",
				answer: { kind: "numeric", text: "14,4" },
				version: 1,
				session: id,
			},
			page,
		);
		expect(verdict.verdict).toMatchObject({ kind: "numeric", correct: true });
		const bad = await failure(
			call(
				r.study.answer,
				{
					topic: "k8s-networking",
					block: "mtu",
					answer: { kind: "numeric", text: "1,000.5" },
				},
				page,
			),
		);
		expect(bad.status).toBe(400);
		expect(bad.data?.reason).toBe("bad_answer");
		expect(bad.data?.problems?.map((p) => p.code)).toEqual(["not_a_number"]);
		expect(
			(
				await db.execute(
					"select count(*)::int as n from study_attempts" as never,
				)
			)[0],
		).toEqual({ n: 1 });

		const { flag } = await call(
			r.study.flag,
			{ topic: "k8s-networking", block: "dns", note: "unclear" },
			page,
		);
		expect(flag).toMatchObject({
			topic: "k8s-networking",
			block: "dns",
			note: "unclear",
			resolution: null,
		});
		expect((await call(r.study.listFlags, {}, mcp)).flags).toHaveLength(1);

		const { topics } = await call(r.study.listTopics, {}, mcp);
		// k8s-networking has a right answer now, so its gap is smaller.
		expect(topics.map((t) => t.slug)).toEqual([
			"sql-indexes",
			"k8s-networking",
		]);
		const k8s = topics.find((t) => t.slug === "k8s-networking");
		expect(k8s).toMatchObject({
			demandCount: 1,
			inPlay: 1,
			activeCount: 1,
			pageVersion: 1,
			urgency: expect.any(Number),
		});
		expect(k8s?.nearestInterview?.submissionId).toBe(submissionId);

		const { topics: progressed } = await call(
			r.study.progress,
			{ topic: "k8s-networking" },
			mcp,
		);
		expect(progressed[0]?.cards).toMatchObject({ live: 8, new: 7 });

		const view = await call(r.study.home, {}, page);
		expect(view.counts).toMatchObject({ topics: 2, pages: 1, cards: 12 });
		expect(view.readiness[0]).toMatchObject({
			submissionId,
			companyName: "Acme Bank",
		});
		expect(view.minutesByDay.at(-1)?.minutes).toBe(0.1);

		await call(r.study.retireCard, { id: k8sCards[2] as number }, mcp);
		const retired = await failure(
			call(r.study.grade, { id: k8sCards[2] as number, rating: "good" }, page),
		);
		expect(retired.data?.reason).toBe("card_retired");
	});

	test("grade and answer from MCP, the chat or an agent return their result and record nothing", async () => {
		const { r, document, k8sCards } = await seed();
		await call(r.study.putPage, { topic: "k8s-networking", document }, page);
		for (const who of [mcp, chat, as("agent")]) {
			const graded = await call(
				r.study.grade,
				{ id: k8sCards[0] as number, rating: "easy" },
				who,
			);
			expect(graded).toMatchObject({ recorded: false, review: null });
			expect(graded.card.state).toBe("new");
			const answered = await call(
				r.study.answer,
				{
					topic: "k8s-networking",
					block: "dns",
					answer: { kind: "choice", choice: 1 },
				},
				who,
			);
			expect(answered).toMatchObject({ recorded: false, attemptId: null });
			expect(answered.verdict?.correct).toBe(true);
		}
		const { topics } = await call(r.study.listTopics, {}, page);
		expect(topics.find((t) => t.slug === "k8s-networking")?.mastery).toBeNull();
	});

	test("resetProgress is attended only and puts cards back to new", async () => {
		const { r, k8sCards } = await seed();
		await call(
			r.study.grade,
			{ id: k8sCards[0] as number, rating: "easy" },
			page,
		);
		for (const who of [mcp, chat]) {
			const refused = await failure(call(r.study.resetProgress, {}, who));
			expect(refused.data?.reason).toBe("attended_only");
		}
		expect(
			await call(r.study.resetProgress, { topic: "k8s-networking" }, page),
		).toEqual({ cards: 8, reviews: 1, attempts: 0 });
		const { cards } = await call(
			r.study.listCards,
			{ topic: "k8s-networking" },
			mcp,
		);
		expect(cards.every((c) => c.state === "new" && c.reps === 0)).toBe(true);
	});

	test("catalog returns the writing rules, the page schema and the dataset schema", async () => {
		const { rules, schema, datasetSchema } = await call(
			router().study.catalog,
			{},
			mcp,
		);
		expect(rules).toContain("study.putSources");
		expect(rules).toContain("study.putDataset");
		expect(schema).toHaveProperty("properties.elements");
		expect(datasetSchema).toHaveProperty("properties.axis");
	});

	test("a drill through the operations: dataset, cards, page, a run from the page and from MCP, session (ST4)", async () => {
		const r = router();
		const { sources } = await call(
			r.study.putSources,
			{ sources: [FIXTURE_DRILL_SOURCE] },
			mcp,
		);
		const source = (sources[0] as { id: number }).id;
		await call(
			r.study.setDemand,
			{ topics: [{ ...FIXTURE_DRILL_TOPIC, demand: [] }] },
			mcp,
		);
		// A refused dataset: 400, reason dataset_refused, every problem.
		const broken: Json = structuredClone(FIXTURE_DATASET.data);
		broken.series[0].values.pop();
		broken.markers[0].at = "09:00";
		const refused = await failure(
			call(r.study.putDataset, { ...FIXTURE_DATASET, data: broken }, mcp),
		);
		expect(refused.status).toBe(400);
		expect(refused.data?.reason).toBe("dataset_refused");
		expect(refused.data?.problems?.map((p) => p.code).sort()).toEqual([
			"marker_outside_axis",
			"series_length_mismatch",
		]);
		expect(refused.message).toContain("send the dataset again");
		const { dataset } = await call(
			r.study.putDataset,
			{ ...FIXTURE_DATASET, data: FIXTURE_DATASET.data as Json },
			mcp,
		);
		expect(dataset).toMatchObject({ name: "checkout-latency", usedBy: [] });
		const { cards } = await call(
			r.study.addCards,
			{ cards: fixtureDrillCards(source) },
			mcp,
		);
		const document = fixtureDrillPage({
			source,
			dataset: dataset.id,
			cards: cards.map((c) => c.id),
		});
		const stored = await call(
			r.study.putPage,
			{ topic: FIXTURE_DRILL_TOPIC.slug, document: document as never },
			mcp,
		);
		expect(stored.problems).toEqual([]);
		expect(stored.datasets[String(dataset.id)]).toMatchObject({
			usedBy: [FIXTURE_DRILL_TOPIC.slug],
		});
		expect(Object.keys(stored.cards)).toHaveLength(2);
		const { datasets } = await call(r.study.listDatasets, {}, mcp);
		expect(datasets).toEqual([
			expect.objectContaining({
				name: "checkout-latency",
				points: 60,
				series: ["p99", "errors", "pool"],
				logs: 4,
				usedBy: [FIXTURE_DRILL_TOPIC.slug],
			}),
		]);
		expect(datasets[0]).not.toHaveProperty("data");

		const session = await call(r.study.nextSession, { minutes: 12 }, page);
		const drill = session.items.find((i) => i.kind === "drill");
		expect(drill).toMatchObject({
			block: "checkout",
			last: null,
			dataset: { axis: { points: 60 } },
		});
		expect(session.items.filter((i) => i.kind === "card")).toEqual([]);

		const run = {
			topic: FIXTURE_DRILL_TOPIC.slug,
			block: "checkout",
			answer: { kind: "drill" as const, choices: [0, 0, 0] },
		};
		const fromMcp = await call(r.study.answer, run, mcp);
		expect(fromMcp).toMatchObject({
			recorded: false,
			attemptId: null,
			verdict: { kind: "drill", score: 4, max: 4, correct: true },
		});
		const fromPage = await call(
			r.study.answer,
			{ ...run, durationMs: 420_000 },
			page,
		);
		expect(fromPage.recorded).toBe(true);
		expect(fromPage.verdict).toEqual(fromMcp.verdict);
		const read = await call(
			r.study.getPage,
			{ topic: FIXTURE_DRILL_TOPIC.slug },
			mcp,
		);
		expect(read.lastAttempts.checkout).toMatchObject({
			correct: true,
			score: { score: 4, max: 4 },
		});
		const unfinished = await failure(
			call(
				r.study.answer,
				{ ...run, answer: { kind: "drill", choices: [0] } },
				page,
			),
		);
		expect(unfinished.data?.reason).toBe("bad_answer");
		expect(unfinished.data?.problems?.[0]?.code).toBe("drill_unfinished");

		// The finished run releases the drill's cards; the drill rests for 30 days.
		const after = await call(r.study.nextSession, { minutes: 12 }, page);
		expect(after.items.filter((i) => i.kind === "drill")).toEqual([]);
		expect(
			after.items.flatMap((i) => (i.kind === "card" ? [i.card.id] : [])),
		).toEqual(cards.map((c) => c.id));
		const view = await call(r.study.home, {}, mcp);
		expect(view.previews["5"].drills).toBe(0);
	});

	test("MCP lists the open study tools and hides the attended ones", async () => {
		const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
		const client = new Client({ name: "study-test", version: "0.0.0" });
		await client.connect(
			new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
				fetch: (input, init) => {
					const request = new Request(String(input), init);
					request.headers.set("host", HOST.host);
					return app.fetch(request);
				},
			}),
		);
		try {
			const names = (await client.listTools()).tools.map((t) => t.name);
			for (const name of [
				"study_catalog",
				"study_listSources",
				"study_putSources",
				"study_putDataset",
				"study_listDatasets",
				"study_transcript",
				"study_setDemand",
				"study_setInterview",
				"study_listCards",
				"study_addCards",
				"study_retireCard",
				"study_getPage",
				"study_putPage",
				"study_patchPage",
				"study_listTopics",
				"study_progress",
				"study_nextSession",
				"study_grade",
				"study_answer",
				"study_flag",
				"study_listFlags",
				"study_home",
			]) {
				expect(names, name).toContain(name);
			}
			expect(names).not.toContain("study_deletePage");
			expect(names).not.toContain("study_deleteCard");
			expect(names).not.toContain("study_resetProgress");
			const catalog = await client.callTool({
				name: "study_catalog",
				arguments: {},
			});
			expect(catalog.isError).toBeUndefined();
		} finally {
			await client.close();
		}
	});

	test("a StudyRef in the chat resolves only to a stored page, block or live card (L19)", async () => {
		const { r, document, k8sCards } = await seed();
		await call(
			r.study.putPage,
			{
				topic: "k8s-networking",
				document: document as never,
				expectedVersion: null,
			},
			mcp,
		);
		const resolve = studyRefResolver(listImplemented(r));
		expect(await resolve({ topic: "k8s-networking" })).toBeNull();
		expect(await resolve({ topic: "k8s-networking", block: "dns" })).toBeNull();
		expect(
			await resolve({ topic: "k8s-networking", card: k8sCards[0] as number }),
		).toBeNull();
		expect(await resolve({ topic: "sql-indexes" })).toContain("has no page");
		expect(await resolve({ topic: "no-such-topic" })).toContain("has no page");
		expect(await resolve({ topic: "k8s-networking", block: "page" })).toContain(
			'no block "page"',
		);
		expect(await resolve({ topic: "k8s-networking", block: "nope" })).toContain(
			'no block "nope"',
		);
		expect(
			await resolve({ topic: "sql-indexes", card: k8sCards[0] as number }),
		).toContain("no live card");

		// render_ui draws a resolving reference and refuses one that does not.
		const tool = renderUiTool(resolve);
		const run = (props: Json) =>
			tool.execute?.(
				{
					root: "root",
					elements: {
						root: { type: "Stack", props: {}, children: ["ref"] },
						ref: { type: "StudyRef", props },
					},
				},
				{ toolCallId: "1", messages: [], context: {} },
			);
		expect(await run({ topic: "k8s-networking", block: "dns" })).toMatchObject({
			root: "root",
		});
		await expect(
			run({ topic: "k8s-networking", card: 99_999 }),
		).rejects.toThrow("study_ref_unresolved");
	});
});
