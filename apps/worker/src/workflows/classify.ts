// The classifier sweep (D69, proposed): classifies every stored posting that
// needs it, in batches, or every posting when `all` (after a rule changes
// without a version bump, or to redo Jev's answers). Started by
// `postings.classify`. Search runs and feed syncs classify their own
// postings as they store them; this catches the rest.
//
// Sandbox: imports only `@temporalio/workflow`, plain values and types.

import {
	CLASSIFY_PROGRESS_QUERY,
	type ClassifyWorkflowArgs,
	type ClassifyWorkflowResult,
} from "@exporter/contract/workflows";
import {
	continueAsNew,
	defineQuery,
	proxyActivities,
	setHandler,
} from "@temporalio/workflow";
import type { ClassifyActivities } from "../activities/classify.ts";

const activities = proxyActivities<ClassifyActivities>({
	// A batch with Jev: 200 requests, four at a time.
	startToCloseTimeout: "10 minutes",
	retry: { initialInterval: "5 seconds", maximumAttempts: 5 },
});

/** The totals so far, for the Classifier page. */
export const progressQuery = defineQuery<ClassifyWorkflowResult>(
	CLASSIFY_PROGRESS_QUERY,
);

/** Batches per workflow run before it continues as new, to keep history short. */
const BATCHES_PER_RUN = 100;

/**
 * Registered under `WORKFLOWS.classify` (@exporter/contract/workflows); the
 * function name is the workflow type.
 */
export async function classifyWorkflow(
	args: ClassifyWorkflowArgs,
): Promise<ClassifyWorkflowResult> {
	const total: ClassifyWorkflowResult = args.carried ?? {
		classified: 0,
		jevAsked: 0,
		jevAnswered: 0,
		jevFailed: 0,
		inputTokens: 0,
		jevError: null,
		jevEnabled: false,
		lastId: args.afterId ?? 0,
		all: args.all,
	};
	setHandler(progressQuery, () => total);
	let afterId = args.afterId ?? 0;
	for (let batch = 0; batch < BATCHES_PER_RUN; batch += 1) {
		const result = await activities.classifyPendingBatch({
			afterId,
			all: args.all,
		});
		total.classified += result.classified;
		total.jevAsked += result.jevAsked;
		total.jevAnswered += result.jevAnswered;
		total.jevFailed += result.jevFailed;
		total.inputTokens += result.inputTokens;
		total.jevError ??= result.jevError;
		total.jevEnabled = result.jevEnabled;
		total.lastId = result.lastId;
		if (result.done) return total;
		afterId = result.lastId;
	}
	return continueAsNew<typeof classifyWorkflow>({
		all: args.all,
		afterId,
		carried: total,
	});
}
