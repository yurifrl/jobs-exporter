// `greenhouse.api` over a trimmed REAL answer (GitLab's board, 2026-11-22;
// two jobs, descriptions cut). No request is made: the network is a fake.

import { Posting } from "@exporter/postings";
import { describe, expect, it } from "vitest";
import { GREENHOUSE_BOARDS } from "./greenhouse.api.boards.ts";
import { boardUrl, normalize, plugin } from "./greenhouse.api.ts";
import {
	collect,
	fakeNetwork,
	feedContext,
	fixtureJson,
	json,
} from "./test-plugins/fake-feed.ts";

const board = fixtureJson<{ jobs: Record<string, unknown>[] }>(
	"greenhouse.api.real.json",
);
const [paid, unpaid] = board.jobs.map((job) => ({
	...job,
	board_token: "gitlab",
})) as unknown as [Record<string, unknown>, Record<string, unknown>];

describe("greenhouse.api", () => {
	it("declares itself, one request per board", () => {
		expect(plugin).toMatchObject({
			name: "greenhouse.api",
			source: "greenhouse",
			provider: "api",
			kind: "feed",
			enforcesRecordLimit: "free",
			requiredEnv: [],
			maxRequests: GREENHOUSE_BOARDS.length,
		});
		expect(GREENHOUSE_BOARDS.length).toBeGreaterThan(100);
		expect(new Set(GREENHOUSE_BOARDS).size).toBe(GREENHOUSE_BOARDS.length);
		expect(boardUrl("gitlab")).toBe(
			"https://boards-api.greenhouse.io/v1/boards/gitlab/jobs?content=true",
		);
	});

	it("maps a real job, with the pay range stated in its description", () => {
		const posting = normalize(paid);
		expect(Posting.safeParse(posting).success).toBe(true);
		expect(posting).toMatchObject({
			source: "greenhouse",
			sourcePostingId: "gitlab:8638232002",
			url: "https://job-boards.greenhouse.io/gitlab/jobs/8638232002",
			applyUrl: "https://job-boards.greenhouse.io/gitlab/jobs/8638232002",
			title: "AI Transformation Owner, CRO",
			company: "GitLab",
			locationText: "Remote, United States",
			workplace: "remote",
			postedAt: new Date("2026-07-22T17:38:40Z"),
			postedPrecision: "exact",
			payMin: 139_200,
			payMax: 235_200,
			payCurrency: "USD",
			payText: "$139,200—$235,200 USD",
		});
		expect(posting.description).toMatch(/^GitLab is the intelligent/);
		expect(posting.description).not.toMatch(/<|&lt;/);
	});

	it("leaves pay empty when the description states none", () => {
		expect(normalize(unpaid)).toMatchObject({
			sourcePostingId: "gitlab:8704363002",
			workplace: "remote",
			payMin: null,
			payMax: null,
			payText: null,
		});
	});

	it("throws for a job with no board token", () => {
		expect(() => normalize({ ...paid, board_token: undefined })).toThrow(
			/board_token/,
		);
	});

	it("reads each board, yields every job whatever `since` is, skips a failing board", async () => {
		const [first, second, third] = GREENHOUSE_BOARDS as [
			string,
			string,
			string,
		];
		const { calls, network } = fakeNetwork({
			[boardUrl(first)]: () => json(board),
			[boardUrl(second)]: () => json({ message: "not found" }, 404),
			[boardUrl(third)]: () => json({ jobs: [], meta: { total: 0 } }),
		});
		const ctx = feedContext(network);
		// Updated 2026-11-06 and 2026-11-10: both come, though only the second
		// is since the 8th. A job still listed is seen again (D72).
		const out = await collect(
			plugin.sync(new Date("2026-11-08T00:00:00Z"), 3, ctx),
		);
		expect(calls).toHaveLength(3);
		expect(ctx.pauses).toEqual([500, 500]);
		expect(out).toEqual(
			board.jobs.map((job) => ({ ...job, board_token: first })),
		);
	});

	it("checkpoints before each board and resumes from a checkpoint", async () => {
		const [first, second, third] = GREENHOUSE_BOARDS as [
			string,
			string,
			string,
		];
		const { calls, network } = fakeNetwork({
			[boardUrl(second)]: () => json({ message: "not found" }, 404),
			[boardUrl(third)]: () => json(board),
		});
		const cursors: unknown[] = [];
		const ctx = {
			...feedContext(network),
			// Board 0 was read before the restart.
			resumeFrom: { next: 1, failed: [] },
			checkpoint: (cursor: unknown) => cursors.push(structuredClone(cursor)),
		};
		const out = await collect(plugin.sync(new Date(0), 3, ctx));
		expect(calls.map(String)).toEqual([boardUrl(second), boardUrl(third)]);
		expect(cursors).toEqual([
			{ next: 1, failed: [] },
			{ next: 2, failed: [expect.stringContaining(second)] },
		]);
		expect(out).toHaveLength(2);

		// Boards that failed before the restart still count.
		const resumed = {
			...feedContext(network),
			resumeFrom: { next: 1, failed: [`${first} (HTTP 500)`] },
		};
		await expect(collect(plugin.sync(new Date(0), 3, resumed))).rejects.toThrow(
			/2 of 3 boards failed/,
		);
	});

	it("reads only the companies the source's settings name, and refuses an unknown token", async () => {
		const [, second, third] = GREENHOUSE_BOARDS as [string, string, string];
		const { calls, network } = fakeNetwork({
			[boardUrl(second)]: () => json(board),
			[boardUrl(third)]: () => json({ jobs: [] }),
		});
		const ctx = {
			...feedContext(network),
			settings: { companies: [third, second] },
		};
		const out = await collect(plugin.sync(new Date(0), 99, ctx));
		// The boards file's order, only the two named.
		expect(calls).toEqual([boardUrl(second), boardUrl(third)]);
		expect(out).toHaveLength(2);

		expect(plugin.settingsFields?.parse({})).toEqual({ companies: [] });
		expect(
			plugin.settingsFields?.safeParse({ companies: ["no-such-board"] })
				.success,
		).toBe(false);
		expect(plugin.customFields).toBeUndefined();
		const bad = { ...feedContext(network), settings: { companies: ["nope"] } };
		await expect(collect(plugin.sync(new Date(0), 99, bad))).rejects.toThrow();
		expect(calls).toHaveLength(2);
	});

	it("fails when more than half the boards fail", async () => {
		const [first] = GREENHOUSE_BOARDS as [string];
		const { network } = fakeNetwork({
			[boardUrl(first)]: () => json({}, 500),
		});
		await expect(
			collect(plugin.sync(new Date(0), 1, feedContext(network))),
		).rejects.toThrow(/1 of 1 boards failed/);
	});
});
