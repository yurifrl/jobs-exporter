// How a search becomes the actor's input, and `normalize` over the SYNTHETIC
// records in `test-fixtures/`. No request is made: the network is a fake and
// the records are made up.

import { readFileSync } from "node:fs";
import { Posting, type StorePlugin } from "@exporter/postings";
import { describe, expect, it } from "vitest";
import type { PluginContext, SearchInput } from "./contract.ts";
import type { FetchLike } from "./http.ts";
import { plugin } from "./linkedin.apify.ts";
import { plugin as brightdata } from "./linkedin.brightdata.ts";

const NOW = new Date("2026-11-21T12:00:00Z");
const ctx: PluginContext = { env: {}, now: () => NOW };

const search: SearchInput = {
	title: "staff engineer",
	remote: "only",
	maxAgeDays: 5,
	custom: { locations: ["Brazil"] },
};

type Body = { urls: string[]; limitPerSource: number; scrapeCompany: boolean };

function body(s: SearchInput, cap = 5, since: Date | null = null): Body {
	return plugin.describeTrigger(s, cap, since, ctx).body as Body;
}

describe("linkedin.apify", () => {
	it("declares itself", () => {
		expect(plugin).toMatchObject({
			name: "linkedin.apify",
			source: "linkedin",
			provider: "apify",
			kind: "search",
			enforcesRecordLimit: "unknown",
			requiredEnv: ["APIFY_TOKEN"],
		});
	});

	it("maps a search and a cap to the actor's input", () => {
		const described = plugin.describeTrigger(search, 5, null, ctx);
		expect(described.method).toBe("POST");
		expect(described.url).toBe(
			"https://api.apify.com/v2/acts/curious_coder~linkedin-jobs-scraper/runs?maxItems=5",
		);
		const input = described.body as Body;
		expect(input.limitPerSource).toBe(5);
		expect(input.scrapeCompany).toBe(false);
		expect(input.urls).toHaveLength(1);
		const url = new URL(input.urls[0] as string);
		expect(url.pathname).toBe("/jobs/search/");
		expect(Object.fromEntries(url.searchParams)).toEqual({
			keywords: "staff engineer",
			location: "Brazil",
			f_TPR: `r${5 * 86_400}`,
			sortBy: "DD",
			f_WT: "2",
		});
	});

	it("sends no remote filter for `any`, Worldwide for no location, and asks back to `since`", () => {
		const url = new URL(
			body(
				{ title: "t", remote: "any", maxAgeDays: 30, custom: {} },
				5,
				new Date(NOW.getTime() - 20 * 3_600_000),
			).urls[0] as string,
		);
		expect(url.searchParams.get("location")).toBe("Worldwide");
		expect(url.searchParams.has("f_WT")).toBe(false);
		expect(url.searchParams.get("f_TPR")).toBe("r86400");
	});

	it("asks for every location in one run, one URL each, with the cap as the total", () => {
		const described = plugin.describeTrigger(
			{ ...search, custom: { locations: ["Brazil", "Portugal"] } },
			9,
			null,
			ctx,
		);
		const input = described.body as Body;
		expect(
			input.urls.map((url) => new URL(url).searchParams.get("location")),
		).toEqual(["Brazil", "Portugal"]);
		expect(described.url).toContain("maxItems=9");
		expect(plugin.customFields?.parse({})).toEqual({ locations: [] });
		expect(() => body({ ...search, custom: { locations: [3] } })).toThrow();
	});

	it("refuses an empty title and a bad cap without a request", () => {
		expect(() => body({ ...search, title: " " })).toThrow(/title is empty/);
		expect(() => body(search, 0)).toThrow(/whole number/);
	});

	it("refuses to run without the token, before any request", async () => {
		const calls: unknown[] = [];
		const send: FetchLike = async (input) => {
			calls.push(input);
			return new Response("{}");
		};
		await expect(
			plugin.trigger(search, 5, null, { ...ctx, fetch: send }),
		).rejects.toThrow("linkedin.apify: APIFY_TOKEN is not set");
		await expect(plugin.poll("r", { ...ctx, fetch: send })).rejects.toThrow(
			/APIFY_TOKEN is not set/,
		);
		expect(calls).toHaveLength(0);
	});

	it("starts a run through the injected function with the token", async () => {
		const calls: { url: string; init: RequestInit | undefined }[] = [];
		const send: FetchLike = async (input, init) => {
			calls.push({ url: String(input), init });
			return new Response(JSON.stringify({ data: { id: "run_9" } }), {
				status: 201,
			});
		};
		const id = await plugin.trigger(search, 5, null, {
			env: { APIFY_TOKEN: "tok" },
			now: () => NOW,
			fetch: send,
		});
		expect(id).toBe("run_9");
		expect(calls[0]?.init?.headers).toMatchObject({
			Authorization: "Bearer tok",
		});
	});
});

type SyntheticRecord = Record<string, unknown> & { _case: string };
function fixture(name: string) {
	return JSON.parse(
		readFileSync(new URL(`./test-fixtures/${name}`, import.meta.url), "utf8"),
	) as { _comment: string; records: SyntheticRecord[] };
}
const synthetic = fixture("linkedin.apify.synthetic.json");
const records = synthetic.records;

function record(n: number): SyntheticRecord {
	const found = records[n - 1];
	if (!found) throw new Error(`no synthetic record ${n}`);
	return found;
}

describe("linkedin.apify normalize (synthetic records)", () => {
	it("reads a file marked synthetic", () => {
		expect(synthetic._comment).toMatch(/^SYNTHETIC/);
		expect(records).toHaveLength(3);
	});

	it("is usable as a StorePlugin without an adapter", () => {
		const store: StorePlugin = plugin;
		expect(store.volatileFields).toContain("applicantsCount");
	});

	it("maps a full record", () => {
		expect(plugin.normalize(record(1))).toEqual({
			source: "linkedin",
			sourcePostingId: "4100000001",
			url: "https://www.linkedin.com/jobs/view/staff-engineer-at-example-corp-4100000001?refId=abc&trackingId=xyz",
			applyUrl:
				"https://boards.greenhouse.io/examplecorp/jobs/7012345?gh_src=linkedin",
			title: "Staff Engineer",
			company: "Example Corp",
			locationText: "New York, NY (Hybrid)",
			workplace: "hybrid",
			postedAt: new Date("2026-11-19T14:30:00.000Z"),
			postedPrecision: "exact",
			payMin: 170_000,
			payMax: 200_000,
			payCurrency: "USD",
			payText: "$170,000.00/yr - $200,000.00/yr",
			description: "Lead the platform team.",
		});
	});

	it("takes the ID from the link, reads remote, and leaves an empty apply link out", () => {
		const posting = plugin.normalize(record(2));
		expect(Posting.safeParse(posting).success).toBe(true);
		expect(posting).toMatchObject({
			sourcePostingId: "4100000010",
			url: "https://www.linkedin.com/jobs/view/4100000010/",
			applyUrl: null,
			workplace: "remote",
			postedAt: new Date("2026-11-20T00:00:00Z"),
			postedPrecision: "day",
			payMin: null,
			description: "Work from anywhere in Brazil.",
		});
	});

	it("rejects a record with no job ID", () => {
		expect(() => plugin.normalize(record(3))).toThrow(/no job ID/);
		expect(() => plugin.normalize("x")).toThrow(/not an object/);
	});

	it("gives the same source posting ID as linkedin.brightdata for the same job", () => {
		const bright = fixture("linkedin.brightdata.synthetic.json").records[0];
		const a = plugin.normalize(record(1));
		const b = brightdata.normalize(bright);
		expect([a.source, a.sourcePostingId]).toEqual([
			b.source,
			b.sourcePostingId,
		]);
	});
});
