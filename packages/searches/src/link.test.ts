// The rules are pure and always run. `writeLinks` runs against a real Postgres
// named by TEST_DATABASE_URL, for example
//   TEST_DATABASE_URL=postgres://postgres:<password>@127.0.0.1:<port>/postgres
// in a database of its own, with the tables created from the Drizzle tables;
// the database is dropped after.
// Without the variable, those tests are skipped.

import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	type LinkPosting,
	type LinkSearch,
	postingsToLink,
	titleMatches,
	writeLinks,
} from "./link.ts";
import { searches, searchPostings } from "./tables.ts";

const NOW = new Date("2026-11-21T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

const search: LinkSearch = {
	title: "Senior Backend Engineer",
	remote: "any",
	maxAgeDays: 5,
};

let nextId = 1;
function posting(over: Partial<LinkPosting> = {}): LinkPosting {
	return {
		id: nextId++,
		title: "Senior Backend Engineer",
		workplace: "remote",
		postedAt: new Date(NOW.getTime() - DAY_MS),
		fromFeed: false,
		...over,
	};
}

function linked(s: LinkSearch, postings: LinkPosting[]): number[] {
	return postingsToLink(s, postings, NOW).map((p) => p.id);
}

describe("postingsToLink", () => {
	it("drops a posting older than the maximum age and keeps one inside it", () => {
		const old = posting({ postedAt: new Date(NOW.getTime() - 6 * DAY_MS) });
		const edge = posting({ postedAt: new Date(NOW.getTime() - 5 * DAY_MS) });
		const fresh = posting();
		expect(linked(search, [old, edge, fresh])).toEqual([edge.id, fresh.id]);
	});

	it("links a posting with no date", () => {
		const undated = posting({ postedAt: null });
		expect(linked(search, [undated])).toEqual([undated.id]);
	});

	it("with remote `only`, keeps remote and unknown, drops hybrid and onsite", () => {
		const only: LinkSearch = { ...search, remote: "only" };
		const remote = posting({ workplace: "remote" });
		const unknown = posting({ workplace: "unknown" });
		const hybrid = posting({ workplace: "hybrid" });
		const onsite = posting({ workplace: "onsite" });
		expect(linked(only, [remote, unknown, hybrid, onsite])).toEqual([
			remote.id,
			unknown.id,
		]);
	});

	it("with remote `any`, drops no workplace label", () => {
		const all = (["remote", "unknown", "hybrid", "onsite"] as const).map(
			(workplace) => posting({ workplace }),
		);
		expect(linked(search, all)).toEqual(all.map((p) => p.id));
	});

	it("never drops a posting for its location", () => {
		const inSaoPaulo: LinkSearch = { ...search, location: "São Paulo, Brazil" };
		const elsewhere = posting({ locationText: "Berlin, Germany" });
		const none = posting({ locationText: null });
		expect(linked(inSaoPaulo, [elsewhere, none])).toEqual([
			elsewhere.id,
			none.id,
		]);
	});

	it("matches a feed posting's title words in any order, ignoring case", () => {
		const reordered = posting({
			fromFeed: true,
			title: "Backend engineer (SENIOR), Payments",
		});
		expect(linked(search, [reordered])).toEqual([reordered.id]);
	});

	it("drops a feed posting missing a title word, but not a search plugin's", () => {
		const feed = posting({ fromFeed: true, title: "Backend Engineer" });
		const plugin = posting({ fromFeed: false, title: "Backend Engineer" });
		expect(linked(search, [feed, plugin])).toEqual([plugin.id]);
	});

	it("does not match a title word inside a longer word", () => {
		const feed = posting({
			fromFeed: true,
			title: "Seniority Backend Engineers",
		});
		expect(linked(search, [feed])).toEqual([]);
	});
});

describe("titleMatches", () => {
	const matches = (searchTitle: string, postingTitles: string[]) =>
		postingTitles.filter((title) => titleMatches(searchTitle, title));

	it("needs every word of the search, whole, in any order", () => {
		expect(
			matches("Platform Engineer", [
				"Senior Platform Engineer",
				"Engineer, Data Platform",
				"Platform Engineering Manager",
				"Platform Product Manager",
				"Software Engineer",
			]),
		).toEqual(["Senior Platform Engineer", "Engineer, Data Platform"]);
	});

	it("does not match a word inside a longer word", () => {
		expect(
			matches("Engineer", ["Engineering Manager", "Reengineer", "Engineer"]),
		).toEqual(["Engineer"]);
		expect(matches("Head SRE", ["Head of Sales", "Spreadsheet Head"])).toEqual(
			[],
		);
	});

	it("reads SRE and Site Reliability Engineer as the same", () => {
		expect(
			matches("SRE", [
				"Site Reliability Engineer",
				"Senior Site Reliability Engineers",
				"Director, Site Reliability Engineering",
				"Site Reliability Lead",
				"Reliability Engineer",
			]),
		).toEqual([
			"Site Reliability Engineer",
			"Senior Site Reliability Engineers",
			"Director, Site Reliability Engineering",
		]);
		expect(
			matches("Site Reliability Engineer", [
				"Sr. SRE (Kubernetes)",
				"SRE Manager",
				"Site Reliability Engineer II",
				"Reliability Engineer",
			]),
		).toEqual([
			"Sr. SRE (Kubernetes)",
			"SRE Manager",
			"Site Reliability Engineer II",
		]);
	});

	it("leaves small words of the search out and joins other abbreviations", () => {
		expect(
			matches("Head of SRE", [
				"Head SRE",
				"Head of Site Reliability Engineering",
				"Head of Platform",
			]),
		).toEqual(["Head SRE", "Head of Site Reliability Engineering"]);
		expect(
			matches("Senior Backend Engineer", [
				"Sr. Back-End Engineer",
				"Back End Engineer",
				"Senior Back-end Engineers",
			]),
		).toEqual(["Sr. Back-End Engineer", "Senior Back-end Engineers"]);
		expect(
			matches("Sr Platform Engineer", [
				"Snr. Platform Engineer",
				"Engineer, Compute Platforms",
			]),
		).toEqual(["Snr. Platform Engineer"]);
		expect(matches("ML Engineer", ["Machine Learning Engineer"])).toEqual([
			"Machine Learning Engineer",
		]);
	});

	it("never matches unrelated roles", () => {
		expect(
			matches("Site Reliability Engineer", [
				"Accounting Manager",
				"Account Manager",
				"Data Engineer",
			]),
		).toEqual([]);
	});
});

const URL = process.env.TEST_DATABASE_URL;
if (!URL) {
	process.stderr.write(
		"link.test.ts: writeLinks tests skipped, TEST_DATABASE_URL is not set (needs a throwaway Postgres)\n",
	);
}
const DATABASE = `searches_test_${process.pid}`;

function adminClient(): postgres.Sql {
	return postgres(URL as string, { max: 1, onnotice: () => {} });
}

/** Drops the test database once every connection to it is closed. */
async function dropDatabase(): Promise<void> {
	const admin = adminClient();
	await admin.unsafe(`drop database if exists ${DATABASE} with (force)`);
	await admin.end();
}

describe.skipIf(!URL)("writeLinks (Postgres)", () => {
	let client: postgres.Sql;
	let db: PostgresJsDatabase;

	beforeAll(async () => {
		const admin = adminClient();
		await admin.unsafe(`drop database if exists ${DATABASE}`);
		await admin.unsafe(`create database ${DATABASE}`);
		await admin.end();
		client = postgres(URL as string, {
			max: 2,
			onnotice: () => {},
			database: DATABASE,
		});
		db = drizzle(client);
		const statements = await generateMigration(
			generateDrizzleJson({}),
			generateDrizzleJson({ searches, searchPostings }),
		);
		for (const statement of statements) await db.execute(sql.raw(statement));
	});

	afterAll(async () => {
		await client?.end({ timeout: 5 });
		await dropDatabase();
	});

	it("writes each link once and keeps the first run that made it", async () => {
		const [row] = await db
			.insert(searches)
			.values({
				identifier: "backend",
				title: "Senior Backend Engineer",
				remote: "only",
				maxAgeDays: 5,
				recordCap: 50,
			})
			.returning({ id: searches.id });
		if (!row) throw new Error("no search");

		expect(
			await writeLinks(db, {
				searchId: row.id,
				postingIds: [10, 11, 11],
				runId: 1,
			}),
		).toBe(2);
		expect(
			await writeLinks(db, {
				searchId: row.id,
				postingIds: [11, 12],
				runId: 2,
			}),
		).toBe(1);
		expect(
			await writeLinks(db, { searchId: row.id, postingIds: [], runId: 3 }),
		).toBe(0);

		const rows = await db
			.select()
			.from(searchPostings)
			.orderBy(searchPostings.postingId);
		expect(rows).toEqual([
			{ searchId: row.id, postingId: 10, firstRunId: 1 },
			{ searchId: row.id, postingId: 11, firstRunId: 1 },
			{ searchId: row.id, postingId: 12, firstRunId: 2 },
		]);
	});
});
