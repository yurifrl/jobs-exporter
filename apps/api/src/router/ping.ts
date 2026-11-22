import { TASK_QUEUE } from "@exporter/contract/workflows";
import { ORPCError } from "@orpc/server";
import { BadWorkerAnswer, type RunPing } from "../temporal.ts";
import { os } from "./base.ts";

/**
 * `ping`: runs the ping workflow on the worker and returns its reply. A
 * failure says why: a bad answer from the worker is a 502, no answer
 * (Temporal unreachable, no worker, a timeout) is a 503.
 */
export function ping(runPing: RunPing) {
	return os.ping.handler(async () => {
		try {
			const result = await runPing();
			return {
				reply: result.reply,
				via: `worker (${result.worker}) on task queue ${TASK_QUEUE}`,
			};
		} catch (error) {
			const cause = error instanceof Error ? error.message : String(error);
			if (error instanceof BadWorkerAnswer) {
				throw new ORPCError("BAD_GATEWAY", {
					message: `The worker gave a bad answer to the ping: ${cause}`,
					cause: error,
				});
			}
			throw new ORPCError("SERVICE_UNAVAILABLE", {
				message: `The worker did not answer the ping: ${cause}`,
				cause: error,
			});
		}
	});
}
