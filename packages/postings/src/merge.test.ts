// Exact-link merging (D34, D51). The link readers are pure; the merge runs
// against a real Postgres from TEST_DATABASE_URL, in its own schema, and is
// skipped when that is not set (see store.test.ts).

import { randomBytes } from "node:crypto";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { asc, count } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	atsIdentity,
	atsJobOf,
	atsJobsOf,
	mergeAllExactLinks,
} from "./merge.ts";
import type { Posting } from "./shape.ts";
import { type StorePlugin, storeRecords } from "./store.ts";
import { jobs, postingOrigins, rawPostings } from "./tables.ts";

const LEVER_ID = "0b6a7c1e-2f3d-4e5f-8a9b-0c1d2e3f4a5b";
const ASHBY_ID = "9f8e7d6c-5b4a-4321-8fed-cba987654321";

describe("atsJobOf", () => {
	it.each([
		[
			"https://boards.greenhouse.io/examplecorp/jobs/7012345?gh_src=linkedin",
			{ system: "greenhouse", slug: "examplecorp", id: "7012345" },
		],
		[
			"https://job-boards.greenhouse.io/ExampleCorp/jobs/7012345",
			{ system: "greenhouse", slug: "examplecorp", id: "7012345" },
		],
		[
			"https://job-boards.eu.greenhouse.io/examplecorp/jobs/7012345",
			{ system: "greenhouse", slug: "examplecorp", id: "7012345" },
		],
		[
			"https://boards.greenhouse.io/embed/job_app?for=examplecorp&token=7012345",
			{ system: "greenhouse", slug: "examplecorp", id: "7012345" },
		],
		[
			"https://boards-api.greenhouse.io/v1/boards/examplecorp/jobs/7012345",
			{ system: "greenhouse", slug: "examplecorp", id: "7012345" },
		],
		[
			"https://www.example.com/careers/job?gh_jid=7012345",
			{ system: "greenhouse", slug: null, id: "7012345" },
		],
		[
			`https://jobs.lever.co/acme/${LEVER_ID}/apply?lever-source=LinkedIn`,
			{ system: "lever", slug: "acme", id: LEVER_ID },
		],
		[
			`https://jobs.eu.lever.co/acme/${LEVER_ID.toUpperCase()}`,
			{ system: "lever", slug: "acme", id: LEVER_ID },
		],
		[
			`https://jobs.ashbyhq.com/acme/${ASHBY_ID}/application?utm_source=x`,
			{ system: "ashby", slug: "acme", id: ASHBY_ID },
		],
		[
			`https://acme.com/careers?ashby_jid=${ASHBY_ID}`,
			{ system: "ashby", slug: null, id: ASHBY_ID },
		],
		[
			`https://www.linkedin.com/jobs/view/externalApply/1?url=${encodeURIComponent("https://boards.greenhouse.io/examplecorp/jobs/7012345")}`,
			{ system: "greenhouse", slug: "examplecorp", id: "7012345" },
		],
	])("reads %s", (link, expected) => {
		expect(atsJobOf(link)).toEqual(expected);
	});

	it.each([
		null,
		"",
		"not a url",
		"https://boards.greenhouse.io/examplecorp",
		"https://jobs.lever.co/acme",
		"https://jobs.lever.co/acme/not-a-uuid",
		"https://careers.example.com/jobs/123?source=linkedin",
		"https://www.linkedin.com/jobs/view/4100000001",
		"ftp://boards.greenhouse.io/examplecorp/jobs/7012345",
	])("finds nothing in %s", (link) => {
		expect(atsJobOf(link)).toBeNull();
	});
});

describe("atsIdentity", () => {
	it("gives ats:<system>:<slug>:<job id>, from the link or the ATS posting's key", () => {
		expect(
			atsIdentity({
				source: "linkedin",
				sourcePostingId: "4100000001",
				url: "https://www.linkedin.com/jobs/view/4100000001/",
				applyUrl: "https://boards.greenhouse.io/examplecorp/jobs/7012345",
			}),
		).toBe("ats:greenhouse:examplecorp:7012345");
		expect(
			atsIdentity({
				source: "greenhouse",
				sourcePostingId: "examplecorp:7012345",
				url: "https://example.com/careers?gh_jid=7012345",
				applyUrl: null,
			}),
		).toBe("ats:greenhouse:examplecorp:7012345");
		expect(
			atsIdentity({
				source: "himalayas",
				sourcePostingId: "x",
				url: "https://himalayas.app/jobs/x",
				applyUrl: "https://example.com/careers?gh_jid=7012345",
			}),
		).toBe("ats:greenhouse:_:7012345");
		expect(
			atsIdentity({
				source: "linkedin",
				sourcePostingId: "1",
				url: "https://www.linkedin.com/jobs/view/1/",
				applyUrl: null,
			}),
		).toBeNull();
	});

	it("lists one job once when the key and the links agree", () => {
		expect(
			atsJobsOf({
				source: "lever",
				sourcePostingId: LEVER_ID,
				url: `https://jobs.lever.co/acme/${LEVER_ID}`,
				applyUrl: `https://jobs.lever.co/acme/${LEVER_ID}/apply`,
			}),
		).toEqual([{ system: "lever", slug: "acme", id: LEVER_ID }]);
	});
});

// ---- against Postgres --------------------------------------------------

const URL_VARIABLE = "TEST_DATABASE_URL";
const databaseUrl = process.env[URL_VARIABLE] ?? "";

type Raw = {
	id: string;
	title?: string;
	url?: string;
	apply?: string | null;
	provider?: string;
};

function fakePlugin(name: string, source: string): StorePlugin {
	return {
		name,
		source,
		normalize(raw): Posting {
			const r = raw as Raw;
			return {
				source,
				sourcePostingId: r.id,
				url: r.url ?? `https://jobs.example.com/${source}/${r.id}`,
				applyUrl: r.apply ?? null,
				title: r.title ?? "Staff Engineer",
				company: "Example Corp",
				locationText: "Remote",
				workplace: "remote",
				postedAt: null,
				postedPrecision: null,
				payMin: null,
				payMax: null,
				payCurrency: null,
				payText: null,
				description: "Plain text.",
			};
		},
	};
}

const linkedinBrightData = fakePlugin("linkedin.brightdata", "linkedin");
const linkedinApify = fakePlugin("linkedin.apify", "linkedin");
const greenhouse = fakePlugin("greenhouse.api", "greenhouse");
const lever = fakePlugin("lever.api", "lever");

describe.skipIf(!databaseUrl)(
	`merging jobs against Postgres (${URL_VARIABLE})`,
	() => {
		const schema = `merge_test_${randomBytes(4).toString("hex")}`;
		let client: postgres.Sql;
		let db: PostgresJsDatabase;
		let runId = 0;

		beforeAll(async () => {
			const admin = postgres(databaseUrl, { max: 1, onnotice: () => {} });
			await admin.unsafe(`create schema ${schema}`);
			await admin.end();
			client = postgres(databaseUrl, {
				max: 2,
				onnotice: () => {},
				connection: { search_path: schema },
			});
			db = drizzle(client);
			const statements = await generateMigration(
				generateDrizzleJson({}),
				generateDrizzleJson({ jobs, rawPostings, postingOrigins }),
			);
			for (const statement of statements) {
				await client.unsafe(statement.replaceAll('"public".', ""));
			}
		});

		afterAll(async () => {
			if (!client) return;
			await client.unsafe(`drop schema ${schema} cascade`);
			await client.end({ timeout: 5 });
		});

		beforeEach(async () => {
			await client.unsafe(
				"truncate posting_origins, raw_postings, jobs restart identity",
			);
		});

		function store(plugin: StorePlugin, ...records: Raw[]) {
			runId += 1;
			return storeRecords(db, { plugin, runId, records });
		}

		async function state() {
			const rows = await db
				.select({
					id: rawPostings.id,
					source: rawPostings.source,
					jobId: rawPostings.jobId,
				})
				.from(rawPostings)
				.orderBy(asc(rawPostings.id));
			const [j] = await db.select({ n: count() }).from(jobs);
			const [o] = await db.select({ n: count() }).from(postingOrigins);
			return { postings: rows, jobs: j?.n, origins: o?.n };
		}

		const GH_LINK =
			"https://boards.greenhouse.io/examplecorp/jobs/7012345?gh_src=linkedin";

		it("stores one LinkedIn posting fetched through two providers once, with an origin each", async () => {
			await store(linkedinBrightData, { id: "4100000001", provider: "bd" });
			await store(linkedinApify, { id: "4100000001", provider: "apify" });
			expect(await state()).toEqual({
				postings: [{ id: 1, source: "linkedin", jobId: 1 }],
				jobs: 1,
				origins: 2,
			});
		});

		it("joins a LinkedIn posting to the stored Greenhouse job its apply link points at", async () => {
			await store(greenhouse, {
				id: "examplecorp:7012345",
				url: "https://job-boards.greenhouse.io/examplecorp/jobs/7012345",
			});
			await store(linkedinBrightData, { id: "4100000001", apply: GH_LINK });
			expect(await state()).toMatchObject({
				postings: [
					{ id: 1, source: "greenhouse", jobId: 1 },
					{ id: 2, source: "linkedin", jobId: 1 },
				],
				jobs: 1,
			});
		});

		it("joins them the other way round: Greenhouse stored after LinkedIn", async () => {
			await store(linkedinApify, { id: "4100000001", apply: GH_LINK });
			await store(greenhouse, {
				id: "examplecorp:7012345",
				url: "https://www.example.com/careers?gh_jid=7012345",
			});
			expect(await state()).toMatchObject({
				postings: [
					{ id: 1, source: "linkedin", jobId: 1 },
					{ id: 2, source: "greenhouse", jobId: 1 },
				],
				jobs: 1,
			});
		});

		it("ignores an expired row when looking for what to join, and joins it when it returns", async () => {
			await store(linkedinApify, { id: "4100000001", apply: GH_LINK });
			await client.unsafe(
				"update raw_postings set expired_at = now(), description = ''",
			);
			await store(greenhouse, {
				id: "examplecorp:7012345",
				url: "https://job-boards.greenhouse.io/examplecorp/jobs/7012345",
			});
			// The expired pointer is not looked at: two jobs.
			expect(await state()).toMatchObject({
				postings: [
					{ id: 1, source: "linkedin", jobId: 1 },
					{ id: 2, source: "greenhouse", jobId: 2 },
				],
				jobs: 2,
			});
			// Listed again, it is live and joins the Greenhouse job.
			await store(linkedinApify, { id: "4100000001", apply: GH_LINK });
			expect(await state()).toMatchObject({
				postings: [
					{ id: 1, source: "linkedin", jobId: 1 },
					{ id: 2, source: "greenhouse", jobId: 1 },
				],
				jobs: 1,
			});
		});

		it("joins a Lever job, and leaves a different or longer job ID apart", async () => {
			await store(lever, {
				id: LEVER_ID,
				url: `https://jobs.lever.co/acme/${LEVER_ID}`,
			});
			await store(greenhouse, { id: "examplecorp:70123456" });
			await store(
				linkedinBrightData,
				{ id: "1", apply: `https://jobs.lever.co/acme/${LEVER_ID}/apply` },
				{ id: "2", apply: GH_LINK },
				{ id: "3", apply: "https://careers.example.com/jobs/7012345" },
			);
			const { postings: rows, jobs: jobCount } = await state();
			const job = (source: string, n = 0) =>
				rows.filter((r) => r.source === source)[n]?.jobId;
			expect(job("linkedin", 0)).toBe(job("lever"));
			expect(job("linkedin", 1)).not.toBe(job("greenhouse"));
			expect(jobCount).toBe(4);
		});

		it("is safe to repeat", async () => {
			await store(greenhouse, { id: "examplecorp:7012345" });
			await store(linkedinBrightData, { id: "4100000001", apply: GH_LINK });
			await store(linkedinBrightData, { id: "4100000001", apply: GH_LINK });
			await store(greenhouse, { id: "examplecorp:7012345" });
			expect((await state()).jobs).toBe(1);
		});

		it("backfills postings stored before merging existed", async () => {
			// Rows written directly, each with its own job, as before merging.
			for (const [source, id, apply] of [
				["linkedin", "4100000001", GH_LINK],
				["greenhouse", "examplecorp:7012345", null],
				["linkedin", "4100000002", null],
			] as const) {
				const [job] = await db
					.insert(jobs)
					.values({})
					.returning({ id: jobs.id });
				await db.insert(rawPostings).values({
					...(fakePlugin("x.y", source).normalize({ id, apply }) as Posting),
					jobId: job?.id as number,
					firstSeenAt: new Date(),
					lastSeenAt: new Date(),
				} as typeof rawPostings.$inferInsert);
			}
			expect(await mergeAllExactLinks(db)).toEqual({ checked: 2, merged: 1 });
			expect(await state()).toMatchObject({
				postings: [
					{ id: 1, jobId: 1 },
					{ id: 2, jobId: 1 },
					{ id: 3, jobId: 3 },
				],
				jobs: 2,
			});
			expect(await mergeAllExactLinks(db)).toEqual({ checked: 2, merged: 0 });
		});
	},
);
