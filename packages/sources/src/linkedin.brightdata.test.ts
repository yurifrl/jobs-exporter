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
	identifier: "staff",
	title: "staff engineer",
	location: "Brazil",
	remote: "only",
	maxAgeDays: 5,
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
			enforcesRecordLimit: "unknown",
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
			identifier: "n",
			title: "t",
			remote: "any",
			maxAgeDays: 5,
		}).input[0];
		expect(input).toEqual({
			location: "Worldwide",
			keyword: "t",
			time_range: "Past week",
		});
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
