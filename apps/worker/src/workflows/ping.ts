import type { PingWorkflowResult } from "@exporter/contract/workflows";
import { proxyActivities } from "@temporalio/workflow";
import type * as activities from "../activities/index.ts";

const { describeWorker } = proxyActivities<typeof activities>({
	startToCloseTimeout: "10 seconds",
});

/**
 * Returns a fixed reply plus the worker's runtime, read by an activity.
 * Registered under the name in `WORKFLOWS.ping` (@exporter/contract/workflows);
 * the function name is the workflow type, so renaming it breaks the API.
 */
export async function pingWorkflow(): Promise<PingWorkflowResult> {
	return { reply: "pong", worker: await describeWorker() };
}
