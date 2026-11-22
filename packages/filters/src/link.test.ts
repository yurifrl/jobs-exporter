// The rules are pure and always run. `writeLinks` runs against a real Postgres
// named by TEST_DATABASE_URL, for example
//   TEST_DATABASE_URL=postgres://postgres:<password>@127.0.0.1:<port>/postgres
// in a database of its own, with the tables created from the Drizzle tables;
// the database is dropped after.
// Without the variable, those tests are skipped.

import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	type LinkFilter,
	type LinkPosting,
	postingsToLink,
	removePostings,
	titleMatches,
	writeLinks,
} from "./link.ts";
import { filterDismissals, filterPostings, filters } from "./tables.ts";

const filter: LinkFilter = {
	title: "Senior Backend Engineer",
	workplace: "any",
};

let nextId = 1;
function posting(over: Partial<LinkPosting> = {}): LinkPosting {
	return {
		id: nextId++,
		title: "Senior Backend Engineer",
		workplace: "remote",
		fromFeed: false,
		...over,
	};
}

function linked(f: LinkFilter, postings: LinkPosting[]): number[] {
	return postingsToLink(f, postings).map((p) => p.id);
}

describe("postingsToLink", () => {
	it("has no age rule: a posting's date is not even an input", () => {
		const undated = posting();
		expect(linked(filter, [undated])).toEqual([undated.id]);
	});

	it("with workplace `remote`, keeps remote and unknown, drops hybrid and onsite", () => {
		const only: LinkFilter = { ...filter, workplace: "remote" };
		const remote = posting({ workplace: "remote" });
		const unknown = posting({ workplace: "unknown" });
		const hybrid = posting({ workplace: "hybrid" });
		const onsite = posting({ workplace: "onsite" });
		expect(linked(only, [remote, unknown, hybrid, onsite])).toEqual([
			remote.id,
			unknown.id,
		]);
	});

	it("drops hybrid and onsite from a search plugin too, with workplace `remote`", () => {
		const only: LinkFilter = { ...filter, workplace: "remote" };
		const hybrid = posting({ workplace: "hybrid", fromFeed: false });
		expect(linked(only, [hybrid])).toEqual([]);
	});

	it("with workplace `any`, drops no workplace label", () => {
		const all = (["remote", "unknown", "hybrid", "onsite"] as const).map(
			(workplace) => posting({ workplace }),
		);
		expect(linked(filter, all)).toEqual(all.map((p) => p.id));
	});

	it("never drops a posting for its location", () => {
		const inSaoPaulo: LinkFilter = { ...filter };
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
		const [match] = postingsToLink(filter, [reordered]);
		expect(match?.id).toBe(reordered.id);
		expect(match?.loose).toBe(false);
	});

	it("drops a feed posting missing a title word, and links a search plugin's as loose", () => {
		const feed = posting({ fromFeed: true, title: "Backend Engineer" });
		const plugin = posting({ fromFeed: false, title: "Backend Engineer" });
		const matching = posting({ fromFeed: false });
		const result = postingsToLink(filter, [feed, plugin, matching]);
		expect(result.map((p) => [p.id, p.loose])).toEqual([
			[plugin.id, true],
			[matching.id, false],
		]);
	});

	it("does not match a title word inside a longer word", () => {
		const feed = posting({
			fromFeed: true,
			title: "Seniority Backend Engineers",
		});
		expect(linked(filter, [feed])).toEqual([]);
	});

	it("links every posting for a filter with an empty title", () => {
		const everything: LinkFilter = { title: "", workplace: "any" };
		const feed = posting({ fromFeed: true, title: "Cook" });
		expect(linked(everything, [feed])).toEqual([feed.id]);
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
const DATABASE = `filters_test_${process.pid}`;

function adminClient(): postgres.Sql {
	return postgres(URL as string, { max: 1, onnotice: () => {} });
}

/** Drops the test database once every connection to it is closed. */
async function dropDatabase(): Promise<void> {
	const admin = adminClient();
	await admin.unsafe(`drop database if exists ${DATABASE} with (force)`);
	await admin.end();
}

describe.skipIf(!URL)("writeLinks and removePostings (Postgres)", () => {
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
			generateDrizzleJson({ filters, filterPostings, filterDismissals }),
		);
		for (const statement of statements) await db.execute(sql.raw(statement));
	});

	afterAll(async () => {
		await client?.end({ timeout: 5 });
		await dropDatabase();
	});

	async function newFilter(): Promise<number> {
		const [row] = await db
			.insert(filters)
			.values({
				title: "Senior Backend Engineer",
				workplace: "remote",
				maxAgeDays: 1,
				cap: 250,
			})
			.returning({ id: filters.id });
		if (!row) throw new Error("no filter");
		return row.id;
	}

	it("writes each link once and keeps the first run that made it", async () => {
		const filterId = await newFilter();

		expect(
			await writeLinks(db, {
				filterId,
				postings: [{ id: 10 }, { id: 11, loose: true }, { id: 11 }],
				runId: 1,
			}),
		).toBe(2);
		expect(
			await writeLinks(db, {
				filterId,
				postings: [{ id: 11 }, { id: 12 }],
				runId: 2,
			}),
		).toBe(1);
		expect(await writeLinks(db, { filterId, postings: [], runId: 3 })).toBe(0);

		const rows = await db
			.select()
			.from(filterPostings)
			.where(eq(filterPostings.filterId, filterId))
			.orderBy(filterPostings.postingId);
		expect(rows).toEqual([
			{ filterId, postingId: 10, firstRunId: 1, loose: false },
			{ filterId, postingId: 11, firstRunId: 1, loose: true },
			{ filterId, postingId: 12, firstRunId: 2, loose: false },
		]);
	});

	it("removes every posting of a filter and does not link a removed one again", async () => {
		const filterId = await newFilter();
		const other = await newFilter();
		await writeLinks(db, {
			filterId,
			postings: [{ id: 20 }, { id: 21 }],
			runId: 1,
		});
		await writeLinks(db, { filterId: other, postings: [{ id: 20 }], runId: 1 });

		expect(await removePostings(db, filterId)).toBe(2);
		expect(await removePostings(db, filterId)).toBe(0);

		// 20 and 21 are dismissed for this filter; 22 is not. The other
		// filter keeps its link and can link 21.
		expect(
			await writeLinks(db, {
				filterId,
				postings: [{ id: 20 }, { id: 21 }, { id: 22 }],
				runId: 2,
			}),
		).toBe(1);
		expect(
			await writeLinks(db, {
				filterId: other,
				postings: [{ id: 21 }],
				runId: 2,
			}),
		).toBe(1);
		const mine = await db
			.select({ postingId: filterPostings.postingId })
			.from(filterPostings)
			.where(eq(filterPostings.filterId, filterId));
		expect(mine).toEqual([{ postingId: 22 }]);
		const dismissed = await db
			.select({ postingId: filterDismissals.postingId })
			.from(filterDismissals)
			.where(eq(filterDismissals.filterId, filterId))
			.orderBy(filterDismissals.postingId);
		expect(dismissed).toEqual([{ postingId: 20 }, { postingId: 21 }]);
	});

	it("deleting a filter takes its links and dismissals with it", async () => {
		const filterId = await newFilter();
		await writeLinks(db, { filterId, postings: [{ id: 30 }], runId: 1 });
		await removePostings(db, filterId);
		await writeLinks(db, { filterId, postings: [{ id: 31 }], runId: 1 });
		await db.delete(filters).where(eq(filters.id, filterId));
		expect(
			await db
				.select()
				.from(filterPostings)
				.where(eq(filterPostings.filterId, filterId)),
		).toEqual([]);
		expect(
			await db
				.select()
				.from(filterDismissals)
				.where(eq(filterDismissals.filterId, filterId)),
		).toEqual([]);
	});
});
