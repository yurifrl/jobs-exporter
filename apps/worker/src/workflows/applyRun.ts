// One preview or submit through a browser driver. The API records the attempt
// and starts this workflow under the attempt's workflow ID (`apply-run-<id>`).
// See docs/designs/submission-manager-sm4-submit.md.
//
// The workflow only sequences the activities and decides what stops a run
// before the click: a page that cannot be used, a required control with no
// value, a file that is not there. The one activity that can press Submit
// (`applyRun`) is never retried: after the click a second run could send the
// application twice. No clock, randomness or I/O is used here.
//
// Sandbox: imports only `@temporalio/workflow`, `@exporter/contract/workflows`
// (plain values and types) and types.

import type { Plan } from "@exporter/apply";
import type {
	ApplyRunResult,
	ApplyRunWorkflowArgs,
} from "@exporter/contract/workflows";
import { ActivityFailure, proxyActivities } from "@temporalio/workflow";
import type { ApplyActivities, RunResult } from "../activities/apply.ts";

/** Reading a page changes nothing: a failure is asked again twice. */
const planner = proxyActivities<ApplyActivities>({
	startToCloseTimeout: "2 minutes",
	retry: {
		initialInterval: "5 seconds",
		backoffCoefficient: 2,
		maximumAttempts: 3,
	},
});

/** The run that can press Submit: asked once, never again. */
const runner = proxyActivities<ApplyActivities>({
	startToCloseTimeout: "4 minutes",
	retry: { maximumAttempts: 1 },
});

/** Reads and writes in Postgres. */
const db = proxyActivities<ApplyActivities>({
	startToCloseTimeout: "1 minute",
	retry: { initialInterval: "1 second", maximumAttempts: 5 },
});

function messageOf(error: unknown): string {
	if (error instanceof ActivityFailure) {
		return error.cause instanceof Error
			? messageOf(error.cause)
			: error.message;
	}
	return error instanceof Error ? error.message : String(error);
}

const list = (items: readonly string[]) => items.join(", ");

/** What the plan could not fill, in words. */
function leftOut(plan: Plan): string[] {
	const notes: string[] = [];
	if (plan.unmatchedRequired.length > 0) {
		notes.push(
			`Required controls with no value: ${list(plan.unmatchedRequired)}.`,
		);
	}
	if (plan.unusedFields.length > 0) {
		notes.push(
			`Values that fit no control of the form: ${list(plan.unusedFields)}.`,
		);
	}
	return notes;
}

/**
 * Registered under `WORKFLOWS.applyRun` (@exporter/contract/workflows); the
 * function name is the workflow type, so renaming it breaks the API.
 */
export async function applyRunWorkflow(
	args: ApplyRunWorkflowArgs,
): Promise<ApplyRunResult> {
	const { attemptId } = args;

	async function stop(reason: string): Promise<ApplyRunResult> {
		await db.applyFinish({ attemptId, outcome: "failed", reason });
		return { outcome: "failed", reason };
	}

	let planned: Awaited<ReturnType<typeof planner.applyPlan>>;
	try {
		planned = await planner.applyPlan({ attemptId });
	} catch (error) {
		return stop(`The form could not be read: ${messageOf(error)}`);
	}
	if (!planned.ok) return stop(planned.reason);

	const { kind, plan, missingFiles } = planned;
	if (plan.problems.length > 0) return stop(plan.problems.join(" "));
	if (missingFiles.length > 0) {
		return stop(
			`Nothing was sent. Files not found on this machine: ${list(missingFiles)}.`,
		);
	}
	// A preview shows what is missing; a submit does not go without it.
	if (kind === "submit" && plan.unmatchedRequired.length > 0) {
		return stop(
			`Nothing was sent. ${leftOut(plan).join(" ")} Fill them on the page or apply by hand.`,
		);
	}

	let run: RunResult;
	try {
		run = await runner.applyRun({ attemptId, plan });
	} catch (error) {
		return stop(
			`The run stopped: ${messageOf(error)}.${
				kind === "submit"
					? " If it stopped after the click the form may have been sent: check before trying again."
					: ""
			}`,
		);
	}

	const notes = leftOut(plan);
	const reason =
		[run.reason, ...notes].filter((part) => part).join(" ") || null;
	await db.applyFinish({
		attemptId,
		outcome: run.outcome,
		reason,
		finalUrl: run.finalUrl,
		pageText: run.pageText,
		beforePath: run.beforePath,
		afterPath: run.afterPath,
	});
	return { outcome: run.outcome, reason };
}
