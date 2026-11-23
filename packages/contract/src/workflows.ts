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
	 * What a Temporal Schedule starts: it asks the API to run a filter, sync
	 * a feed or sweep expired postings, with `schedule` as the starter, so the run goes through
	 * the same admit step as one started from the page.
	 */
	scheduledRun: "scheduledRunWorkflow",
	/**
	 * The classifier sweep (D70, proposed): classifies stored postings that
	 * need it, or all of them. Started by `postings.classify`.
	 */
	classify: "classifyWorkflow",
	/**
	 * One agent run (SM6). The API inserts the `agent_runs` row, then starts
	 * this workflow under the workflow ID stored in that row (`agent-run-<id>`);
	 * an agent that calls another starts it as a child workflow.
	 */
	agentRun: "agentRunWorkflow",
	/**
	 * One preview or submit of a submission through a browser driver (SM4).
	 * The API inserts the `submission_attempts` row, then starts this workflow
	 * under the workflow ID stored in that row (`apply-run-<id>`).
	 */
	applyRun: "applyRunWorkflow",
} as const;

/** The fixed workflow ID of the classifier sweep: one at a time. */
export const CLASSIFY_WORKFLOW_ID = "exporter-classify";

/**
 * The classifier sweep's query: its totals so far (`ClassifyWorkflowResult`),
 * read by the Classifier page while it runs.
 */
export const CLASSIFY_PROGRESS_QUERY = "progress";

/** What the ping workflow returns. */
export type PingWorkflowResult = { reply: "pong"; worker: string };

/**
 * The search-run workflow's one argument. The run row (filter, plugin, cap,
 * who started it) is already in the `runs` table; the workflow reads it.
 */
export type SearchRunWorkflowArgs = { runId: number };

/**
 * The feed-sync workflow's one argument. The run row (plugin, who started
 * it) is already in the `runs` table; the workflow reads it.
 */
export type FeedSyncWorkflowArgs = { runId: number };

/**
 * The scheduled-run workflow's one argument: the filter to run, the feed
 * plugin to sync, or the daily retention sweep (`retention.sweep`).
 */
export type ScheduledRunWorkflowArgs =
	| { kind: "filter"; filterId: number }
	| { kind: "feed"; plugin: string }
	| { kind: "sweep" };

/** What the scheduled-run workflow returns: the API's answer, in short. */
export type ScheduledRunResult = {
	/** The HTTP status of the API's answer. */
	status: number;
	/** The runs it started, or empty when it was refused (and for a sweep). */
	runIds: number[];
	/** For a sweep: how many postings it expired. */
	expired?: number;
	/** The API's message when it refused. */
	message?: string;
};

/**
 * The agent-run workflow's one argument. The run row (inputs, who started it)
 * is already in the `agent_runs` table; `depth` is 0 for a run started by a
 * person or by chat and MCP, and one more for each agent that called it.
 */
export type AgentRunWorkflowArgs = {
	runId: number;
	agent: string;
	depth: number;
};

/** What the agent-run workflow returns: how the run ended. */
export type AgentRunResult = {
	status: "done" | "failed" | "cancelled";
	/** The model's last text; kept on a failed run that had one. */
	answer: string | null;
	error: string | null;
};

/**
 * The apply-run workflow's one argument. The attempt row (its kind, driver
 * and the fingerprint reviewed) is already in the `submission_attempts` table.
 */
export type ApplyRunWorkflowArgs = { attemptId: number };

/** What the apply-run workflow returns: how the attempt ended. */
export type ApplyRunResult = {
	outcome: "submitted" | "previewed" | "failed";
	reason: string | null;
};

/** What the classifier counts; the sweep returns the totals. */
export type ClassifyWorkflowResult = {
	classified: number;
	/** Postings Jev was asked about. */
	jevAsked: number;
	/** Attributes Jev answered with enough confidence. */
	jevAnswered: number;
	/** Postings whose Jev request failed; they are asked again by the next sweep. */
	jevFailed: number;
	inputTokens: number;
	jevError: string | null;
	/** Whether the worker had `OPENROUTER_API_KEY`, so Jev could be asked. */
	jevEnabled: boolean;
	/** The highest posting ID done so far. */
	lastId: number;
	/** `all`: every posting; otherwise only those that need it. */
	all: boolean;
};

/**
 * The classifier sweep's argument. `all`: every posting, not only those
 * that need it. `afterId` and `carried` are set when it continues as new.
 */
export type ClassifyWorkflowArgs = {
	all: boolean;
	afterId?: number;
	carried?: ClassifyWorkflowResult;
};
