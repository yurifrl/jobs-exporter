// `himalayas.api` over SYNTHETIC records. No request is made: the network is
// a fake and the records are made up.

import { Posting } from "@exporter/postings";
import { describe, expect, it } from "vitest";
import { normalize, pageUrl, plugin, salaryPeriod } from "./himalayas.api.ts";
import {
	caseOf,
	collect,
	fakeNetwork,
	feedContext,
	fixtureJson,
	json,
} from "./test-plugins/fake-feed.ts";

type Page = { jobs: Record<string, unknown>[] };
const { pages } = fixtureJson<{ pages: Page[] }>(
	"himalayas.api.synthetic.json",
);
const records = pages.flatMap((page) => page.jobs);
const byCase = (prefix: string) => {
	const found = records.find((r) => caseOf(r).startsWith(prefix));
	if (!found) throw new Error(`no synthetic record ${prefix}`);
	return found;
};

function network() {
	return fakeNetwork(
		Object.fromEntries(
			pages.map((page, i) => [pageUrl(i + 1), () => json(page)]),
		),
	);
}

describe("himalayas.api", () => {
	it("declares itself", () => {
		expect(plugin).toMatchObject({
			name: "himalayas.api",
			source: "himalayas",
			provider: "api",
			kind: "feed",
			enforcesRecordLimit: "free",
			requiredEnv: [],
			volatileFields: [],
		});
		expect(pageUrl(2)).toBe(
			"https://himalayas.app/jobs/api/search?country=BR&sort=recent&page=2",
		);
	});

	it("normalizes every synthetic record to a valid posting", () => {
		for (const record of records) {
			const posting = normalize(record);
			expect(Posting.safeParse(posting).success, caseOf(record)).toBe(true);
			expect(posting.source).toBe("himalayas");
			expect(posting.description, caseOf(record)).not.toMatch(/<|alert/);
		}
	});

	it("maps the full record", () => {
		expect(normalize(byCase("full record"))).toEqual({
			source: "himalayas",
			sourcePostingId:
				"https://himalayas.app/companies/example-cloud/jobs/senior-platform-engineer",
			url: "https://himalayas.app/companies/example-cloud/jobs/senior-platform-engineer",
			applyUrl: "https://jobs.example.test/apply/42?ref=himalayas",
			title: "Senior Platform Engineer",
			company: "Example Cloud",
			locationText: "Brazil, Portugal (UTC-3, UTC+0)",
			workplace: "remote",
			postedAt: new Date("2026-11-21T09:00:00Z"),
			postedPrecision: "exact",
			payMin: 120_000,
			payMax: 160_000,
			payCurrency: "USD",
			payText: null,
			description: "Run our platform.\n\n- Kubernetes\n- Go",
		});
	});

	it("reads a worldwide job with no pay and a slug guid", () => {
		const posting = normalize(byCase("worldwide"));
		expect(posting).toMatchObject({
			sourcePostingId: "acme-remote-site-reliability-engineer-abc123",
			url: "https://himalayas.app/companies/acme-remote/jobs",
			locationText: "Worldwide",
			workplace: "remote",
			payMin: null,
			payMax: null,
			description: "Keep things up & running.",
			postedAt: new Date("2026-11-20T15:30:00Z"),
		});
	});

	it("makes monthly and weekly pay yearly", () => {
		expect(normalize(byCase("monthly"))).toMatchObject({
			payMin: 72_000,
			payMax: 84_000,
			payCurrency: "EUR",
			locationText: "Germany (UTC+1)",
		});
		expect(normalize(byCase("weekly"))).toMatchObject({
			payMin: 52_000,
			payMax: 62_400,
			payCurrency: "GBP",
			locationText: "United Kingdom",
		});
	});

	// Real records from the live database (2026-11-22), trimmed.
	it("reads a monthly salary marked annual as monthly", () => {
		const devops = {
			guid: "https://himalayas.app/companies/nextlink-labs/jobs/senior-devops-engineer",
			title: "Senior DevOps Engineer",
			companyName: "NextLink Labs",
			minSalary: 5000,
			maxSalary: 7000,
			currency: "USD",
			salaryPeriod: "annual",
		};
		expect(normalize(devops)).toMatchObject({
			payMin: 60_000,
			payMax: 84_000,
			payCurrency: "USD",
		});
		// A real annual amount is kept as stated, even a very high one.
		expect(
			normalize({
				...devops,
				minSalary: 600_000,
				maxSalary: 2_000_000,
			}),
		).toMatchObject({ payMin: 600_000, payMax: 2_000_000 });
		// Not in a weak currency: 7,000 PLN a year is not corrected.
		expect(salaryPeriod("annual", 7000, "PLN")).toBe("annual");
		expect(salaryPeriod("monthly", 7000, "USD")).toBe("monthly");
	});

	it("throws for a record with no guid", () => {
		expect(() => normalize({ title: "x", companyName: "y" })).toThrow(/guid/);
		expect(() => normalize(null)).toThrow(/not an object/);
	});

	it("pages newest first, skips a repeated job and a job older than since", async () => {
		const { calls, network: fake } = network();
		const ctx = feedContext(fake);
		const out = await collect(
			plugin.sync(new Date("2026-11-11T00:00:00Z"), 10, ctx),
		);
		expect(out.map((r) => normalize(r).title)).toEqual([
			"Senior Platform Engineer",
			"Site Reliability Engineer",
			"Backend Developer",
			"Data Engineer",
			"Never Reached",
		]);
		expect(calls).toEqual([pageUrl(1), pageUrl(2), pageUrl(3)]);
		expect(ctx.pauses).toEqual([2_500, 2_500]);
	});

	it("on real pages: skips old featured jobs on page 1, stops at a page with nothing since", async () => {
		const real = fixtureJson<{ pages: Page[] }>("himalayas.api.real.json");
		const old = { jobs: [{ ...real.pages[0]?.jobs[1], pubDate: 1794000000 }] };
		const { calls, network: fake } = fakeNetwork({
			[pageUrl(1)]: () => json(real.pages[0]),
			[pageUrl(2)]: () => json(real.pages[1]),
			[pageUrl(3)]: () => json(old),
		});
		const out = await collect(
			plugin.sync(new Date("2026-11-21T00:00:00Z"), 10, feedContext(fake)),
		);
		// Page 1 opens with four featured jobs from 2026-10-29 to 2026-11-20.
		expect(out).toHaveLength(3 + 3);
		expect(calls).toEqual([pageUrl(1), pageUrl(2), pageUrl(3)]);
		const postings = out.map(normalize);
		for (const posting of postings) {
			expect(Posting.safeParse(posting).success).toBe(true);
		}
		// Real timezone restrictions are numbers.
		expect(postings[1]?.locationText).toBe(
			"Brazil (UTC-5, UTC-4, UTC-3, UTC-2)",
		);
	});

	it("stops at an empty page", async () => {
		const { calls, network: fake } = network();
		const out = await collect(
			plugin.sync(new Date("2026-11-01T00:00:00Z"), 10, feedContext(fake)),
		);
		expect(out).toHaveLength(7 - 1);
		expect(calls).toEqual([pageUrl(1), pageUrl(2), pageUrl(3)]);
	});

	it("stops after maxRequests", async () => {
		const { calls, network: fake } = network();
		const out = await collect(
			plugin.sync(new Date("2026-11-01T00:00:00Z"), 1, feedContext(fake)),
		);
		expect(out).toHaveLength(3);
		expect(calls).toEqual([pageUrl(1)]);
	});

	it("syncs with no environment variable set", async () => {
		const { calls, network: fake } = network();
		await collect(
			plugin.sync(new Date("2026-11-01T00:00:00Z"), 5, feedContext(fake, {})),
		);
		expect(calls.length).toBeGreaterThan(0);
	});

	it("fails on an error status", async () => {
		const { network: fake } = fakeNetwork({
			[pageUrl(1)]: () => json({}, 429),
		});
		await expect(
			collect(
				plugin.sync(new Date("2026-11-01T00:00:00Z"), 5, feedContext(fake)),
			),
		).rejects.toThrow(/HTTP 429/);
	});
});

describe("himalayas.api locations", () => {
	it("shortens a long country list, Brazil first", () => {
		const countries = [
			"Argentina",
			"Aruba",
			"Belize",
			"Bolivia",
			"Canada",
			"Chile",
			"Colombia",
			"Cuba",
			"Brazil",
			"Peru",
		];
		const posting = normalize({
			guid: "https://himalayas.app/companies/x/jobs/y",
			title: "Engineer",
			companyName: "X",
			locationRestrictions: countries,
			timezoneRestrictions: [-5, -3],
		});
		expect(posting.locationText).toBe(
			"Brazil, Argentina, Aruba, Belize, Bolivia, Canada, Chile, Colombia and 2 more countries (UTC-5, UTC-3)",
		);
	});
});
