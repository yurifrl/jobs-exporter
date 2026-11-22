// What every Temporal Schedule the API keeps starts. See "Schedules" in
// docs/designs/exporter-v1.md: one activity asks the API to run the search
// or sync the feed as `schedule`; the API admits and records the run.
//
// Sandbox: imports only `@temporalio/workflow`, plain values and types.

import type {
	ScheduledRunResult,
	ScheduledRunWorkflowArgs,
} from "@exporter/contract/workflows";
import { proxyActivities } from "@temporalio/workflow";
import type { ScheduledRunActivities } from "../activities/scheduledRun.ts";

/**
 * Retried while the API does not answer (restarting, say), for about ten
 * minutes; a missed run is skipped, not caught up, so no longer.
 */
const api = proxyActivities<ScheduledRunActivities>({
	startToCloseTimeout: "90 seconds",
	retry: {
		initialInterval: "5 seconds",
		backoffCoefficient: 2,
		maximumInterval: "2 minutes",
		maximumAttempts: 8,
	},
});

/**
 * Registered under `WORKFLOWS.scheduledRun` (@exporter/contract/workflows);
 * the function name is the workflow type.
 */
export async function scheduledRunWorkflow(
	target: ScheduledRunWorkflowArgs,
): Promise<ScheduledRunResult> {
	return api.startScheduledRun(target);
}
