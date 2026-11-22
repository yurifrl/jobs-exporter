// `lever.api` over a trimmed REAL answer (Spotify's site, 2026-11-22; two
// postings, descriptions cut). No request is made: the network is a fake.

import { Posting } from "@exporter/postings";
import { describe, expect, it } from "vitest";
import { LEVER_BOARDS } from "./lever.api.boards.ts";
import { boardUrl, normalize, plugin } from "./lever.api.ts";
import {
	collect,
	fakeNetwork,
	feedContext,
	fixtureJson,
	json,
} from "./test-plugins/fake-feed.ts";

const site = fixtureJson<Record<string, unknown>[]>("lever.api.real.json");
const [salaried, remote] = site.map((job) => ({
	...job,
	board_token: "spotify",
	board_company: "Spotify",
})) as unknown as [Record<string, unknown>, Record<string, unknown>];

describe("lever.api", () => {
	it("declares itself, one request per site", () => {
		expect(plugin).toMatchObject({
			name: "lever.api",
			source: "lever",
			kind: "feed",
			enforcesRecordLimit: "free",
			maxRequests: LEVER_BOARDS.length,
		});
		expect(boardUrl("spotify")).toBe(
			"https://api.lever.co/v0/postings/spotify?mode=json",
		);
	});

	it("maps a real posting with a salary range and a hybrid label", () => {
		const posting = normalize(salaried);
		expect(Posting.safeParse(posting).success).toBe(true);
		expect(posting).toMatchObject({
			source: "lever",
			sourcePostingId: "b24fe5e5-dcb2-4238-a883-5fdb6bd404db",
			url: "https://jobs.lever.co/spotify/b24fe5e5-dcb2-4238-a883-5fdb6bd404db",
			applyUrl:
				"https://jobs.lever.co/spotify/b24fe5e5-dcb2-4238-a883-5fdb6bd404db/apply",
			title: "Accounting Analyst, Content Accounting",
			company: "Spotify",
			locationText: "New York, NY",
			workplace: "hybrid",
			postedAt: new Date(1794565648197),
			payMin: 75_645,
			payMax: 94_556,
			payCurrency: "USD",
		});
	});

	it("takes the remote label over the office location, and lists every location", () => {
		expect(normalize(remote)).toMatchObject({
			workplace: "remote",
			locationText: "New York, NY; San Francisco, CA",
		});
	});

	it("yields every posting whatever `since` is, with site and company added", async () => {
		const [first] = LEVER_BOARDS as [{ token: string; name: string }];
		const { network } = fakeNetwork({
			[boardUrl(first.token)]: () => json(site),
		});
		const out = await collect(
			plugin.sync(new Date("2026-11-01T00:00:00Z"), 1, feedContext(network)),
		);
		// The second posting is older than `since` and still listed: it comes too.
		expect(out).toEqual(
			site.map((posting) => ({
				...posting,
				board_token: first.token,
				board_company: first.name,
			})),
		);
	});

	it("reads only the companies the source's settings name, and refuses an unknown token", async () => {
		const [, second] = LEVER_BOARDS as [
			{ token: string; name: string },
			{ token: string; name: string },
		];
		const { calls, network } = fakeNetwork({
			[boardUrl(second.token)]: () => json(site),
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
