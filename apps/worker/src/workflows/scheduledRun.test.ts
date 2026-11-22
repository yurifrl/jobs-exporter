// The scheduled-run workflow against a fake API, in Temporal's test
// environment (never the live server): it asks the API to start the run as
// `schedule`, returns a refusal as an answer, and is what a Temporal Schedule
// starts.

import { fileURLToPath } from "node:url";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { STARTED_BY_HEADER } from "@exporter/contract";
import {
	type ScheduledRunResult,
	type ScheduledRunWorkflowArgs,
	TASK_QUEUE,
	WORKFLOWS,
} from "@exporter/contract/workflows";
import { WorkflowFailedError } from "@temporalio/testing";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createScheduledRunActivities } from "../activities/scheduledRun.ts";

type Seen = { method: string; path: string; startedBy: string | undefined };

/** What the fake API answers next, and what it was asked. */
const api = {
	status: 200,
	body: { runIds: [7] } as Record<string, unknown>,
	seen: [] as Seen[],
};

let server: Server;
let env: TestWorkflowEnvironment;
let worker: Worker;
let running: Promise<void>;

beforeAll(async () => {
	server = createServer((request, response) => {
		api.seen.push({
			method: request.method ?? "",
			path: request.url ?? "",
			startedBy: request.headers[STARTED_BY_HEADER] as string | undefined,
		});
		request.resume();
		request.on("end", () => {
			response.writeHead(api.status, { "content-type": "application/json" });
			response.end(JSON.stringify(api.body));
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;

	env = await TestWorkflowEnvironment.createLocal();
	worker = await Worker.create({
		connection: env.nativeConnection,
		taskQueue: TASK_QUEUE,
		workflowsPath: fileURLToPath(new URL("./index.ts", import.meta.url)),
		activities: createScheduledRunActivities({
			apiUrl: `http://127.0.0.1:${port}`,
		}),
	});
	running = worker.run();
}, 60_000);

afterAll(async () => {
	worker?.shutdown();
	await running;
	await env?.teardown();
	await new Promise((resolve) => server?.close(resolve));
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
	it("asks the API to run the search as schedule", async () => {
		const result = await execute({ kind: "search", searchId: 3 });
		expect(result).toEqual({ status: 200, runIds: [7] });
		expect(api.seen).toEqual([
			{ method: "POST", path: "/api/searches/3/run", startedBy: "schedule" },
		]);
	});

	it("asks the API to sync a feed", async () => {
		api.body = { runId: 9 };
		const result = await execute({ kind: "feed", plugin: "himalayas.api" });
		expect(result).toEqual({ status: 200, runIds: [9] });
		expect(api.seen[0]?.path).toBe("/api/feeds/himalayas.api/sync");
	});

	it("returns a refusal as an answer, asked once", async () => {
		api.status = 403;
		api.body = { message: "Refused: unattended_unenforced" };
		const result = await execute({ kind: "search", searchId: 3 });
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
		await expect(execute({ kind: "search", searchId: 3 })).rejects.toThrow(
			WorkflowFailedError,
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
