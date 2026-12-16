// `findByLink` (L17) against a real Postgres named by TEST_DATABASE_URL (see
// store.test.ts); skipped when it is not set. `linkVariants` needs none.

import { randomBytes } from "node:crypto";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { findByLink, pageKey } from "./find.ts";
import { jobs, postingOrigins, rawPostings, rawRetention } from "./tables.ts";

const databaseUrl = process.env.TEST_DATABASE_URL ?? "";

describe("pageKey", () => {
	it("drops the scheme, fragment, trailing slash and tracking parameters, and sorts the rest", () => {
		expect(
			pageKey("https://Himalayas.app/companies/x/jobs/y/?utm_source=api#top"),
		).toBe("himalayas.app/companies/x/jobs/y");
		expect(pageKey("http://himalayas.app/companies/x/jobs/y")).toBe(
			"himalayas.app/companies/x/jobs/y",
		);
		expect(pageKey("https://example.com/jobs?b=2&a=1&gh_src=x")).toBe(
			"example.com/jobs?a=1&b=2",
		);
	});

	it("keeps a parameter that names the page", () => {
		expect(pageKey("https://example.com/jobs?id=1")).not.toBe(
			pageKey("https://example.com/jobs?id=2"),
		);
	});

	it("is null for anything that is not an http or https address", () => {
		expect(pageKey("not a link")).toBeNull();
		expect(pageKey("ftp://example.com/x")).toBeNull();
	});
});

describe.skipIf(!databaseUrl)("findByLink against Postgres", () => {
	const schema = `find_test_${randomBytes(4).toString("hex")}`;
	let client: postgres.Sql;
	let db: PostgresJsDatabase;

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
			generateDrizzleJson({ jobs, rawPostings, postingOrigins, rawRetention }),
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
			"truncate posting_origins, raw_postings, raw_retention, jobs restart identity",
		);
	});

	async function store(row: {
		source: string;
		sourcePostingId: string;
		url: string;
		applyUrl?: string | null;
		expired?: boolean;
	}): Promise<number> {
		const [job] = await db.insert(jobs).values({}).returning();
		const now = new Date("2026-12-01T00:00:00Z");
		const [posting] = await db
			.insert(rawPostings)
			.values({
				source: row.source,
				sourcePostingId: row.sourcePostingId,
				jobId: job?.id as number,
				url: row.url,
				applyUrl: row.applyUrl ?? null,
				title: `Job ${row.sourcePostingId}`,
				company: "Acme Bank",
				workplace: "remote",
				description: row.expired ? "" : "What you will do",
				firstSeenAt: now,
				lastSeenAt: now,
				expiredAt: row.expired ? now : null,
			})
			.returning({ id: rawPostings.id });
		return posting?.id as number;
	}

	it("finds a Greenhouse job by its board link, whatever page address it was stored with", async () => {
		const id = await store({
			source: "greenhouse",
			sourcePostingId: "acmebank:4000000001",
			url: "https://acmebank.example/carreiras?gh_jid=4000000001",
		});
		await store({
			source: "greenhouse",
			sourcePostingId: "acmebank:4000000002",
			url: "https://job-boards.greenhouse.io/acmebank/jobs/4000000002",
		});
		const found = await findByLink(
			db,
			"https://job-boards.greenhouse.io/acmebank/jobs/4000000001",
		);
		expect(found).toEqual([
			{
				id,
				source: "greenhouse",
				title: "Job acmebank:4000000001",
				company: "Acme Bank",
				url: "https://acmebank.example/carreiras?gh_jid=4000000001",
				applyUrl: null,
				matchedBy: "ats",
				expired: false,
			},
		]);
		// The same job through a careers page link with gh_jid.
		const viaJid = await findByLink(
			db,
			"https://example.com/jobs?gh_jid=4000000001",
		);
		expect(viaJid.map((p) => p.id)).toEqual([id]);
	});

	it("finds Lever and Ashby jobs by their UUID, in any case", async () => {
		const lever = await store({
			source: "lever",
			sourcePostingId: "0b4e3c3a-1111-4222-8333-944445555666",
			url: "https://jobs.lever.co/acme/0b4e3c3a-1111-4222-8333-944445555666",
		});
		const ashby = await store({
			source: "ashby",
			sourcePostingId: "00000000-0000-4000-8000-000000000001",
			url: "https://jobs.ashbyhq.com/examplecorp/00000000-0000-4000-8000-000000000001",
		});
		expect(
			(
				await findByLink(
					db,
					"https://jobs.lever.co/acme/0B4E3C3A-1111-4222-8333-944445555666/apply",
				)
			).map((p) => p.id),
		).toEqual([lever]);
		expect(
			(
				await findByLink(
					db,
					"https://jobs.ashbyhq.com/examplecorp/00000000-0000-4000-8000-000000000001/application",
				)
			).map((p) => p.id),
		).toEqual([ashby]);
	});

	it("finds any other source by the same page or apply address, and marks expired rows", async () => {
		const himalayas = await store({
			source: "himalayas",
			sourcePostingId: "h1",
			url: "https://himalayas.app/companies/acme/jobs/sre?utm_source=api",
		});
		const viaApply = await store({
			source: "remotive",
			sourcePostingId: "r1",
			url: "https://remotive.com/jobs/1",
			applyUrl: "https://acme.example/careers/sre/",
			expired: true,
		});
		expect(
			(
				await findByLink(db, "https://himalayas.app/companies/acme/jobs/sre")
			).map((p) => p.id),
		).toEqual([himalayas]);
		const [found] = await findByLink(db, "https://acme.example/careers/sre");
		expect(found).toMatchObject({
			id: viaApply,
			matchedBy: "url",
			expired: true,
		});
	});

	it("puts the ATS job before page matches and finds nothing for an unknown address", async () => {
		const page = await store({
			source: "himalayas",
			sourcePostingId: "h2",
			url: "https://job-boards.greenhouse.io/acmebank/jobs/4000000004",
		});
		const ats = await store({
			source: "greenhouse",
			sourcePostingId: "acmebank:4000000004",
			url: "https://job-boards.greenhouse.io/acmebank/jobs/4000000004",
		});
		const found = await findByLink(
			db,
			"https://job-boards.greenhouse.io/acmebank/jobs/4000000004",
		);
		expect(found.map((p) => [p.id, p.matchedBy])).toEqual([
			[ats, "ats"],
			[page, "url"],
		]);
		expect(await findByLink(db, "https://nowhere.example/x")).toEqual([]);
		// Same path, another job named by a parameter: not the same page.
		await store({
			source: "ciklum",
			sourcePostingId: "k1",
			url: "https://careers.example/jobs?jobId=1",
		});
		expect(
			await findByLink(db, "https://careers.example/jobs?jobId=2"),
		).toEqual([]);
		expect(await findByLink(db, "not a link")).toEqual([]);
		// Many jobs on one path: the one the link names is found past the first 20.
		for (let n = 3; n <= 30; n++) {
			await store({
				source: "ciklum",
				sourcePostingId: `k${n}`,
				url: `https://careers.example/jobs?jobId=${n}`,
			});
		}
		const [deep] = await findByLink(
			db,
			"https://Careers.example/jobs/?jobId=30",
		);
		expect(deep?.url).toBe("https://careers.example/jobs?jobId=30");
		// A stored address with an upper-case host is the same page.
		await store({
			source: "ciklum",
			sourcePostingId: "upper",
			url: "https://JOBS.Example.org/role/7",
		});
		expect(
			(await findByLink(db, "https://jobs.example.org/role/7")).map(
				(p) => p.url,
			),
		).toEqual(["https://JOBS.Example.org/role/7"]);
	});
});
