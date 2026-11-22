// How a search becomes the dataset's input (milestone 1), and `normalize`
// over the SYNTHETIC records in `test-fixtures/` (milestone 2). No request is
// made: the network is a fake and the records are made up.

import { readFileSync } from "node:fs";
import { contentHash, Posting, type StorePlugin } from "@exporter/postings";
import { describe, expect, it } from "vitest";
import type { PluginContext, SearchInput } from "./contract.ts";
import type { FetchLike } from "./http.ts";
import { plugin } from "./linkedin.brightdata.ts";

const NOW = new Date("2026-11-21T12:00:00Z");
const ctx: PluginContext = { env: {}, now: () => NOW };

const search: SearchInput = {
	title: "staff engineer",
	remote: "only",
	maxAgeDays: 5,
	custom: { locations: ["Brazil"] },
};

function body(s: SearchInput, cap = 5, since: Date | null = null) {
	return plugin.describeTrigger(s, cap, since, ctx).body as {
		input: Record<string, unknown>[];
		limit_per_input: number;
	};
}

describe("linkedin.brightdata", () => {
	it("declares itself", () => {
		expect(plugin).toMatchObject({
			name: "linkedin.brightdata",
			source: "linkedin",
			provider: "brightdata",
			kind: "search",
			enforcesRecordLimit: "yes",
			requiredEnv: ["BRIGHTDATA_API_TOKEN"],
		});
	});

	it("maps a search and a cap to the dataset's input", () => {
		const described = plugin.describeTrigger(search, 5, null, ctx);
		expect(described.method).toBe("POST");
		expect(described.url).toBe(
			"https://api.brightdata.com/datasets/v3/trigger?dataset_id=gd_lpfll7v5hcqtkxl6l&type=discover_new&discover_by=keyword&include_errors=true&limit_multiple_results=5",
		);
		expect(described.body).toEqual({
			input: [
				{
					location: "Brazil",
					keyword: "staff engineer",
					time_range: "Past week",
					remote: "Remote",
				},
			],
			limit_per_input: 5,
		});
	});

	it("sends no remote filter for `any`, and Worldwide for no location", () => {
		const input = body({
			title: "t",
			remote: "any",
			maxAgeDays: 5,
			custom: {},
		}).input[0];
		expect(input).toEqual({
			location: "Worldwide",
			keyword: "t",
			time_range: "Past week",
		});
	});

	it("asks for every location in one run, one input each, with the cap as the total", () => {
		const described = plugin.describeTrigger(
			{ ...search, custom: { locations: ["Brazil", "Portugal", "Spain"] } },
			9,
			null,
			ctx,
		);
		expect(described.url).toContain("limit_multiple_results=9");
		expect(described.body).toMatchObject({
			input: [
				{ location: "Brazil", keyword: "staff engineer" },
				{ location: "Portugal", keyword: "staff engineer" },
				{ location: "Spain", keyword: "staff engineer" },
			],
			limit_per_input: 9,
		});
	});

	it("declares locations as its custom field, empty by default", () => {
		expect(plugin.customFields?.parse({})).toEqual({ locations: [] });
		expect(plugin.customFields?.safeParse({ locations: [1] }).success).toBe(
			false,
		);
		expect(plugin.customFields?.safeParse({ place: "x" }).success).toBe(false);
		expect(plugin.settingsFields).toBeUndefined();
	});

	it("refuses invalid custom values before anything is sent", () => {
		expect(() =>
			body({ ...search, custom: { locations: "Brazil" } }),
		).toThrow();
	});

	it.each([
		[1, "Past 24 hours"],
		[2, "Past week"],
		[7, "Past week"],
		[8, "Past month"],
		[30, "Past month"],
		[31, undefined],
	])("maps a maximum age of %s days to %s", (maxAgeDays, range) => {
		expect(body({ ...search, maxAgeDays }).input[0]?.time_range).toBe(range);
	});

	it("asks back to `since`, never further than the maximum age", () => {
		const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
		const wide = { ...search, maxAgeDays: 30 };
		expect(body(wide, 5, hoursAgo(20)).input[0]?.time_range).toBe(
			"Past 24 hours",
		);
		expect(body(wide, 5, hoursAgo(72)).input[0]?.time_range).toBe("Past week");
		expect(body(search, 5, hoursAgo(24 * 60)).input[0]?.time_range).toBe(
			"Past week",
		);
	});

	it("refuses an empty title and a bad cap without a request", () => {
		expect(() => body({ ...search, title: " " })).toThrow(/title is empty/);
		expect(() => body(search, 0)).toThrow(/whole number/);
	});

	it("refuses to trigger without the token, before any request", async () => {
		const calls: unknown[] = [];
		const send: FetchLike = async (input) => {
			calls.push(input);
			return new Response("{}");
		};
		await expect(
			plugin.trigger(search, 5, null, { ...ctx, fetch: send }),
		).rejects.toThrow(/BRIGHTDATA_API_TOKEN is not set/);
		await expect(plugin.poll("s_1", { ...ctx, fetch: send })).rejects.toThrow(
			/BRIGHTDATA_API_TOKEN is not set/,
		);
		expect(calls).toHaveLength(0);
	});

	it("triggers through the injected function with the token from the environment", async () => {
		const calls: { url: string; init: RequestInit | undefined }[] = [];
		const send: FetchLike = async (input, init) => {
			calls.push({ url: String(input), init });
			return new Response(JSON.stringify({ snapshot_id: "s_9" }));
		};
		const id = await plugin.trigger(search, 5, null, {
			env: { BRIGHTDATA_API_TOKEN: "tok" },
			now: () => NOW,
			fetch: send,
		});
		expect(id).toBe("s_9");
		expect(calls).toHaveLength(1);
		expect(calls[0]?.init?.headers).toMatchObject({
			Authorization: "Bearer tok",
		});
	});
});

type SyntheticRecord = Record<string, unknown> & { _case: string };
const synthetic = JSON.parse(
	readFileSync(
		new URL(
			"./test-fixtures/linkedin.brightdata.synthetic.json",
			import.meta.url,
		),
		"utf8",
	),
) as { _comment: string; records: SyntheticRecord[] };
const records = synthetic.records;

function record(id: number): SyntheticRecord {
	const found = records[id - 1];
	if (!found) throw new Error(`no synthetic record ${id}`);
	return found;
}

describe("linkedin.brightdata normalize (synthetic records)", () => {
	it("reads a file marked synthetic", () => {
		expect(synthetic._comment).toMatch(/^SYNTHETIC/);
		expect(records).toHaveLength(8);
	});

	it("is usable as a StorePlugin without an adapter", () => {
		const store: StorePlugin = plugin;
		expect(store.volatileFields).toEqual(
			expect.arrayContaining([
				"timestamp",
				"job_num_applicants",
				"job_posted_time",
			]),
		);
	});

	it.each(records.filter((r) => r._case.includes("invalid") === false))(
		"returns a valid posting: $_case",
		(raw) => {
			const posting = plugin.normalize(raw);
			expect(Posting.safeParse(posting).success).toBe(true);
			expect(posting.source).toBe("linkedin");
			expect(posting.description).not.toMatch(/<|&[a-z]+;/);
		},
	);

	it("maps a full record", () => {
		expect(plugin.normalize(record(1))).toEqual({
			source: "linkedin",
			sourcePostingId: "4100000001",
			url: "https://www.linkedin.com/jobs/view/staff-engineer-at-example-corp-4100000001",
			applyUrl: "https://careers.example.com/jobs/123?source=linkedin",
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
			description: "Lead the platform team.\n\n- TypeScript\n- Postgres",
		});
	});

	it("takes the job ID from the URL slug when the field is missing", () => {
		expect(plugin.normalize(record(2))).toMatchObject({
			sourcePostingId: "4100000002",
			workplace: "remote",
			postedAt: new Date("2026-11-20T00:00:00Z"),
			postedPrecision: "day",
			payMin: null,
			payText: null,
			description: "Build APIs.",
		});
	});

	it("throws for a record with no ID in field or URL", () => {
		expect(record(3)._case).toMatch(/invalid/);
		expect(() => plugin.normalize(record(3))).toThrow(/no job ID/);
	});

	it("takes the ID from currentJobId and counts a relative time back from `timestamp`", () => {
		expect(plugin.normalize(record(4))).toMatchObject({
			sourcePostingId: "4100000004",
			applyUrl: null,
			workplace: "onsite",
			postedAt: new Date("2026-11-21T09:00:00.000Z"),
			postedPrecision: "relative",
		});
	});

	it("gives no posted date for a relative time without `timestamp`", () => {
		const { timestamp: _, ...noFetchTime } = record(4);
		expect(plugin.normalize(noFetchTime)).toMatchObject({
			postedAt: null,
			postedPrecision: null,
		});
	});

	it("reads LinkedIn's per-amount range wording and keeps it as written", () => {
		expect(plugin.normalize(record(5))).toMatchObject({
			sourcePostingId: "4100000005",
			url: "https://www.linkedin.com/jobs/view/4100000005/",
			locationText: "São Paulo, São Paulo, Brazil",
			workplace: "unknown",
			payMin: 93_600,
			payMax: 114_400,
			payCurrency: "USD",
			payText: "$45.00/hr - $55.00/hr",
		});
	});

	it("leaves pay empty when missing and decodes a plain summary", () => {
		expect(plugin.normalize(record(6))).toMatchObject({
			applyUrl: null,
			payMin: null,
			payMax: null,
			payCurrency: null,
			payText: null,
			description: "React & TypeScript.",
		});
	});

	it("strips a script and an image from the description; reads Remoto", () => {
		const posting = plugin.normalize(record(7));
		expect(posting).toMatchObject({
			workplace: "remote",
			payMin: 96_000,
			payMax: 120_000,
			payCurrency: "BRL",
		});
		expect(posting.description).toBe("Sobre a vaga\n\nSão Paulo & Recife");
		expect(posting.description).not.toMatch(/alert|tracker/);
	});

	it("accepts a numeric ID, reads Híbrido and a monthly structured salary", () => {
		expect(plugin.normalize(record(8))).toMatchObject({
			sourcePostingId: "4100000008",
			applyUrl: null,
			workplace: "hybrid",
			postedAt: null,
			postedPrecision: null,
			payMin: 180_000,
			payMax: 240_000,
			payCurrency: "BRL",
			payText: null,
		});
	});

	it("rejects what is not a record, and a record with no title", () => {
		for (const raw of [null, "x", [], 42]) {
			expect(() => plugin.normalize(raw)).toThrow();
		}
		expect(() => plugin.normalize({ ...record(1), job_title: " " })).toThrow();
	});

	it("does not take a non-numeric job_posting_id as the ID", () => {
		expect(
			plugin.normalize({ ...record(1), job_posting_id: "abc" }).sourcePostingId,
		).toBe("4100000001");
	});

	it("hashes a refetch of an unchanged posting the same", () => {
		const refetch = {
			...record(1),
			timestamp: "2026-11-22T12:00:00.000Z",
			job_num_applicants: 120,
			job_posted_time: "3 days ago",
			company_logo: "https://media.example-cdn.test/logo.png?e=1&t=sig2",
		};
		expect(contentHash(refetch, plugin.volatileFields)).toBe(
			contentHash(record(1), plugin.volatileFields),
		);
		expect(
			contentHash(
				{ ...record(1), job_title: "Principal Engineer" },
				plugin.volatileFields,
			),
		).not.toBe(contentHash(record(1), plugin.volatileFields));
	});
});

// Shaped like the records of the first real snapshots (2026-11-22), with the
// text cut down. The IDs and companies are made up.
describe("linkedin.brightdata normalize (real record shape)", () => {
	const real = {
		url: "https://www.linkedin.com/jobs/view/senior-platform-engineer-at-acme-4492209148?_l=en",
		job_posting_id: "4492209148",
		job_title: "Senior Platform Engineer (Hybrid)",
		company_name: "Acme",
		company_id: "2135371",
		job_location: "Campinas, São Paulo, Brazil",
		job_summary: "Run the platform.",
		job_seniority_level: "Mid-Senior level",
		job_employment_type: "Full-time",
		job_posted_time: "5 days ago",
		job_num_applicants: 0,
		discovery_input: { location: "Brazil", keyword: "Platform Engineer" },
		apply_link: null,
		country_code: null,
		job_posted_date: "2026-11-17T02:46:45.521Z",
		job_poster: null,
		application_availability: true,
		job_description_formatted: "Run the platform.",
		job_base_pay_range: "CA$150,000.00/yr - CA$185,000.00/yr",
		base_salary: {
			min_amount: 150000,
			max_amount: 185000,
			currency: "CA$",
			payment_period: "yr",
		},
		is_easy_apply: false,
		timestamp: "2026-11-22T02:46:45.548Z",
		input: { url: "https://br.linkedin.com/jobs/view/4492209148" },
	};

	it("marks a posted date counted back from the scrape time as relative", () => {
		expect(plugin.normalize(real)).toMatchObject({
			sourcePostingId: "4492209148",
			applyUrl: null,
			postedAt: new Date("2026-11-17T02:46:45.521Z"),
			postedPrecision: "relative",
		});
	});

	it("keeps a posted date LinkedIn gave as exact", () => {
		expect(
			plugin.normalize({
				...real,
				job_posted_time: "1 day ago",
				job_posted_date: "2026-11-20T22:33:32.000Z",
			}),
		).toMatchObject({
			postedAt: new Date("2026-11-20T22:33:32.000Z"),
			postedPrecision: "exact",
		});
	});

	it("reads a currency symbol in base_salary and the workplace from the title", () => {
		expect(plugin.normalize(real)).toMatchObject({
			payMin: 150_000,
			payMax: 185_000,
			payCurrency: "CAD",
			workplace: "hybrid",
		});
		expect(
			plugin.normalize({
				...real,
				job_base_pay_range: undefined,
				base_salary: { ...real.base_salary, currency: "$" },
				job_title: "Staff Golang Engineer - Remote Work",
			}),
		).toMatchObject({ payCurrency: "USD", workplace: "remote" });
	});

	it("hashes a refetch the same when only the counted date and the poster moved", () => {
		const refetch = {
			...real,
			timestamp: "2026-11-22T02:52:10.000Z",
			job_posted_date: "2026-11-17T02:52:09.990Z",
			job_poster: { name: "Someone", url: "https://www.linkedin.com/in/x" },
		};
		expect(contentHash(refetch, plugin.volatileFields)).toBe(
			contentHash(real, plugin.volatileFields),
		);
	});
});
