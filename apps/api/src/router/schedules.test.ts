import { describe, expect, test } from "bun:test";
import { createApp } from "../app.ts";
import { allowedHosts } from "../origin.ts";
import type { Schedules } from "../schedules.ts";
import { testDeps } from "../test-deps.ts";

const BASE = "http://localhost:4400";
const HEADERS = { host: "localhost:4400", "content-type": "application/json" };
const noPing = async () => ({ reply: "pong" as const, worker: "test" });

function app(schedules?: Schedules) {
	return createApp({
		...testDeps(noPing, { schedules }),
		allowedHosts: allowedHosts(4400),
	});
}

describe("a filter's schedule over HTTP", () => {
	test("an invalid cron expression is refused with what is wrong", async () => {
		const response = await app().fetch(
			new Request(`${BASE}/api/filters`, {
				method: "POST",
				headers: HEADERS,
				body: JSON.stringify({ title: "SRE", schedule: "0 25 * * *" }),
			}),
		);
		expect(response.status).toBe(400);
		expect(JSON.stringify(await response.json())).toContain(
			'Invalid schedule: \\"25\\" is not a valid hour (0 to 23)',
		);
	});
});

describe("schedules.list", () => {
	test("says so when schedules are not set up", async () => {
		const response = await app().fetch(
			new Request(`${BASE}/api/schedules`, { headers: HEADERS }),
		);
		expect(await response.json()).toEqual({
			schedules: [],
			error: "Schedules are not set up in this process",
		});
	});

	test("returns what the schedules report", async () => {
		const listed = {
			schedules: [
				{
					id: "exporter-feed-remotive.api",
					kind: "feed" as const,
					filterId: null,
					plugin: "remotive.api",
					agent: null,
					spec: "every 24h",
					nextRunAt: "2026-11-22T00:00:00.000Z",
				},
			],
			error: null,
		};
		const fake: Schedules = {
			reconcile: async () => ({
				created: [],
				replaced: [],
				deleted: [],
				errors: [],
			}),
			changed: () => {},
			list: async () => listed,
			start: () => {},
			stop: () => {},
		};
		const response = await app(fake).fetch(
			new Request(`${BASE}/api/schedules`, { headers: HEADERS }),
		);
		expect(await response.json()).toEqual(listed);
	});
});
