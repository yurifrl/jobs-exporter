import { fileURLToPath } from "node:url";
import {
	type PingWorkflowResult,
	TASK_QUEUE,
	WORKFLOWS,
} from "@exporter/contract/workflows";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as activities from "../activities/index.ts";
import * as workflows from "./index.ts";

let env: TestWorkflowEnvironment;

beforeAll(async () => {
	env = await TestWorkflowEnvironment.createLocal();
});

afterAll(async () => {
	await env?.teardown();
});

describe("the link between the API and the worker", () => {
	it("registers every workflow name the contract lists", () => {
		// Fails fast when a workflow is renamed on one side only; without it
		// the start below would wait for a worker that never picks it up.
		expect(Object.keys(workflows)).toEqual(
			expect.arrayContaining(Object.values(WORKFLOWS)),
		);
	});

	it("runs ping started by the contract's name and task queue", async () => {
		const worker = await Worker.create({
			connection: env.nativeConnection,
			taskQueue: TASK_QUEUE,
			// The same file worker.ts registers.
			workflowsPath: fileURLToPath(new URL("./index.ts", import.meta.url)),
			activities,
		});

		// Started by name, the way apps/api starts it: nothing here imports
		// the workflow function.
		const result = await worker.runUntil(
			env.client.workflow.execute<() => Promise<PingWorkflowResult>>(
				WORKFLOWS.ping,
				{
					taskQueue: TASK_QUEUE,
					workflowId: `ping-test-${Date.now()}`,
					workflowExecutionTimeout: "30 seconds",
				},
			),
		);

		const expected: PingWorkflowResult = {
			reply: "pong",
			worker: `bun ${process.versions.bun}`,
		};
		expect(result).toEqual(expected);
		expect(result.worker).toMatch(/^bun \d+\.\d+\.\d+/);
		// The worker runs on Bun (`bunx --bun vitest`), so the test must too.
		expect(process.versions.bun).toBeDefined();
	});
});
