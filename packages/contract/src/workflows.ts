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
	/**
	 * One sandbox chat (docs/designs/substrate-agents.md), workflow ID
	 * `agent-chat-<id>`. The API starts it with `signalWithStart`; it calls
	 * the substrate host's activities on `SUBSTRATE_TASK_QUEUE`.
	 */
	agentChat: "agentChatWorkflow",
	/** Asks the substrate host whether `ax` answers (`agents.list`). */
	substrateProbe: "substrateProbeWorkflow",
} as const;

/** The task queue of the substrate host (apps/substrate): activities only. */
export const SUBSTRATE_TASK_QUEUE = "exporter-substrate";

/**
 * The chat workflow's signals. Each only wakes it: what to do is read from
 * the chat's rows. `wake`: a message was queued or retried. `stop`: stop the
 * current turn (not stored: it ends the turn running now). `pause` (slice
 * 4). `delete`: `desired` is `deleted`.
 */
export const CHAT_SIGNALS = {
	wake: "wake",
	stop: "stop",
	pause: "pause",
	delete: "delete",
} as const;
export type ChatSignal = keyof typeof CHAT_SIGNALS;

/** The chat workflow's one argument; continue-as-new carries only this. */
export type AgentChatWorkflowArgs = { chatId: number };

/** What the probe workflow says of the substrate. */
export type SubstrateProbeResult =
	| { state: "ready"; tasks: number }
	| { state: "host_down" }
	| { state: "unreachable"; error: string };

/** One turn of a chat: the message and the attempt it runs as. */
export type SubstrateTurnArgs = {
	chatId: number;
	messageId: number;
	attempt: number;
};

/** How a turn ended. Its parts are already in Postgres. */
export type SubstrateTurnResult =
	| {
			ok: true;
			session: { id: string; at: string | null };
			inputTokens: number;
			outputTokens: number;
	  }
	| {
			ok: false;
			error: string;
			inputTokens: number;
			outputTokens: number;
			/**
			 * The turn left no output and its process is gone: the connection
			 * or the harness's start failed. The workflow starts it again as a
			 * new attempt, at most `MAX_AUTOMATIC_RETRIES` times (S74).
			 */
			noOutput?: boolean;
	  };

/**
 * The substrate host's activities, on `SUBSTRATE_TASK_QUEUE`. A plain type,
 * so the worker's workflows name them without importing the host; the host
 * implements it with `satisfies SubstrateActivities`. Each reads the chat's
 * row itself (its task, harness and session).
 */
export type SubstrateActivities = {
	/** Creates or resumes the chat's task, waits until it runs, sets it up. */
	substrateBringUp(args: { chatId: number }): Promise<{ taskName: string }>;
	/** Runs (or re-attaches to) one turn and writes its parts as they stream. */
	substrateTurn(args: SubstrateTurnArgs): Promise<SubstrateTurnResult>;
	/** Ends the chat's running turn in the sandbox, if any. */
	substrateStopTurn(args: { chatId: number }): Promise<void>;
	/** Suspends the chat's task (slice 4). */
	substrateSuspend(args: { chatId: number }): Promise<void>;
	/** Deletes the chat's task; a task already gone is fine. */
	substrateDelete(args: { chatId: number }): Promise<void>;
	/** `ax get tasks`: how many tasks the substrate lists. */
	substrateProbe(): Promise<{ tasks: number }>;
	/**
	 * Follows the chat's request spool and answers what its agent asks (app
	 * operations, subagents) until cancelled. Runs beside the turns.
	 */
	substrateWatch(args: { chatId: number }): Promise<void>;
};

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
 * plugin to sync, the daily retention sweep (`retention.sweep`), or the agent
 * file whose `schedule` starts a sandbox chat (`agents.chats.create`, S75).
 */
export type ScheduledRunWorkflowArgs =
	| { kind: "filter"; filterId: number }
	| { kind: "feed"; plugin: string }
	| { kind: "sweep" }
	| { kind: "agent"; agent: string };

/** What the scheduled-run workflow returns: the API's answer, in short. */
export type ScheduledRunResult = {
	/** The HTTP status of the API's answer. */
	status: number;
	/** The runs it started, or empty when it was refused (and for a sweep). */
	runIds: number[];
	/** For a sweep: how many postings it expired. */
	expired?: number;
	/** For an agent: the chat it started. */
	chatId?: number;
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
