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
	FIXTURE_SOURCES,
	FIXTURE_TOPICS,
	fixtureCards,
	fixturePage,
} from "@exporter/study";
import { addStage, createSubmission } from "@exporter/submissions";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { call, ORPCError } from "@orpc/server";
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
			{ title: "SRE", companyName: "C6 Bank", setBy: "yuri" },
			clock,
		);
		const stage = await addStage(db, {
			submissionId,
			stage: "interviewing",
			setBy: "yuri",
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
			text: "C6 Bank · interviewing",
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
			companyName: "C6 Bank",
			stage: "interviewing",
		});
		const read = await call(r.study.getPage, { topic: "k8s-networking" }, mcp);
		expect(read.why.dns?.text).toBe("C6 Bank SRE interview in 3 days");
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

	test("catalog returns the writing rules and the page schema", async () => {
		const { rules, schema } = await call(router().study.catalog, {}, mcp);
		expect(rules).toContain("study.putSources");
		expect(schema).toHaveProperty("properties.elements");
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
				"study_setDemand",
				"study_setInterview",
				"study_listCards",
				"study_addCards",
				"study_retireCard",
				"study_getPage",
				"study_putPage",
				"study_patchPage",
			]) {
				expect(names, name).toContain(name);
			}
			expect(names).not.toContain("study_deletePage");
			expect(names).not.toContain("study_deleteCard");
			const catalog = await client.callTool({
				name: "study_catalog",
				arguments: {},
			});
			expect(catalog.isError).toBeUndefined();
		} finally {
			await client.close();
		}
	});
});
