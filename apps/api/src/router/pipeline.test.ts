// `submissions.pipeline` against a real Postgres named by TEST_DATABASE_URL
// (see test-db.ts). Without the variable these tests are skipped.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { call } from "@orpc/server";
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
		"pipeline.test.ts: skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}

const pong = async () => ({ reply: "pong" as const, worker: "test" });
const cli = { context: { startedBy: "cli" as const } };
const NOW = new Date("2026-11-22T15:00:00Z");
const SAVED = new Date("2026-09-01T12:00:00Z");

describe.skipIf(!TEST_DATABASE_URL)("submissions.pipeline (Postgres)", () => {
	let test_db: TestDatabase;
	let db: PostgresJsDatabase;

	beforeAll(async () => {
		test_db = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_pipeline_test_${process.pid}`,
		);
		db = test_db.db;
	});

	afterAll(async () => {
		await test_db?.drop();
	});

	beforeEach(async () => {
		await test_db.reset();
	});

	function deps(over: Partial<RouterDeps> = {}): RouterDeps {
		return testDeps(pong, { db, now: () => NOW, ...over });
	}
	const router = () => createRouter(deps());

	/** A submission saved long before the dated stage rows below. */
	async function submit(
		title: string,
		stages: [string, string][],
		versionId?: number,
	) {
		const r = router();
		const { id } = await call(
			createRouter(deps({ now: () => SAVED })).submissions.create,
			{ title, companyName: `${title} Inc` },
			cli,
		);
		for (const [stage, date] of stages) {
			await call(
				r.submissions.addStage,
				{ id, stage: stage as "applied", date },
				cli,
			);
		}
		if (versionId !== undefined) {
			await call(r.submissions.attachCv, { id, versionId }, cli);
		}
		return id;
	}

	test("is empty with no submissions", async () => {
		const result = await call(router().submissions.pipeline, {}, cli);
		expect(result.stages).toHaveLength(7);
		expect(result.stages.every((s) => s.current === 0)).toBe(true);
		expect(result.byCv).toEqual([]);
		expect(result.stale).toEqual([]);
	});

	test("counts stages, conversion, CV versions and stale submissions", async () => {
		const r = router();
		const [name, go] = (
			await call(
				r.cv.setItems,
				{
					items: [
						{ kind: "header", title: "name", text: "Sam Rivers" },
						{ kind: "skill", title: "Go", weight: 9 },
					],
				},
				cli,
			)
		).items;
		const version = await call(
			r.cv.createVersion,
			{ name: "Platform", itemIds: [name?.id as number, go?.id as number] },
			cli,
		);

		await submit(
			"A",
			[
				["applied", "2026-10-01"],
				["screening", "2026-10-11"],
				["interviewing", "2026-10-21"],
			],
			version.id,
		);
		await submit("B", [["applied", "2026-11-15"]], version.id);
		await submit("C", [
			["applied", "2026-10-20"],
			["rejected", "2026-10-30"],
		]);
		await submit("D", []);

		const result = await call(r.submissions.pipeline, {}, cli);
		const by = Object.fromEntries(result.stages.map((s) => [s.stage, s]));
		expect(by.saved).toMatchObject({ current: 1, reached: 4 }); // D
		expect(by.applied).toMatchObject({ current: 1, reached: 3 });
		expect(by.screening).toMatchObject({ current: 0, reached: 1 });
		expect(by.interviewing).toMatchObject({ current: 1, reached: 1 });
		expect(by.rejected).toMatchObject({ current: 1, reached: 1 });
		// applied lasted 10 days (A) and 10 days (C).
		expect(by.applied?.medianDays).toBe(10);
		expect(result.conversion).toEqual({
			applied: 3,
			replied: 1,
			interviewed: 1,
			offers: 0,
			rejected: 1,
			withdrawn: 0,
		});
		expect(result.byCv).toEqual([
			{
				versionId: version.id,
				versionName: "Platform",
				submissions: 2,
				applied: 2,
				replied: 1,
				interviewed: 1,
				offers: 0,
			},
			{
				versionId: null,
				versionName: null,
				submissions: 2,
				applied: 1,
				replied: 0,
				interviewed: 0,
				offers: 0,
			},
		]);
		// B has been in applied for 7 days; A is interviewing; no one is stale.
		expect(result.stale).toEqual([]);
	});

	test("lists a submission left in applied for over 14 days as stale", async () => {
		await submit("Old", [["applied", "2026-10-30"]]);
		await submit("Fresh", [["applied", "2026-11-20"]]);
		const result = await call(router().submissions.pipeline, {}, cli);
		expect(result.stale).toEqual([
			{
				id: 1,
				title: "Old",
				company: "Old Inc",
				stage: "applied",
				days: 23,
			},
		]);
	});

	test("GET /api/submissions/pipeline is the route, not a submission with the ID pipeline", async () => {
		await submit("Old", [["applied", "2026-10-30"]]);
		const app = createApp({
			...deps(),
			allowedHosts: allowedHosts(4400),
		});
		const response = await app.fetch(
			new Request("http://localhost:4400/api/submissions/pipeline", {
				headers: { host: "localhost:4400" },
			}),
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as { stages: unknown[] };
		expect(body.stages).toHaveLength(7);
	});
});
