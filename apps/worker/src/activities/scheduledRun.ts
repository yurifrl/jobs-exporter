// What a Temporal Schedule's workflow does: ask the API to run a filter, sync
// a feed, sweep expired postings or start an agent file's sandbox chat
// (`agents.chats.create`, S75), as `schedule`. See "Schedules" in docs/designs/exporter-v1.md.
// The API owns the admit step (budget, unattended rule, one unfinished run
// per filter and plugin), so a scheduled run is admitted and recorded exactly
// like one started from the page; the worker only knocks on the door.

import { STARTED_BY_HEADER } from "@exporter/contract";
import type {
	ScheduledRunResult,
	ScheduledRunWorkflowArgs,
} from "@exporter/contract/workflows";
import { appFetch, type FetchLike } from "@exporter/sources";
import { ApplicationFailure } from "@temporalio/common";

export type ScheduledRunDeps = {
	/** The API's base address, e.g. `http://127.0.0.1:4400` (`API_URL`). */
	apiUrl: string;
	/** Replaces the network in tests; `appFetch`'s refusals still apply. */
	fetch?: FetchLike;
};

/** The API route that starts `target`. */
export function routeFor(target: ScheduledRunWorkflowArgs): string {
	if (target.kind === "sweep") return "/api/retention/sweep";
	if (target.kind === "agent") return "/api/agents/chats";
	return target.kind === "filter"
		? `/api/filters/${target.filterId}/run`
		: `/api/feeds/${encodeURIComponent(target.plugin)}/sync`;
}

/**
 * The request body for `target`: an agent's chat names the agent, and the
 * API takes the message and inputs from the file's `schedule`.
 */
export function bodyFor(target: ScheduledRunWorkflowArgs): string {
	return target.kind === "agent"
		? JSON.stringify({ agent: target.agent })
		: "{}";
}

export function createScheduledRunActivities(deps: ScheduledRunDeps) {
	return {
		/**
		 * Asks the API to start `target`. A refusal (4xx) is an answer, not a
		 * failure: the API has recorded it, so it is returned. A 5xx means the
		 * API took the request and something broke after admission (a run may
		 * be recorded), so it is not retried. Only a request that got no answer
		 * is retried, by Temporal.
		 */
		async startScheduledRun(
			target: ScheduledRunWorkflowArgs,
		): Promise<ScheduledRunResult> {
			const response = await appFetch(
				new URL(routeFor(target), deps.apiUrl),
				{
					method: "POST",
					headers: {
						"content-type": "application/json",
						[STARTED_BY_HEADER]: "schedule",
					},
					body: bodyFor(target),
					signal: AbortSignal.timeout(60_000),
				},
				{ fetch: deps.fetch },
			);
			const body = (await response.json().catch(() => ({}))) as {
				runIds?: number[];
				runId?: number;
				total?: number;
				/** An agent's chat. */
				id?: number;
				message?: string;
			};
			const runIds =
				body.runIds ?? (body.runId === undefined ? [] : [body.runId]);
			if (response.status >= 500) {
				throw ApplicationFailure.nonRetryable(
					`The API answered ${response.status}: ${body.message ?? response.statusText}`,
					"ScheduledRunError",
				);
			}
			if (!response.ok) {
				return { status: response.status, runIds, message: body.message };
			}
			if (target.kind === "agent") {
				return { status: response.status, runIds: [], chatId: body.id };
			}
			return target.kind === "sweep"
				? { status: response.status, runIds, expired: body.total ?? 0 }
				: { status: response.status, runIds };
		},
	};
}

export type ScheduledRunActivities = ReturnType<
	typeof createScheduledRunActivities
>;
