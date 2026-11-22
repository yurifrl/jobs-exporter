// How a search becomes the actor's input, and `normalize` over the SYNTHETIC
// records in `test-fixtures/`. No request is made.

import { readFileSync } from "node:fs";
import { Posting } from "@exporter/postings";
import { describe, expect, it } from "vitest";
import type { PluginContext, SearchInput } from "./contract.ts";
import type { FetchLike } from "./http.ts";
import { plugin } from "./wellfound.apify.ts";

const NOW = new Date("2026-11-21T12:00:00Z");
const ctx: PluginContext = { env: {}, now: () => NOW };

const search: SearchInput = {
	identifier: "staff",
	title: "staff engineer",
	location: "Brazil",
	remote: "only",
	maxAgeDays: 5,
};

describe("wellfound.apify", () => {
	it("declares itself", () => {
		expect(plugin).toMatchObject({
			name: "wellfound.apify",
			source: "wellfound",
			provider: "apify",
			kind: "search",
			enforcesRecordLimit: "unknown",
			requiredEnv: ["APIFY_TOKEN"],
			appliesInputs: { title: true, location: false, remote: true, age: true },
		});
	});

	it("maps a search and a cap to the actor's input", () => {
		expect(plugin.describeTrigger(search, 7, null, ctx)).toEqual({
			method: "POST",
			url: "https://api.apify.com/v2/acts/blackfalcondata~wellfound-scraper/runs?maxItems=7",
			body: {
				query: "staff engineer",
				remote: true,
				maxAgeMinutes: 5 * 24 * 60,
				maxResults: 7,
			},
		});
	});

	it("asks back to `since` and sends remote false for `any`", () => {
		const since = new Date(NOW.getTime() - 30 * 3_600_000);
		expect(
			plugin.describeTrigger({ ...search, remote: "any" }, 7, since, ctx).body,
		).toMatchObject({ remote: false, maxAgeMinutes: 2 * 24 * 60 });
	});

	it("refuses to run without the token, before any request", async () => {
		const calls: unknown[] = [];
		const send: FetchLike = async (input) => {
			calls.push(input);
			return new Response("{}");
		};
		await expect(
			plugin.trigger(search, 5, null, { ...ctx, fetch: send }),
		).rejects.toThrow("wellfound.apify: APIFY_TOKEN is not set");
		expect(calls).toHaveLength(0);
	});
});

type SyntheticRecord = Record<string, unknown> & { _case: string };
const synthetic = JSON.parse(
	readFileSync(
		new URL("./test-fixtures/wellfound.apify.synthetic.json", import.meta.url),
		"utf8",
	),
) as { _comment: string; records: SyntheticRecord[] };

function record(n: number): SyntheticRecord {
	const found = synthetic.records[n - 1];
	if (!found) throw new Error(`no synthetic record ${n}`);
	return found;
}

describe("wellfound.apify normalize (synthetic records)", () => {
	it("reads a file marked synthetic", () => {
		expect(synthetic._comment).toMatch(/^SYNTHETIC/);
	});

	it("maps a full record", () => {
		expect(plugin.normalize(record(1))).toEqual({
			source: "wellfound",
			sourcePostingId: "5095010",
			url: "https://wellfound.com/jobs/5095010-software-engineer",
			applyUrl: null,
			title: "Software Engineer",
			company: "Example Startup",
			locationText: "New York",
			workplace: "unknown",
			postedAt: new Date("2026-11-18T00:48:22.000Z"),
			postedPrecision: "exact",
			payMin: 176_000,
			payMax: 204_000,
			payCurrency: "USD",
			payText: "$176k – $204k",
			description: "Build the collections product.",
		});
	});

	it("maps a remote record with a number ID and no pay", () => {
		const posting = plugin.normalize(record(2));
		expect(Posting.safeParse(posting).success).toBe(true);
		expect(posting).toMatchObject({
			sourcePostingId: "5095020",
			workplace: "remote",
			locationText: null,
			payMin: null,
			payText: null,
		});
	});

	it("rejects a record with no job ID", () => {
		expect(() => plugin.normalize(record(3))).toThrow(/no job ID/);
	});
});
