// stats.*, sql.query and the posting filters of postings.list. The pure
// helpers always run; the operations need TEST_DATABASE_URL (see test-db.ts).

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { classifyAndSave } from "@exporter/classify";
import type { StartedBy } from "@exporter/contract";
import { derive, jobs, postings } from "@exporter/postings";
import { runs } from "@exporter/runs";
import { searches, searchPostings } from "@exporter/searches";
import { call, ORPCError } from "@orpc/server";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
	createTestDatabase,
	TEST_DATABASE_URL,
	type TestDatabase,
} from "../test-db.ts";
import { testDeps } from "../test-deps.ts";
import { createRouter } from "./index.ts";
import { checkSelect, fitRows } from "./sql.ts";
import { normalizeTitle, quantile, withoutOutliers } from "./stats.ts";

const pong = async () => ({ reply: "pong" as const, worker: "test" });
const cli = { context: { startedBy: "cli" as StartedBy } };

describe("normalizeTitle", () => {
	test.each([
		["Senior Software Engineer, Backend", "software engineer"],
		["Sr. Back-End Engineer II", "backend engineer"],
		["Staff SRE (Remote)", "site reliability engineer"],
		["Grupo QuintoAndar | Senior Platform Engineer", "platform engineer"],
		["Lead DevOps Engineer - Kubernetes", "devops engineer"],
	])("%s is %s", (title, expected) => {
		expect(normalizeTitle(title)).toBe(expected);
	});
});

describe("quantile", () => {
	test("interpolates and is null when empty", () => {
		expect(quantile([1, 2, 3, 4], 0.5)).toBe(3);
		expect(quantile([100, 200], 0.75)).toBe(175);
		expect(quantile([], 0.5)).toBeNull();
	});
});

describe("withoutOutliers", () => {
	test("leaves out a value far above the rest, keeps all of a small group", () => {
		expect(
			withoutOutliers([150_000, 160_000, 170_000, 180_000, 1_300_000]),
		).toEqual({
			kept: [150_000, 160_000, 170_000, 180_000],
			outliers: [1_300_000],
		});
		expect(withoutOutliers([150_000, 1_300_000]).outliers).toEqual([]);
		// Many equal values: a near one is kept, a far one is not.
		expect(
			withoutOutliers([171_000, 171_000, 171_000, 171_000, 200_000, 400_000]),
		).toEqual({
			kept: [171_000, 171_000, 171_000, 171_000, 200_000],
			outliers: [400_000],
		});
	});
});

describe("checkSelect", () => {
	test("accepts one SELECT or WITH, with a trailing semicolon", () => {
		expect(checkSelect("select 1;")).toEqual({ ok: true, sql: "select 1" });
		expect(checkSelect("WITH a AS (SELECT 1) SELECT * FROM a").ok).toBe(true);
		// Words inside strings and comments do not count.
		expect(
			checkSelect("select 'delete; drop' as x -- update\nfrom postings").ok,
		).toBe(true);
	});

	test("refuses anything else", () => {
		for (const statement of [
			"delete from postings",
			"select 1; select 2",
			"with x as (delete from postings returning *) select * from x",
			"select * from postings for update",
			"set role postgres",
		]) {
			expect(checkSelect(statement).ok).toBe(false);
		}
	});
});

describe("fitRows", () => {
	const row = (n: number) => ({ n, pad: "x".repeat(996) });

	test("keeps every row when they fit", () => {
		const rows = [row(1), row(2)];
		expect(fitRows(rows, 4000)).toEqual({ rows });
	});

	test("keeps whole rows under the budget and says what it cut", () => {
		const rows = Array.from({ length: 10 }, (_, n) => row(n));
		// A row is about 1,010 characters of JSON: 3 fit in 4,000, a 4th does not.
		const fit = fitRows(rows, 4000);
		expect(fit.rows).toEqual(rows.slice(0, 3));
		expect(fit.note).toBe(
			"Result cut to 3 of 10 rows to stay under 4k characters; select fewer columns or add LIMIT/OFFSET.",
		);
		expect(JSON.stringify(fit.rows).length).toBeLessThanOrEqual(4000);
	});

	test("words the note in thousands, and marks a row cap that already cut rows", () => {
		const rows = Array.from({ length: 1000 }, (_, n) => row(n));
		const fit = fitRows(rows, 40_000, true);
		expect(fit.rows.length).toBeLessThan(1000);
		expect(fit.note).toBe(
			`Result cut to ${fit.rows.length} of 1000+ rows to stay under 40k characters; select fewer columns or add LIMIT/OFFSET.`,
		);
		expect(JSON.stringify(fit.rows).length).toBeLessThanOrEqual(40_000);
	});
});

if (!TEST_DATABASE_URL) {
	process.stderr.write(
		"stats.test.ts: database tests skipped, TEST_DATABASE_URL is not set\n",
	);
}

describe.skipIf(!TEST_DATABASE_URL)("stats and sql (Postgres)", () => {
	let testDb: TestDatabase;
	let db: PostgresJsDatabase;

	beforeAll(async () => {
		testDb = await createTestDatabase(
			TEST_DATABASE_URL as string,
			`api_stats_test_${process.pid}`,
		);
		db = testDb.db;
	});
	afterAll(async () => {
		await testDb?.drop();
	});
	beforeEach(async () => {
		await testDb.reset();
	});

	const router = (readonly = true) =>
		createRouter(
			testDeps(pong, { db, ...(readonly ? { readonlyDb: db } : {}) }),
		);

	type Seed = {
		title: string;
		source?: string;
		locationText?: string | null;
		description?: string;
		payMin?: number | null;
		payMax?: number | null;
		payCurrency?: string | null;
		jobId?: number;
	};

	/**
	 * Inserts postings with their derived fields, as `storeRecords` would,
	 * and classifies them by rules, as the worker would (unless `classify`
	 * is false).
	 */
	async function add(seeds: Seed[], classify = true): Promise<number[]> {
		const ids: number[] = [];
		for (const [n, seed] of seeds.entries()) {
			let jobId = seed.jobId;
			if (jobId === undefined) {
				const [job] = await db.insert(jobs).values({}).returning();
				jobId = job?.id as number;
			}
			const fields = {
				title: seed.title,
				locationText: seed.locationText ?? null,
				workplace: "remote" as const,
				description: seed.description ?? "",
				payMin: seed.payMin ?? null,
				payMax: seed.payMax ?? null,
				payCurrency: seed.payCurrency ?? (seed.payMin ? "USD" : null),
			};
			const [row] = await db
				.insert(postings)
				.values({
					...fields,
					...derive(fields),
					source: seed.source ?? "jobicy",
					sourcePostingId: `s${n}-${Math.random()}`,
					jobId,
					url: `https://example.com/${n}`,
					company: "Acme",
					postedAt: new Date(Date.now() - n * 60_000),
					postedPrecision: "exact",
					firstSeenAt: new Date(),
					lastSeenAt: new Date(),
				})
				.returning({ id: postings.id });
			ids.push(row?.id as number);
			if (classify) {
				await classifyAndSave(db, [
					{
						postingId: row?.id as number,
						input: {
							...fields,
							company: "Acme",
							remoteScope: derive(fields).remoteScope,
						},
					},
				]);
			}
		}
		return ids;
	}

	const SEEDS: Seed[] = [
		{
			title: "Senior SRE",
			locationText: "Anywhere in the World",
			description: "Kubernetes and AWS. No degree required.",
			payMin: 150_000,
			payMax: 170_000,
		},
		{
			title: "SRE",
			locationText: "LATAM",
			description:
				"Terraform, AWS. Bachelor's degree in Computer Science required.",
			payMin: 90_000,
			payMax: 110_000,
		},
		{
			title: "Site Reliability Engineer",
			locationText: "USA",
			description: "Kubernetes.",
			payMin: 200_000,
			payMax: 220_000,
		},
		{
			title: "Backend Engineer",
			locationText: null,
			description: "TypeScript and Node.js.",
		},
		{
			title: "Platform Engineer",
			locationText: "Brazil",
			description: "Kubernetes.",
			payMin: 300_000,
			payMax: 300_000,
			payCurrency: "BRL",
		},
	];

	test("postings.list filters by Brazil, degree and pay, and sorts by pay", async () => {
		await add(SEEDS);
		const r = router();
		const open = await call(
			r.postings.list,
			{ scope: "all", openToBrazil: "yes" },
			cli,
		);
		expect(open.postings.map((p) => p.title).sort()).toEqual([
			"Backend Engineer",
			"Platform Engineer",
			"SRE",
			"Senior SRE",
		]);
		const noDegree = await call(
			r.postings.list,
			{
				scope: "all",
				openToBrazil: "yes",
				degree: "not-strict",
				hasPay: "yes",
			},
			cli,
		);
		expect(noDegree.postings.map((p) => p.title).sort()).toEqual([
			"Platform Engineer",
			"Senior SRE",
		]);
		const byPay = await call(
			r.postings.list,
			{ scope: "all", sort: "pay" },
			cli,
		);
		expect(byPay.postings.map((p) => p.payYearlyUsd)).toEqual([
			210_000,
			160_000,
			100_000,
			54_000,
			null,
		]);
		const rich = await call(
			r.postings.list,
			{ scope: "all", minPayUsd: 150_000 },
			cli,
		);
		expect(rich.total).toBe(2);
		expect(byPay.postings[0]).toMatchObject({ remoteScope: "us-only" });
		expect(byPay.postings[0]?.classification?.degree).toBe("unknown");
		// The classifier's degree replaced D64's (D70): "or equivalent" is soft.
		const strict = await call(
			r.postings.list,
			{ scope: "all", degree: "strict" },
			cli,
		);
		expect(strict.postings.map((p) => p.title)).toEqual(["SRE"]);
	});

	test("the skill filter finds the postings stats.topSkills counts", async () => {
		await add([
			...SEEDS,
			// "go" counts in a list, and C++ and C# end in symbols. Both read
			// the classifier's skills (D71), so they always agree.
			{ title: "Développeur", description: "Une réunion est prévue." },
			{ title: "Engineer", description: "Python, Go, C++ or C#/.NET; CI/CD" },
		]);
		const r = router();
		const top = await call(r.stats.topSkills, { scope: "all" }, cli);
		expect(top.skills.map((s) => s.skill)).toEqual(
			expect.arrayContaining(["go", "c++", "csharp", "ci-cd"]),
		);
		for (const { skill, postings: counted } of top.skills) {
			const listed = await call(
				r.postings.list,
				{ scope: "all", skill: skill.toLowerCase() },
				cli,
			);
			expect([skill, listed.total]).toEqual([skill, counted]);
		}
		await expect(
			call(r.postings.list, { scope: "all", skill: "Juggling" }, cli),
		).rejects.toThrow(/Unknown skill/);
	});

	test("stats.payByTitle groups normalised titles with medians", async () => {
		await add(SEEDS);
		const result = await call(
			router().stats.payByTitle,
			{ scope: "all", minPostings: 1, minWithPay: 0 },
			cli,
		);
		expect(result).toMatchObject({ postings: 5, withPay: 4 });
		expect(result.titles[0]).toMatchObject({
			title: "site reliability engineer",
			postings: 3,
			withPay: 3,
			coverage: 1,
			medianUsd: 160_000,
			p75Usd: 185_000,
			maxUsd: 210_000,
		});
		const open = await call(
			router().stats.payByTitle,
			{ scope: "all", minPostings: 1, minWithPay: 0, openToBrazil: "yes" },
			cli,
		);
		expect(open.titles[0]).toMatchObject({ postings: 2, medianUsd: 130_000 });
		// By default a group needs five postings with pay.
		const byDefault = await call(
			router().stats.payByTitle,
			{ scope: "all" },
			cli,
		);
		expect(byDefault.titles).toEqual([]);
	});

	test("stats.payByTitle leaves out a far outlier from the median", async () => {
		const pay = [150_000, 160_000, 170_000, 180_000, 190_000, 900_000];
		await add(
			pay.map((usd) => ({
				title: "Platform Engineer",
				payMin: usd,
				payMax: usd,
				payCurrency: "USD",
			})),
		);
		const result = await call(router().stats.payByTitle, { scope: "all" }, cli);
		expect(result.titles[0]).toMatchObject({
			title: "platform engineer",
			postings: 6,
			withPay: 5,
			outliers: 1,
			medianUsd: 170_000,
			maxUsd: 190_000,
		});
	});

	test("stats.topSkills counts the classifier's skills per posting (D70)", async () => {
		await add(SEEDS);
		await add(
			[{ title: "Kubernetes Engineer", description: "Kubernetes." }],
			false,
		);
		const result = await call(router().stats.topSkills, { scope: "all" }, cli);
		// The unclassified posting is counted apart, not in the skills.
		expect(result).toMatchObject({ postings: 5, unclassified: 1 });
		expect(result.skills[0]).toEqual({
			skill: "kubernetes",
			postings: 3,
			share: 0.6,
			medianUsd: 160_000,
		});
		expect(result.skills.map((s) => s.skill)).toEqual(
			expect.arrayContaining(["sre", "terraform", "typescript", "nodejs"]),
		);
	});

	test("stats.bySearch counts per search and source, with cap hits and pay", async () => {
		const ids = await add(SEEDS);
		const [search] = await db
			.insert(searches)
			.values({
				identifier: "sre",
				title: "sre",
				remote: "any",
				sources: [],
				maxAgeDays: 5,
				recordCap: 2,
			})
			.returning();
		const searchId = search?.id as number;
		const [run] = await db
			.insert(runs)
			.values({
				searchId,
				plugin: "jobicy.api",
				kind: "search",
				startedBy: "cli",
				status: "ok",
				recordCap: 2,
				capHit: true,
			})
			.returning();
		await db.insert(searchPostings).values(
			ids.slice(0, 2).map((postingId) => ({
				searchId,
				postingId,
				firstRunId: run?.id as number,
			})),
		);
		const result = await call(router().stats.bySearch, {}, cli);
		expect(result.matched).toMatchObject({ jobs: 2, postings: 2 });
		expect(result.all).toMatchObject({ jobs: 5, postings: 5, atLeast: false });
		expect(result.all.pay).toMatchObject({ withPay: 4, coverage: 0.8 });
		expect(result.all.pay.byCurrency).toEqual([
			{
				currency: "USD",
				postings: 3,
				median: 160_000,
				min: 100_000,
				max: 210_000,
			},
			{
				currency: "BRL",
				postings: 1,
				median: 300_000,
				min: 300_000,
				max: 300_000,
			},
		]);
		expect(result.searches).toEqual([
			expect.objectContaining({
				id: searchId,
				identifier: "sre",
				jobs: 2,
				postings: 2,
				atLeast: true,
				sources: [
					expect.objectContaining({
						source: "jobicy",
						postings: 2,
						atLeast: true,
					}),
				],
			}),
		]);
	});

	test("by default the stats and the list cover only postings an enabled search matched", async () => {
		const ids = await add(SEEDS);
		const [search] = await db
			.insert(searches)
			.values({
				identifier: "sre",
				title: "sre",
				remote: "any",
				sources: [],
				maxAgeDays: 5,
				recordCap: 2,
			})
			.returning();
		const [run] = await db
			.insert(runs)
			.values({
				plugin: "jobicy.api",
				kind: "feed_sync",
				startedBy: "cli",
				status: "ok",
				recordCap: 0,
			})
			.returning();
		await db.insert(searchPostings).values(
			ids.slice(0, 3).map((postingId) => ({
				searchId: search?.id as number,
				postingId,
				firstRunId: run?.id as number,
			})),
		);
		const r = router();
		const titles = await call(
			r.stats.payByTitle,
			{ minPostings: 1, minWithPay: 0 },
			cli,
		);
		expect(titles.postings).toBe(3);
		expect(titles.titles.map((t) => t.title)).toEqual([
			"site reliability engineer",
		]);
		expect((await call(r.stats.topSkills, {}, cli)).postings).toBe(3);
		expect((await call(r.postings.list, {}, cli)).total).toBe(3);
		expect((await call(r.postings.list, { scope: "all" }, cli)).total).toBe(5);

		await db.update(searches).set({ enabled: false });
		expect((await call(r.stats.topSkills, {}, cli)).postings).toBe(0);
		expect((await call(r.stats.bySearch, {}, cli)).matched.postings).toBe(0);
	});

	test("sql.query returns rows, limits them, and refuses writes", async () => {
		await add(SEEDS);
		const r = router();
		const result = await call(
			r.sql.query,
			{
				sql: "select title, pay_yearly_usd, first_seen_at from postings order by id",
			},
			cli,
		);
		expect(result.columns).toEqual([
			"title",
			"pay_yearly_usd",
			"first_seen_at",
		]);
		expect(result).toMatchObject({ rowCount: 5, truncated: false });
		expect(typeof result.rows[0]?.first_seen_at).toBe("string");

		const many = await call(
			r.sql.query,
			{ sql: "select g from generate_series(1, 1500) as g" },
			cli,
		);
		expect(many).toMatchObject({ rowCount: 1000, truncated: true });

		const wide = await call(
			r.sql.query,
			{
				sql: "select g, repeat('x', 200) as pad from generate_series(1, 500) as g",
			},
			cli,
		);
		expect(wide.truncated).toBe(true);
		expect(wide.rowCount).toBeLessThan(500);
		expect(wide.note).toContain(`Result cut to ${wide.rowCount} of 500 rows`);
		expect(JSON.stringify(wide.rows).length).toBeLessThanOrEqual(40_000);

		for (const statement of [
			"delete from postings",
			"select 1; delete from postings",
		]) {
			const error = await call(r.sql.query, { sql: statement }, cli).catch(
				(e: unknown) => e,
			);
			expect(error).toBeInstanceOf(ORPCError);
			expect((error as ORPCError<string, unknown>).code).toBe("BAD_REQUEST");
		}
		const bad = await call(
			r.sql.query,
			{ sql: "select nope from postings" },
			cli,
		).catch((e: unknown) => e);
		expect((bad as Error).message).toContain("nope");

		const off = await call(
			router(false).sql.query,
			{ sql: "select 1" },
			cli,
		).catch((e: unknown) => e);
		expect((off as ORPCError<string, unknown>).code).toBe(
			"SERVICE_UNAVAILABLE",
		);
	});
});
