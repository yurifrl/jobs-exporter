// One sync of a feed plugin. See "Feed sync" in docs/designs/exporter-v1.md.
// The API inserts the run (kind `feed_sync`, nothing held against the
// ceiling) and starts this workflow; it runs the plugin's `sync` since the
// last successful sync, stores the records, links the postings to every
// enabled search, and finishes the run. Exact-link merging is milestone 5.
//
// Sandbox: imports only `@temporalio/workflow`, plain values and types.

import type { FeedSyncWorkflowArgs } from "@exporter/contract/workflows";
import { ActivityFailure, proxyActivities } from "@temporalio/workflow";
import type { ClassifyActivities } from "../activities/classify.ts";
import type {
	FeedSyncActivities,
	FeedSyncFinish,
	LoadedFeedSync,
} from "../activities/feedSync.ts";

/**
 * Classifying the stored postings. A few attempts only: a posting it misses
 * is classified by the next sweep.
 */
const classify = proxyActivities<ClassifyActivities>({
	startToCloseTimeout: "10 minutes",
	retry: { initialInterval: "5 seconds", maximumAttempts: 3 },
});

/** Reads and writes in Postgres: retried with backoff. */
const db = proxyActivities<FeedSyncActivities>({
	startToCloseTimeout: "1 minute",
	retry: { initialInterval: "1 second", maximumAttempts: 10 },
});

/**
 * The feed's requests. The activity heartbeats its progress (the feed's
 * board or page cursor and the counts so far); when an attempt dies (a
 * worker restart, a lost worker: no heartbeat for `heartbeatTimeout`) the
 * retry resumes from the last heartbeat, so the boards already read are not
 * asked again. Storing a record twice adds nothing (storeRecords upserts by
 * key). A feed error is not thrown, so it is never retried.
 */
const sync = proxyActivities<FeedSyncActivities>({
	// Himalayas makes up to 320 requests 2.5 seconds apart (about 13
	// minutes, more when it answers 429), and Greenhouse one per board for
	// about 210 boards, each request with its own time limit.
	startToCloseTimeout: "50 minutes",
	// The activity beats every 20 seconds even while a feed is quiet.
	heartbeatTimeout: "2 minutes",
	retry: {
		initialInterval: "5 seconds",
		backoffCoefficient: 2,
		maximumInterval: "1 minute",
		maximumAttempts: 5,
	},
});

export type FeedSyncResult = {
	runId: number;
	status: "ok" | "failed" | "skipped";
	fetched: number;
	invalid: number;
	stored: number;
	newPostings: number;
	linked: number;
	error: string | null;
};

/**
 * Registered under `WORKFLOWS.feedSync` (@exporter/contract/workflows); the
 * function name is the workflow type.
 */
export async function feedSyncWorkflow({
	runId,
}: FeedSyncWorkflowArgs): Promise<FeedSyncResult> {
	const result: FeedSyncResult = {
		runId,
		status: "failed",
		fetched: 0,
		invalid: 0,
		stored: 0,
		newPostings: 0,
		linked: 0,
		error: null,
	};

	async function end(
		status: FeedSyncFinish["status"],
		error: string | null,
	): Promise<FeedSyncResult> {
		await db.finishFeedSync({
			runId,
			status,
			error,
			counts: {
				fetched: result.fetched,
				invalid: result.invalid,
				stored: result.stored,
				newPostings: result.newPostings,
				linked: result.linked,
			},
		});
		result.status = status;
		result.error = error;
		return result;
	}

	// 0. Load. Nothing has been sent yet.
	let run: LoadedFeedSync;
	try {
		run = await db.loadFeedSync(runId);
	} catch (error) {
		return end("failed", `loading the run: ${message(error)}`);
	}
	if (run.status !== "running") {
		// Already finished (or refused): never sync for it again.
		return { ...result, status: "skipped" };
	}

	// 1. Sync and store. A feed error part way keeps what was stored.
	let postingIds: number[];
	let syncError: string | null;
	try {
		const stored = await sync.syncFeed({
			runId,
			plugin: run.plugin,
			since: run.since,
		});
		result.fetched = stored.fetched;
		result.invalid = stored.invalid;
		result.stored = stored.stored;
		result.newPostings = stored.newPostings;
		postingIds = stored.postingIds;
		syncError = stored.error;
	} catch (error) {
		return end("failed", `sync: ${message(error)}`);
	}

	// 2. Link the stored postings to every enabled search.
	try {
		const linked = await db.linkFeedSync({ runId, postingIds });
		result.linked = linked.linked;
	} catch (error) {
		return end("failed", `link: ${message(error)}`);
	}

	// 3. Classify the stored postings (D70, proposed). Not part of the run's
	// outcome: on failure they wait for the next classifier sweep.
	try {
		await classify.classifyPostings({ postingIds, runId });
	} catch {
		// `postings.classify` picks them up.
	}

	// 4. Finish. A sync that stopped on a feed error is `failed`, so the next
	// one asks from the last successful sync again.
	return syncError === null
		? end("ok", null)
		: end("failed", `sync: ${syncError}`);
}

/** The innermost message of an activity failure. */
function message(error: unknown): string {
	let current: unknown = error;
	while (current instanceof ActivityFailure && current.cause) {
		current = current.cause;
	}
	return current instanceof Error ? current.message : String(current);
}
