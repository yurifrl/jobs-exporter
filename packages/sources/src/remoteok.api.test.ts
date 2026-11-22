// `remoteok.api` over SYNTHETIC records. No request is made: the network is
// a fake and the records are made up.

import { Posting } from "@exporter/postings";
import { describe, expect, it } from "vitest";
import { FEED_URL, normalize, plugin } from "./remoteok.api.ts";
import {
	caseOf,
	collect,
	fakeNetwork,
	feedContext,
	fixtureJson,
	json,
} from "./test-plugins/fake-feed.ts";

const body = fixtureJson<Record<string, unknown>[]>(
	"remoteok.api.synthetic.json",
);
const [notice, ...records] = body;
const byCase = (prefix: string) => {
	const found = records.find((r) => caseOf(r).startsWith(prefix));
	if (!found) throw new Error(`no synthetic record ${prefix}`);
	return found;
};
const SINCE = new Date("2026-11-10T00:00:00Z");

describe("remoteok.api", () => {
	it("declares itself", () => {
		expect(plugin).toMatchObject({
			name: "remoteok.api",
			source: "remoteok",
			provider: "api",
			kind: "feed",
			enforcesRecordLimit: "free",
			requiredEnv: [],
			maxRequests: 1,
		});
	});

	it("normalizes every synthetic job to a valid posting", () => {
		for (const record of records) {
			const posting = normalize(record);
			expect(Posting.safeParse(posting).success, caseOf(record)).toBe(true);
			expect(posting.description, caseOf(record)).not.toMatch(/<|steal|track/);
		}
	});

	it("maps the full record", () => {
		expect(normalize(byCase("full record"))).toEqual({
			source: "remoteok",
			sourcePostingId: "300001",
			url: "https://remoteok.com/remote-jobs/remote-senior-golang-engineer-example-co-300001",
			applyUrl: "https://remoteok.com/remote-jobs/300001/apply",
			title: "Senior Golang Engineer",
			company: "Example Co",
			locationText: "Worldwide",
			workplace: "remote",
			postedAt: new Date("2026-11-21T09:00:00Z"),
			postedPrecision: "exact",
			payMin: 120_000,
			payMax: 150_000,
			payCurrency: "USD",
			payText: null,
			description: "Write Go.",
		});
	});

	it("reads the edge cases", () => {
		expect(normalize(byCase("no pay"))).toMatchObject({
			sourcePostingId: "300002",
			locationText: null,
			workplace: "remote",
			payMin: null,
			payMax: null,
			payCurrency: null,
			postedAt: new Date("2026-11-20T15:30:00Z"),
			description: "Plain text description.",
		});
		expect(normalize(byCase("a region restriction"))).toMatchObject({
			locationText: "Europe Only",
			payMin: 90_000,
			payMax: 90_000,
			postedAt: new Date("2026-11-19T08:00:00Z"),
			description: "About\n\nKeep it up & fast.",
		});
		expect(normalize(byCase("an on-site location"))).toMatchObject({
			workplace: "onsite",
			url: "https://remoteok.com/remote-jobs/300005",
			applyUrl: null,
			postedAt: new Date("2026-11-18T12:00:00Z"),
		});
	});

	it("throws for the legal notice, which has no id", () => {
		expect(() => normalize(notice)).toThrow(/no id/);
	});

	it("makes one request, leaves out the notice, and yields the old job too", async () => {
		const { calls, network } = fakeNetwork({ [FEED_URL]: () => json(body) });
		const out = await collect(plugin.sync(SINCE, 1, feedContext(network)));
		expect(out.map((r) => String((r as { id: unknown }).id))).toEqual([
			"300001",
			"300002",
			"300003",
			"300004",
			"300005",
		]);
		expect(calls).toEqual(["https://remoteok.com/api"]);
	});

	it("syncs with no environment variable set", async () => {
		const { calls, network } = fakeNetwork({ [FEED_URL]: () => json(body) });
		await collect(plugin.sync(SINCE, 1, feedContext(network, {})));
		expect(calls.length).toBeGreaterThan(0);
	});

	it("fails when the answer is not a list", async () => {
		const { network } = fakeNetwork({ [FEED_URL]: () => json({ error: 1 }) });
		await expect(
			collect(plugin.sync(SINCE, 1, feedContext(network))),
		).rejects.toThrow(/not a list/);
	});
});
