// Asks the substrate host whether `ax` answers: `agents.list` reports it as
// the substrate's state. See "Off, or out of reach" in
// docs/designs/substrate-agents.md.
//
// Sandbox: imports only `@temporalio/workflow`, `@exporter/contract/workflows`
// and types.

import {
	SUBSTRATE_TASK_QUEUE,
	type SubstrateActivities,
	type SubstrateProbeResult,
} from "@exporter/contract/workflows";
import {
	ActivityFailure,
	proxyActivities,
	TimeoutFailure,
} from "@temporalio/workflow";

/**
 * No poller within 5 s means the host is down. `ax get tasks` has 8 s,
 * inside the API's 10 s deadline, and is not asked twice.
 */
const { substrateProbe } = proxyActivities<SubstrateActivities>({
	taskQueue: SUBSTRATE_TASK_QUEUE,
	scheduleToStartTimeout: "5 seconds",
	startToCloseTimeout: "8 seconds",
	retry: { maximumAttempts: 1 },
});

/**
 * Registered under `WORKFLOWS.substrateProbe` (@exporter/contract/workflows);
 * the function name is the workflow type.
 */
export async function substrateProbeWorkflow(): Promise<SubstrateProbeResult> {
	try {
		const { tasks } = await substrateProbe();
		return { state: "ready", tasks };
	} catch (error) {
		if (
			error instanceof ActivityFailure &&
			error.cause instanceof TimeoutFailure &&
			error.cause.timeoutType === "SCHEDULE_TO_START"
		) {
			return { state: "host_down" };
		}
		if (
			error instanceof ActivityFailure &&
			error.cause instanceof TimeoutFailure
		) {
			return {
				state: "unreachable",
				error: "ax get tasks did not answer within 8 seconds",
			};
		}
		const cause =
			error instanceof ActivityFailure && error.cause instanceof Error
				? error.cause.message
				: error instanceof Error
					? error.message
					: String(error);
		return { state: "unreachable", error: cause };
	}
}
