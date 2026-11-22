// One admitted run of a search plugin. See "A search run" in
// docs/designs/exporter-v1.md. The API inserts the run (the admit step) and
// starts this workflow; it ends with the run finished. Saving the provider's
// run ID and the finish step retry until the database answers, so a database
// outage delays the end instead of leaving the run `running` for ever. A run
// stuck anyway (the worker gone for good) is cleared with `runs.abandon`.
//
// Sandbox: imports only `@temporalio/workflow`, plain values and types.

import type { SearchRunWorkflowArgs } from "@exporter/contract/workflows";
import {
	ActivityFailure,
	ApplicationFailure,
	proxyActivities,
	sleep,
} from "@temporalio/workflow";
import type { ClassifyActivities } from "../activities/classify.ts";
import type {
	FinishOutcome,
	SearchRunActivities,
} from "../activities/searchRun.ts";

/** How often to ask the provider whether its run is ready. */
export const POLL_INTERVAL_MS = 15_000;
/** How long to wait for the provider's run before giving up. */
export const POLL_DEADLINE_MS = 30 * 60_000;

/**
 * Classifying the stored postings. A few attempts only: a posting it misses
 * is classified by the next sweep.
 */
const classify = proxyActivities<ClassifyActivities>({
	startToCloseTimeout: "10 minutes",
	retry: { initialInterval: "5 seconds", maximumAttempts: 3 },
});

/** Reads and writes in Postgres: retried with backoff. */
const db = proxyActivities<SearchRunActivities>({
	startToCloseTimeout: "1 minute",
	retry: { initialInterval: "1 second", maximumAttempts: 10 },
});

/**
 * The writes that must land once the provider may bill: saving its run ID
 * and finishing the run. Both only change a `running` row, so repeating them
 * is safe; they retry with no attempt limit (a non-retryable failure, a logic
 * error, still stops them).
 */
const durable = proxyActivities<SearchRunActivities>({
	startToCloseTimeout: "1 minute",
	retry: {
		initialInterval: "1 second",
		backoffCoefficient: 2,
		maximumInterval: "5 minutes",
		maximumAttempts: 0,
	},
});

/** `ApplicationFailure` type of a trigger the provider did not accept. */
const TRIGGER_NOT_ACCEPTED = "TriggerNotAccepted";

/** Starts the provider run, which bills. One attempt, never retried. */
const once = proxyActivities<SearchRunActivities>({
	// The plugin's own request limit is 60 seconds.
	startToCloseTimeout: "2 minutes",
	retry: { maximumAttempts: 1 },
});

/** One status question; the loop below asks again every 15 seconds. */
const polling = proxyActivities<SearchRunActivities>({
	startToCloseTimeout: "90 seconds",
	retry: { initialInterval: "5 seconds", maximumAttempts: 3 },
});

/** Download and store: safe to repeat, so retried. */
const download = proxyActivities<SearchRunActivities>({
	startToCloseTimeout: "15 minutes",
	retry: {
		initialInterval: "10 seconds",
		backoffCoefficient: 2,
		maximumAttempts: 5,
	},
});

export type SearchRunResult = {
	runId: number;
	status: "ok" | "failed" | "unknown" | "skipped";
	fetched: number;
	invalid: number;
	stored: number;
	newPostings: number;
	linked: number;
	/** Of `linked`, those that fail the filter's title rule. */
	loose: number;
	capHit: boolean;
	error: string | null;
};

/**
 * Registered under `WORKFLOWS.searchRun` (@exporter/contract/workflows); the
 * function name is the workflow type.
 */
export async function searchRunWorkflow({
	runId,
}: SearchRunWorkflowArgs): Promise<SearchRunResult> {
	const result: SearchRunResult = {
		runId,
		status: "failed",
		fetched: 0,
		invalid: 0,
		stored: 0,
		newPostings: 0,
		linked: 0,
		loose: 0,
		capHit: false,
		error: null,
	};
	let plugin = "";

	async function end(outcome: FinishOutcome): Promise<SearchRunResult> {
		await durable.finish({ ...outcome, runId, plugin });
		result.status = outcome.status;
		result.error = outcome.error;
		result.capHit = "capHit" in outcome ? outcome.capHit : false;
		return result;
	}

	const counts = () => ({
		fetched: result.fetched,
		invalid: result.invalid,
		stored: result.stored,
		newPostings: result.newPostings,
		linked: result.linked,
		loose: result.loose,
	});

	// 0. Load. Nothing has been sent yet, so a failure bills nothing.
	let run: Awaited<ReturnType<SearchRunActivities["loadRun"]>>;
	try {
		run = await db.loadRun(runId);
	} catch (error) {
		return end({
			status: "failed",
			recordsBilled: 0,
			capHit: false,
			counts: counts(),
			error: `loading the run: ${message(error)}`,
			providerRunId: null,
		});
	}
	plugin = run.plugin;
	if (run.status !== "running") {
		// Already finished (or refused): never trigger again.
		return { ...result, status: "skipped" };
	}

	// 1. Trigger, once. A failure or timeout may still have started a billed
	// run at the provider: the run ends `unknown` and keeps its cap.
	let providerRunId = run.providerRunId;
	if (providerRunId === null) {
		try {
			providerRunId = await once.trigger({
				plugin: run.plugin,
				search: run.search,
				cap: run.recordCap,
				since: run.since,
			});
		} catch (error) {
			if (notAccepted(error)) {
				// Nothing was sent, or the provider refused it: nothing billed.
				return end({
					status: "failed",
					recordsBilled: 0,
					capHit: false,
					counts: counts(),
					error: `trigger: ${message(error)}`,
					providerRunId: null,
				});
			}
			return end({ status: "unknown", error: `trigger: ${message(error)}` });
		}
		await durable.saveProviderRunId({ runId, providerRunId });
	}

	// From here the provider may bill up to the cap. Until the download says
	// how many records came back, a failure counts the whole cap.
	const failed = (error: string, recordsBilled: number) =>
		end({
			status: "failed",
			recordsBilled,
			capHit: false,
			counts: counts(),
			error,
			providerRunId,
		});

	// 2. Poll on workflow timers until ready, failed, or the deadline.
	const deadline = Date.now() + POLL_DEADLINE_MS;
	let lastError: string | null = null;
	for (;;) {
		try {
			const status = await polling.poll({ plugin: run.plugin, providerRunId });
			if (status.status === "ready") break;
			if (status.status === "failed") {
				// A provider that enforces the limit (or does not bill) returned
				// and billed nothing.
				// Any other may bill records it did not deliver (Bright Data
				// bills records that fail on bad input): the cap is counted.
				return failed(
					`provider run failed: ${status.reason}`,
					run.enforcesRecordLimit === "yes" ||
						run.enforcesRecordLimit === "free"
						? 0
						: run.recordCap,
				);
			}
			lastError = null;
		} catch (error) {
			// Keep asking until the deadline; a network error is not an answer.
			lastError = message(error);
		}
		if (Date.now() >= deadline) {
			return failed(
				`provider run not ready after ${POLL_DEADLINE_MS / 60_000} minutes${
					lastError ? ` (last poll error: ${lastError})` : ""
				}`,
				// It may still finish and bill at the provider.
				run.recordCap,
			);
		}
		await sleep(POLL_INTERVAL_MS);
	}

	// 3. Download and store.
	let postingIds: number[];
	try {
		const stored = await download.downloadAndStore({
			runId,
			plugin: run.plugin,
			providerRunId,
		});
		result.fetched = stored.fetched;
		result.invalid = stored.invalid;
		result.stored = stored.stored;
		result.newPostings = stored.newPostings;
		result.capHit = stored.fetched >= run.recordCap;
		postingIds = stored.postingIds;
	} catch (error) {
		return failed(`download: ${message(error)}`, run.recordCap);
	}

	// 4. Link the run's postings to the filter.
	try {
		const linked = await db.link({
			runId,
			filterId: run.filterId,
			postingIds,
		});
		result.linked = linked.linked;
		result.loose = linked.loose;
	} catch (error) {
		return failed(`link: ${message(error)}`, result.fetched);
	}

	// 5. Classify the stored postings (D70, proposed). Not part of the run's
	// outcome: on failure they wait for the next classifier sweep.
	try {
		await classify.classifyPostings({ postingIds, runId });
	} catch {
		// `postings.classify` picks them up.
	}

	// 6. Finish: records billed are the records returned.
	return end({
		status: "ok",
		recordsBilled: result.fetched,
		capHit: result.capHit,
		counts: counts(),
		error: null,
		providerRunId,
	});
}

/** Whether the trigger activity said the provider did not accept the run. */
function notAccepted(error: unknown): boolean {
	return (
		error instanceof ActivityFailure &&
		error.cause instanceof ApplicationFailure &&
		error.cause.type === TRIGGER_NOT_ACCEPTED
	);
}

/** The innermost message of an activity failure. */
function message(error: unknown): string {
	let current: unknown = error;
	while (current instanceof ActivityFailure && current.cause) {
		current = current.cause;
	}
	return current instanceof Error ? current.message : String(current);
}
