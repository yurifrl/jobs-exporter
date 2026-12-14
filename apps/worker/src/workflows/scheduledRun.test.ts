// The scheduled-run workflow against a fake API (an injected fetch; nothing
// listens), in Temporal's test
// environment (never the live server): it asks the API to start the run as
// `schedule`, returns a refusal as an answer, and is what a Temporal Schedule
// starts.

import { fileURLToPath } from "node:url";
import { STARTED_BY_HEADER } from "@exporter/contract";
import {
	type ScheduledRunResult,
	type ScheduledRunWorkflowArgs,
	TASK_QUEUE,
	WORKFLOWS,
} from "@exporter/contract/workflows";
import type { FetchLike } from "@exporter/sources";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createScheduledRunActivities } from "../activities/scheduledRun.ts";

type Seen = {
	method: string;
	path: string;
	startedBy: string | undefined;
	body?: string;
};

/** What the fake API answers next, and what it was asked. */
const api = {
	status: 200,
	body: { runIds: [7] } as Record<string, unknown>,
	seen: [] as Seen[],
};

/** The fake API: records the request, answers what `api` says. */
const fakeFetch: FetchLike = async (input, init) => {
	const url = new URL(String(input));
	api.seen.push({
		method: init?.method ?? "GET",
		path: url.pathname,
		startedBy: new Headers(init?.headers).get(STARTED_BY_HEADER) ?? undefined,
		...(url.pathname === "/api/agents/chats"
			? { body: String(init?.body) }
			: {}),
	});
	return new Response(JSON.stringify(api.body), {
		status: api.status,
		headers: { "content-type": "application/json" },
	});
};

let env: TestWorkflowEnvironment;
let worker: Worker;
let running: Promise<void>;

beforeAll(async () => {
	env = await TestWorkflowEnvironment.createLocal();
	worker = await Worker.create({
		connection: env.nativeConnection,
		taskQueue: TASK_QUEUE,
		workflowsPath: fileURLToPath(new URL("./index.ts", import.meta.url)),
		activities: createScheduledRunActivities({
			apiUrl: "http://127.0.0.1:4400",
			fetch: fakeFetch,
		}),
	});
	running = worker.run();
}, 60_000);

afterAll(async () => {
	worker?.shutdown();
	await running;
	await env?.teardown();
});

beforeEach(() => {
	api.status = 200;
	api.body = { runIds: [7] };
	api.seen = [];
});

function execute(target: ScheduledRunWorkflowArgs) {
	return env.client.workflow.execute<
		(t: ScheduledRunWorkflowArgs) => Promise<ScheduledRunResult>
	>(WORKFLOWS.scheduledRun, {
		taskQueue: TASK_QUEUE,
		workflowId: `scheduled-test-${crypto.randomUUID()}`,
		args: [target],
	});
}

describe("scheduledRunWorkflow", () => {
	it("asks the API to run the filter as schedule", async () => {
		const result = await execute({ kind: "filter", filterId: 3 });
		expect(result).toEqual({ status: 200, runIds: [7] });
		expect(api.seen).toEqual([
			{ method: "POST", path: "/api/filters/3/run", startedBy: "schedule" },
		]);
	});

	it("asks the API to sync a feed", async () => {
		api.body = { runId: 9 };
		const result = await execute({ kind: "feed", plugin: "himalayas.api" });
		expect(result).toEqual({ status: 200, runIds: [9] });
		expect(api.seen[0]?.path).toBe("/api/feeds/himalayas.api/sync");
	});

	it("asks the API to sweep expired postings as schedule, and reports how many expired", async () => {
		api.body = {
			ttlDays: 7,
			total: 12,
			bySource: [{ source: "greenhouse", expired: 12 }],
		};
		const result = await execute({ kind: "sweep" });
		expect(result).toEqual({ status: 200, runIds: [], expired: 12 });
		expect(api.seen).toEqual([
			{ method: "POST", path: "/api/retention/sweep", startedBy: "schedule" },
		]);
	});

	it("asks the API to start an agent's sandbox chat as schedule (S75)", async () => {
		api.status = 200;
		api.body = { id: 41, state: "starting" };
		const result = await execute({ kind: "agent", agent: "company-brief" });
		expect(result).toEqual({ status: 200, runIds: [], chatId: 41 });
		expect(api.seen).toEqual([
			{
				method: "POST",
				path: "/api/agents/chats",
				startedBy: "schedule",
				body: '{"agent":"company-brief"}',
			},
		]);
	});

	it("returns an agent's refusal (its last chat still working) as an answer", async () => {
		api.status = 409;
		api.body = { message: "Refused: still_running" };
		const result = await execute({ kind: "agent", agent: "company-brief" });
		expect(result).toEqual({
			status: 409,
			runIds: [],
			message: "Refused: still_running",
		});
	});

	it("returns a refusal as an answer, asked once", async () => {
		api.status = 403;
		api.body = { message: "Refused: unattended_unenforced" };
		const result = await execute({ kind: "filter", filterId: 3 });
		expect(result).toEqual({
			status: 403,
			runIds: [],
			message: "Refused: unattended_unenforced",
		});
		expect(api.seen).toHaveLength(1);
	});

	it("fails without asking again when the API breaks after admission", async () => {
		api.status = 503;
		api.body = { message: "workflow_not_started" };
		await expect(execute({ kind: "filter", filterId: 3 })).rejects.toThrow(
			"Workflow execution failed",
		);
		expect(api.seen).toHaveLength(1);
	});

	it("is what a Temporal Schedule starts", async () => {
		const handle = await env.client.schedule.create({
			scheduleId: `exporter-feed-test-${crypto.randomUUID()}`,
			spec: { intervals: [{ every: "24h" }] },
			action: {
				type: "startWorkflow",
				workflowType: WORKFLOWS.scheduledRun,
				taskQueue: TASK_QUEUE,
				args: [{ kind: "feed", plugin: "remotive.api" }],
			},
		});
		try {
			await handle.trigger();
			for (let i = 0; i < 100 && api.seen.length === 0; i++) {
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			expect(api.seen).toEqual([
				{
					method: "POST",
					path: "/api/feeds/remotive.api/sync",
					startedBy: "schedule",
				},
			]);
		} finally {
			await handle.delete();
		}
	});
});
