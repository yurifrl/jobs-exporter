// `jobicy.api` over SYNTHETIC records. No request is made: the network is a
// fake and the records are made up.

import { Posting } from "@exporter/postings";
import { describe, expect, it } from "vitest";
import { normalize, pageUrl, plugin } from "./jobicy.api.ts";
import {
	caseOf,
	collect,
	fakeNetwork,
	feedContext,
	fixtureJson,
	json,
} from "./test-plugins/fake-feed.ts";

type Page = { nextCursor: string | null; jobs: Record<string, unknown>[] };
const { pages } = fixtureJson<{ pages: Page[] }>("jobicy.api.synthetic.json");
const records = pages.flatMap((page) => page.jobs);
const byCase = (prefix: string) => {
	const found = records.find((r) => caseOf(r).startsWith(prefix));
	if (!found) throw new Error(`no synthetic record ${prefix}`);
	return found;
};

/** Page 1 at no cursor; each next page at the previous page's cursor. */
function network() {
	const routes: Record<string, () => Response> = {};
	let cursor: string | null = null;
	for (const page of pages) {
		routes[pageUrl(cursor)] = () => json(page);
		cursor = page.nextCursor;
	}
	return fakeNetwork(routes);
}

describe("jobicy.api", () => {
	it("declares itself", () => {
		expect(plugin).toMatchObject({
			name: "jobicy.api",
			source: "jobicy",
			provider: "api",
			kind: "feed",
			enforcesRecordLimit: "free",
			requiredEnv: [],
		});
		expect(pageUrl(null)).toBe("https://jobicy.com/api/jobs?count=100");
		expect(pageUrl("a+b=")).toBe(
			"https://jobicy.com/api/jobs?count=100&cursor=a%2Bb%3D",
		);
	});

	it("normalizes every synthetic record to a valid posting", () => {
		for (const record of records) {
			const posting = normalize(record);
			expect(Posting.safeParse(posting).success, caseOf(record)).toBe(true);
			expect(posting.description, caseOf(record)).not.toMatch(/<|alert/);
		}
	});

	it("maps the full record", () => {
		expect(normalize(byCase("full record"))).toEqual({
			source: "jobicy",
			sourcePostingId: "123456",
			url: "https://jobicy.com/jobs/123456-senior-product-designer",
			applyUrl: null,
			title: "Senior Product Designer",
			company: "Example Company",
			locationText: "Anywhere",
			workplace: "remote",
			postedAt: new Date("2026-11-21T09:00:00Z"),
			postedPrecision: "exact",
			payMin: 90_000,
			payMax: 125_000,
			payCurrency: "USD",
			payText: null,
			description: "Complete HTML job description",
		});
	});

	it("reads the edge cases", () => {
		expect(normalize(byCase("no pay"))).toMatchObject({
			locationText: "USA, Canada",
			payMin: null,
			payCurrency: null,
			description: "APIs & queues.",
		});
		expect(normalize(byCase("hourly"))).toMatchObject({
			payMin: 104_000,
			payMax: 145_600,
			payCurrency: "USD",
		});
		expect(normalize(byCase("older v2"))).toMatchObject({
			payMin: 60_000,
			payMax: 80_000,
			payCurrency: "EUR",
			postedAt: new Date("2026-11-18T12:00:00Z"),
		});
		expect(normalize(byCase("a period not understood"))).toMatchObject({
			url: "https://jobicy.com/jobs/123460-qa-engineer",
			payMin: null,
			payMax: null,
			payCurrency: "GBP",
			payText: "400–500 GBP daily",
			description: "Testing",
		});
	});

	it("throws for a record with no id", () => {
		expect(() => normalize({ jobTitle: "x" })).toThrow(/no id/);
	});

	it("follows the cursor and stops at the first job older than since", async () => {
		const { calls, network: fake } = network();
		const ctx = feedContext(fake);
		const out = await collect(
			plugin.sync(new Date("2026-11-10T00:00:00Z"), 10, ctx),
		);
		expect(out.map((r) => (r as { id: number }).id)).toEqual([
			123456, 123457, 123458, 123459, 123460,
		]);
		expect(calls).toEqual([
			"https://jobicy.com/api/jobs?count=100",
			"https://jobicy.com/api/jobs?count=100&cursor=c2ludGhldGljLTI%3D",
		]);
		expect(ctx.pauses).toEqual([1_100]);
	});

	it("stops at the last page", async () => {
		const { calls, network: fake } = network();
		const out = await collect(
			plugin.sync(new Date("2026-11-01T00:00:00Z"), 10, feedContext(fake)),
		);
		expect(out).toHaveLength(6);
		expect(calls).toHaveLength(3);
	});

	it("stops after maxRequests", async () => {
		const { calls, network: fake } = network();
		const out = await collect(
			plugin.sync(new Date("2026-11-01T00:00:00Z"), 1, feedContext(fake)),
		);
		expect(out).toHaveLength(3);
		expect(calls).toEqual(["https://jobicy.com/api/jobs?count=100"]);
	});

	it("syncs with no environment variable set", async () => {
		const { calls, network: fake } = network();
		await collect(
			plugin.sync(new Date("2026-11-01T00:00:00Z"), 5, feedContext(fake, {})),
		);
		expect(calls.length).toBeGreaterThan(0);
	});
});
