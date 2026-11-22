// `ashby.api` over a trimmed REAL answer (Ramp's board, 2026-11-22; two jobs,
// descriptions cut). No request is made: the network is a fake.

import { Posting } from "@exporter/postings";
import { describe, expect, it } from "vitest";
import { ASHBY_BOARDS } from "./ashby.api.boards.ts";
import { boardUrl, normalize, plugin } from "./ashby.api.ts";
import {
	collect,
	fakeNetwork,
	feedContext,
	fixtureJson,
	json,
} from "./test-plugins/fake-feed.ts";

const board = fixtureJson<{ jobs: Record<string, unknown>[] }>(
	"ashby.api.real.json",
);
const [hybrid, remote] = board.jobs.map((job) => ({
	...job,
	board_token: "ramp",
	board_company: "Ramp",
})) as unknown as [Record<string, unknown>, Record<string, unknown>];

describe("ashby.api", () => {
	it("declares itself, one request per board", () => {
		expect(plugin).toMatchObject({
			name: "ashby.api",
			source: "ashby",
			kind: "feed",
			enforcesRecordLimit: "free",
			maxRequests: ASHBY_BOARDS.length,
		});
		expect(boardUrl("ramp")).toBe(
			"https://api.ashbyhq.com/posting-api/job-board/ramp?includeCompensation=true",
		);
	});

	it("maps a real job: salary component, workplace label, every location", () => {
		const posting = normalize(hybrid);
		expect(Posting.safeParse(posting).success).toBe(true);
		expect(posting).toMatchObject({
			source: "ashby",
			sourcePostingId: "34413f8d-26bf-4bbc-8ade-eb309a0e2245",
			url: "https://jobs.ashbyhq.com/ramp/34413f8d-26bf-4bbc-8ade-eb309a0e2245",
			applyUrl:
				"https://jobs.ashbyhq.com/ramp/34413f8d-26bf-4bbc-8ade-eb309a0e2245/application",
			title: "Software Engineer, Security, Cloud",
			company: "Ramp",
			locationText:
				"New York, NY (HQ); Remote (Canada); Remote (US); Miami, FL",
			workplace: "hybrid",
			postedAt: new Date("2026-04-07T17:12:35.753Z"),
			payMin: 211_400,
			payMax: 290_600,
			payCurrency: "USD",
			payText: "$211.4K - $290.6K",
		});
	});

	it("keeps the salary's currency code over the symbol in its summary", () => {
		// Sardine, Support Engineer (live database, 2026-11-22), trimmed: the
		// summary "MX$826K - MX$1M" was read as US dollars.
		const posting = normalize({
			...remote,
			compensation: {
				summaryComponents: [
					{
						interval: "NONE",
						minValue: null,
						maxValue: null,
						currencyCode: null,
						compensationType: "EquityPercentage",
					},
					{
						interval: "1 YEAR",
						minValue: 826000,
						maxValue: 1000000,
						currencyCode: "MXN",
						compensationType: "Salary",
					},
				],
				scrapeableCompensationSalarySummary: "MX$826K - MX$1M",
			},
		});
		expect(posting).toMatchObject({
			payMin: 826_000,
			payMax: 1_000_000,
			payCurrency: "MXN",
			payText: "MX$826K - MX$1M",
		});
	});

	it("reads a remote job", () => {
		expect(normalize(remote)).toMatchObject({
			workplace: "remote",
			payMin: 234_000,
			payMax: 260_000,
		});
	});

	it("yields every listed job whatever `since` is, and leaves out an unlisted one", async () => {
		const [first] = ASHBY_BOARDS as [{ token: string; name: string }];
		const unlisted = { ...board.jobs[1], id: "x", isListed: false };
		const { network } = fakeNetwork({
			[boardUrl(first.token)]: () =>
				json({ ...board, jobs: [...board.jobs, unlisted] }),
		});
		const out = await collect(
			plugin.sync(new Date("2026-06-01T00:00:00Z"), 1, feedContext(network)),
		);
		// `since` is later than every job: they are all still listed, so all come.
		expect(out).toEqual(
			board.jobs.map((job) => ({
				...job,
				board_token: first.token,
				board_company: first.name,
			})),
		);
	});

	it("reads only the companies the source's settings name, and refuses an unknown token", async () => {
		const [, second] = ASHBY_BOARDS as [
			{ token: string; name: string },
			{ token: string; name: string },
		];
		const { calls, network } = fakeNetwork({
			[boardUrl(second.token)]: () => json(board),
		});
		const ctx = {
			...feedContext(network),
			settings: { companies: [second.token] },
		};
		await collect(plugin.sync(new Date(0), 99, ctx));
		expect(calls).toEqual([boardUrl(second.token)]);

		expect(plugin.settingsFields?.parse({})).toEqual({ companies: [] });
		expect(
			plugin.settingsFields?.safeParse({ companies: ["no-such-board"] })
				.success,
		).toBe(false);
		const bad = { ...feedContext(network), settings: { companies: ["nope"] } };
		await expect(collect(plugin.sync(new Date(0), 99, bad))).rejects.toThrow();
	});
});
