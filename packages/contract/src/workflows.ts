/**
 * Names shared by the API (which starts workflows) and the worker (which runs
 * them). Both sides import these, so a rename on one side breaks the
 * typecheck or a test instead of failing silently at run time.
 *
 * Plain values and types only: the worker's workflow files run in Temporal's
 * sandbox, and this module must stay safe to import there.
 */

/** The Temporal task queue the worker listens on. */
export const TASK_QUEUE = "exporter";

/** Workflow type names, as registered by the worker. */
export const WORKFLOWS = {
	ping: "pingWorkflow",
	/**
	 * One admitted run of a search plugin. The API inserts the run (the admit
	 * step), then starts this workflow with the run's ID as its workflow ID.
	 */
	searchRun: "searchRunWorkflow",
	/**
	 * One sync of a feed plugin. The API inserts the run (kind `feed_sync`),
	 * then starts this workflow with the run's ID as its workflow ID.
	 */
	feedSync: "feedSyncWorkflow",
	/**
	 * What a Temporal Schedule starts: it asks the API to run a search or
	 * sync a feed, with `schedule` as the starter, so the run goes through
	 * the same admit step as one started from the page.
	 */
	scheduledRun: "scheduledRunWorkflow",
} as const;

/** What the ping workflow returns. */
export type PingWorkflowResult = { reply: "pong"; worker: string };

/**
 * The search-run workflow's one argument. The run row (search, plugin, cap,
 * who started it) is already in the `runs` table; the workflow reads it.
 */
export type SearchRunWorkflowArgs = { runId: number };

/**
 * The feed-sync workflow's one argument. The run row (plugin, who started
 * it) is already in the `runs` table; the workflow reads it.
 */
export type FeedSyncWorkflowArgs = { runId: number };

/**
 * The scheduled-run workflow's one argument: the search to run, or the feed
 * plugin to sync.
 */
export type ScheduledRunWorkflowArgs =
	| { kind: "search"; searchId: number }
	| { kind: "feed"; plugin: string };

/** What the scheduled-run workflow returns: the API's answer, in short. */
export type ScheduledRunResult = {
	/** The HTTP status of the API's answer. */
	status: number;
	/** The runs it started, or empty when it was refused. */
	runIds: number[];
	/** The API's message when it refused. */
	message?: string;
};
