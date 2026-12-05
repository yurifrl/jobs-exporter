// The study home's parts, the Library, stars and the layout through the
// operations, against a real Postgres named by TEST_DATABASE_URL (see
// test-db.ts). Without the variable, these tests are skipped. The logic is
// tested in packages/study; these check the wiring.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import {
	type StartedBy,
	StudyHome,
	StudyLibraryOutput,
} from "@exporter/contract";
import {
	FIXTURE_SOURCES,
	FIXTURE_TOPICS,
	fixtureCards,
	fixturePage,
} from "@exporter/study";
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
import { createRouter } from "./index.ts";

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"study-home.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const pong = async () => ({ reply: "pong" as const, worker: "test" });
const as = (startedBy: StartedBy) => ({ context: { startedBy } });
const page = as("page");
const mcp = as("mcp");
const chat = as("chat");
const agent = as("agent");

async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, { reason?: string }>;
}

describe.skipIf(!TEST_DATABASE_URL)("study home and library (Postgres)", () => {
	let testDb: TestDatabase;
	let db: PostgresJsDatabase;
	const clock = new Date("2026-12-02T12:00:00Z");

	beforeAll(async () => {
		testDb = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_study_home_test_${process.pid}`,
		);
		db = testDb.db;
	});
	afterAll(async () => {
		await testDb?.drop();
	});
	beforeEach(async () => {
		await testDb.reset();
	});

	const deps = () => testDeps(pong, { db, now: () => clock });
	const router = () => createRouter(deps());

	/** The fixture topics, cards and k8s page, written through the operations. */
	async function seed() {
		const r = router();
		const { sources } = await call(
			r.study.putSources,
			{ sources: FIXTURE_SOURCES },
			mcp,
		);
		const [k8s, sqlSource, video] = sources.map((s) => s.id) as [
			number,
			number,
			number,
		];
		await call(
			r.study.setDemand,
			{ topics: FIXTURE_TOPICS.map((t) => ({ ...t, demand: [] })) },
			mcp,
		);
		const { cards } = await call(
			r.study.addCards,
			{ cards: fixtureCards({ k8s, sql: sqlSource }) },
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
		await call(r.study.putPage, { topic: "k8s-networking", document }, mcp);
		return r;
	}

	const stars = async () =>
		(await db.execute(sql`select entry_id from study_stars`)).map(
			(row) => row.entry_id as string,
		);

	test("an empty database gives an empty home with the default layout", async () => {
		const r = router();
		const home = StudyHome.parse(await call(r.study.home, {}, page));
		expect(home.highlight).toBeNull();
		expect(home.upNext).toEqual([]);
		expect(home.new.entries).toEqual([]);
		expect(home.hot).toEqual([]);
		expect(home.starred).toEqual([]);
		expect(home.byKind.length).toBeGreaterThan(0);
		for (const kind of home.byKind) {
			expect([kind.total, kind.new, kind.due, kind.done]).toEqual([0, 0, 0, 0]);
		}
		expect(home.layout.components.map((c) => c.id)).toEqual([
			"highlight",
			"upNext",
			"new",
			"hot",
			"topics",
			"starred",
			"byKind",
			"readiness",
			"history",
		]);
		const library = await call(r.study.library, {}, page);
		expect(library.all).toBe(0);
		expect(library.entries).toEqual([]);
	});

	test("a seeded page gives parts and a Library whose timestamps are ISO strings", async () => {
		const r = await seed();
		const home = StudyHome.parse(await call(r.study.home, {}, page));
		expect(home.byKind.find((k) => k.group === "topic")?.total).toBeGreaterThan(
			0,
		);
		expect(home.new.entries.length).toBeGreaterThan(0);
		const raw = await call(r.study.library, { limit: 100 }, page);
		const library = StudyLibraryOutput.parse(raw);
		expect(library.all).toBeGreaterThan(1);
		for (const entry of library.entries) {
			expect(new Date(entry.addedAt).toISOString()).toBe(entry.addedAt);
			expect(new Date(entry.changedAt).toISOString()).toBe(entry.changedAt);
			expect("starredAt" in entry).toBe(false);
		}
		// The app's day, so the Library's Today and Yesterday agree with the home.
		expect(library.today).toBe(home.today);
		expect(library.today).toBe("2026-12-02");
		const only = await call(r.study.library, { kind: "topic" }, page);
		expect(only.entries.every((e) => e.group === "topic")).toBe(true);
		expect(only.total).toBe(only.entries.length);
		expect(only.all).toBe(library.all);
		const paged = await call(r.study.library, { limit: 1, offset: 1 }, page);
		expect(paged.entries).toHaveLength(1);
		expect(paged.total).toBe(library.total);
		const none = await call(r.study.library, { q: "zzzqqq" }, page);
		expect(none.total).toBe(0);
		const shortest = await call(
			r.study.library,
			{ sort: "shortest", limit: 100 },
			page,
		);
		const minutes = shortest.entries.map((e) => e.minutes);
		expect(minutes).toEqual([...minutes].sort((a, b) => a - b));
	});

	test("a star round trip, an unknown id, and a star whose entry vanished is kept", async () => {
		const r = await seed();
		const library = await call(r.study.library, { limit: 100 }, page);
		const piece = library.entries.find((e) => e.id.includes("/"));
		expect(piece).toBeDefined();
		const id = (piece as { id: string }).id;

		expect(
			await call(r.study.star, { entryId: id, starred: true }, page),
		).toEqual({ entryId: id, starred: true });
		const home = await call(r.study.home, {}, page);
		expect(home.starred.map((e) => e.id)).toEqual([id]);
		expect(home.starred[0]?.starred).toBe(true);
		const starred = await call(r.study.library, { starred: "yes" }, page);
		expect(starred.entries.map((e) => e.id)).toEqual([id]);

		const unknown = await failure(
			call(r.study.star, { entryId: "nope/nothing", starred: true }, page),
		);
		expect(unknown.code).toBe("NOT_FOUND");
		expect(
			await call(
				r.study.star,
				{ entryId: "nope/nothing", starred: false },
				page,
			),
		).toEqual({ entryId: "nope/nothing", starred: false });

		// The page goes: the star is ignored by reads, and another star call
		// leaves it alone (it comes back if the page does).
		await call(r.study.deletePage, { topic: "k8s-networking" }, page);
		expect(await stars()).toEqual([id]);
		expect((await call(r.study.home, {}, page)).starred).toEqual([]);
		expect(
			(await call(r.study.library, { starred: "yes" }, page)).entries,
		).toEqual([]);
		await call(r.study.star, { entryId: "nope/nothing", starred: false }, page);
		expect(await stars()).toEqual([id]);
	});

	test("a new star beyond 2,000 is refused star_cap", async () => {
		const r = await seed();
		await db.execute(
			sql`insert into study_stars (entry_id) select 'x' || g from generate_series(1, 2000) g`,
		);
		const refused = await failure(
			call(r.study.star, { entryId: "k8s-networking", starred: true }, page),
		);
		expect(refused.code).toBe("BAD_REQUEST");
		expect(refused.data?.reason).toBe("star_cap");
	});

	test("setHomeLayout normalises and home returns it", async () => {
		const r = router();
		const saved = await call(
			r.study.setHomeLayout,
			{
				components: [
					{ id: "hot", on: false, pinned: true },
					{ id: "bogus", on: true, pinned: false },
					{ id: "hot", on: true, pinned: false },
				],
			},
			page,
		);
		expect(saved.components[0]).toEqual({ id: "hot", on: false, pinned: true });
		expect(saved.components.map((c) => c.id)).not.toContain("bogus");
		expect(saved.components).toHaveLength(9);
		expect((await call(r.study.home, {}, page)).layout).toEqual(saved);
	});

	test("a broken stored page does not break the home or the Library", async () => {
		const r = await seed();
		const read = await call(r.study.getPage, { topic: "k8s-networking" }, page);
		const broken = structuredClone(read.document) as unknown as {
			elements: { summary: { props: { why?: unknown } } };
		};
		delete broken.elements.summary.props.why;
		await db.execute(
			sql`update study_pages set document = ${JSON.stringify(broken)}::jsonb`,
		);
		await db.execute(
			sql`update study_page_revisions set document = ${JSON.stringify(broken)}::jsonb`,
		);
		const home = StudyHome.parse(await call(r.study.home, {}, page));
		expect(home.byKind.find((k) => k.group === "topic")?.total).toBe(1);
		const library = await call(r.study.library, { limit: 100 }, page);
		expect(library.entries.map((e) => e.id)).toEqual(["k8s-networking"]);
	});

	test("star and setHomeLayout are attended only; library is open", async () => {
		const r = await seed();
		for (const who of [mcp, chat, agent]) {
			const star = await failure(
				call(r.study.star, { entryId: "k8s-networking", starred: true }, who),
			);
			expect(star.data?.reason).toBe("attended_only");
			const layout = await failure(
				call(r.study.setHomeLayout, { components: [] }, who),
			);
			expect(layout.data?.reason).toBe("attended_only");
			expect((await call(r.study.library, {}, who)).all).toBeGreaterThan(0);
		}
		const app = createApp({ ...deps(), allowedHosts: allowedHosts(4400) });
		const client = new Client({ name: "home-test", version: "0.0.0" });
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
			expect(names).toContain("study_library");
			expect(names).not.toContain("study_star");
			expect(names).not.toContain("study_setHomeLayout");
		} finally {
			await client.close();
		}
	});
});
