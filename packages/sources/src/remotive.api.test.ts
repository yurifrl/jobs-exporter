// `remotive.api` over SYNTHETIC records. No request is made: the network is
// a fake and the records are made up.

import { Posting } from "@exporter/postings";
import { describe, expect, it } from "vitest";
import { FEED_URL, normalize, plugin } from "./remotive.api.ts";
import {
	caseOf,
	collect,
	fakeNetwork,
	feedContext,
	fixtureJson,
	json,
} from "./test-plugins/fake-feed.ts";

const body = fixtureJson<{ jobs: Record<string, unknown>[] }>(
	"remotive.api.synthetic.json",
);
const records = body.jobs;
const byCase = (prefix: string) => {
	const found = records.find((r) => caseOf(r).startsWith(prefix));
	if (!found) throw new Error(`no synthetic record ${prefix}`);
	return found;
};
const SINCE = new Date("2026-11-10T00:00:00Z");

describe("remotive.api", () => {
	it("declares itself", () => {
		expect(plugin).toMatchObject({
			name: "remotive.api",
			source: "remotive",
			provider: "api",
			kind: "feed",
			enforcesRecordLimit: "free",
			requiredEnv: [],
			maxRequests: 1,
		});
		expect(FEED_URL).toBe("https://remotive.com/api/remote-jobs");
	});

	it("normalizes every synthetic record to a valid posting", () => {
		for (const record of records) {
			const posting = normalize(record);
			expect(Posting.safeParse(posting).success, caseOf(record)).toBe(true);
			expect(posting.description, caseOf(record)).not.toMatch(/<|cookie/);
		}
	});

	it("maps the full record", () => {
		expect(normalize(byCase("full record"))).toEqual({
			source: "remotive",
			sourcePostingId: "2001",
			url: "https://remotive.com/remote-jobs/software-dev/staff-engineer-2001",
			applyUrl: null,
			title: "Staff Engineer",
			company: "Remote First Inc",
			locationText: "Worldwide",
			workplace: "remote",
			postedAt: new Date("2026-11-20T10:23:26Z"),
			postedPrecision: "exact",
			payMin: 40_000,
			payMax: 50_000,
			payCurrency: "USD",
			payText: "$40,000 - $50,000",
			description: "Lead the platform team.\n\nBye",
		});
	});

	it("reads the edge cases", () => {
		expect(normalize(byCase("no salary"))).toMatchObject({
			locationText: "USA Only",
			workplace: "remote",
			payMin: null,
			payText: null,
			description: "On call & automation.",
		});
		expect(normalize(byCase("salary text with no amount"))).toMatchObject({
			locationText: "Europe, UK",
			payMin: null,
			payCurrency: null,
			payText: "Competitive",
		});
		expect(normalize(byCase("a hybrid location"))).toMatchObject({
			workplace: "hybrid",
			payMin: 60_000,
			payMax: 80_000,
			payCurrency: "EUR",
		});
		expect(normalize(byCase("no url"))).toMatchObject({
			url: "https://remotive.com/remote-jobs/2006",
			locationText: "Brazil",
			workplace: "remote",
		});
	});

	it("throws for a record with no id", () => {
		expect(() => normalize({ title: "x" })).toThrow(/no id/);
	});

	it("makes one request and keeps the jobs since `since`, reading past an old one", async () => {
		const { calls, network } = fakeNetwork({ [FEED_URL]: () => json(body) });
		const out = await collect(plugin.sync(SINCE, 1, feedContext(network)));
		expect(out.map((r) => (r as { id: number }).id)).toEqual([
			2001, 2002, 2003, 2005, 2006,
		]);
		expect(calls).toEqual([FEED_URL]);
	});

	it("refuses a maxRequests below one, sending nothing", async () => {
		const { calls, network } = fakeNetwork({ [FEED_URL]: () => json(body) });
		await expect(
			collect(plugin.sync(SINCE, 0, feedContext(network))),
		).rejects.toThrow(/maxRequests/);
		expect(calls).toEqual([]);
	});

	it("syncs with no environment variable set", async () => {
		const { calls, network } = fakeNetwork({ [FEED_URL]: () => json(body) });
		await collect(plugin.sync(SINCE, 1, feedContext(network, {})));
		expect(calls.length).toBeGreaterThan(0);
	});
});

describe("remotive.api on a trimmed REAL answer (2026-11-22)", () => {
	const real = fixtureJson<{ jobs: Record<string, unknown>[] }>(
		"remotive.api.real.json",
	).jobs;

	it("maps every job and reads its salary text", () => {
		const postings = real.map(normalize);
		expect(postings.map((p) => [p.payMin, p.payMax, p.payCurrency])).toEqual([
			[29_120, 29_120, "USD"],
			[170_000, 200_000, "USD"],
			// "70K-80K" names no currency, so nothing is guessed.
			[null, null, null],
		]);
		expect(postings[0]).toMatchObject({
			sourcePostingId: "2091177",
			locationText: "USA",
			postedAt: new Date("2026-11-19T14:58:42Z"),
		});
	});

	it("keeps every job of the answer since `since` (it holds only the 16 newest)", async () => {
		const { network: fake } = fakeNetwork({
			[FEED_URL]: () => json({ jobs: real }),
		});
		const out = await collect(
			plugin.sync(new Date("2026-10-23T00:00:00Z"), 1, feedContext(fake)),
		);
		expect(out).toHaveLength(2);
	});
});
