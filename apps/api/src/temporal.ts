import type { ClassifierSweep } from "@exporter/contract";
import {
	type AgentChatWorkflowArgs,
	type AgentRunWorkflowArgs,
	type ApplyRunWorkflowArgs,
	CHAT_SIGNALS,
	type ChatSignal,
	CLASSIFY_PROGRESS_QUERY,
	CLASSIFY_WORKFLOW_ID,
	type ClassifyWorkflowArgs,
	type ClassifyWorkflowResult,
	type FeedSyncWorkflowArgs,
	type PingWorkflowResult,
	type SearchRunWorkflowArgs,
	type SubstrateProbeResult,
	TASK_QUEUE,
	WORKFLOWS,
} from "@exporter/contract/workflows";
import {
	Client,
	Connection,
	WorkflowExecutionAlreadyStartedError,
	WorkflowFailedError,
	WorkflowNotFoundError,
} from "@temporalio/client";

/**
 * Runs the ping workflow and resolves with its result. The router takes this
 * as a function, so tests pass a fake and need no Temporal server.
 */
export type RunPing = () => Promise<PingWorkflowResult>;

/**
 * Starts the search-run workflow for an admitted run, with the run's ID as
 * the workflow ID, and resolves once Temporal has accepted it (it does not
 * wait for the run). Rejects with `StartFailed`.
 */
export type StartSearchRun = (args: SearchRunWorkflowArgs) => Promise<void>;

/**
 * Starts the feed-sync workflow for an admitted sync run, the same way:
 * the run's ID is the workflow ID; resolves once Temporal has accepted it.
 * Rejects with `StartFailed`.
 */
export type StartFeedSync = (args: FeedSyncWorkflowArgs) => Promise<void>;

/**
 * Starts the classifier sweep (D70, proposed) under its fixed workflow ID,
 * so only one runs at a time. Resolves with `alreadyRunning` true when one
 * was running, in which case nothing new started. Rejects with `StartFailed`.
 */
export type StartClassify = (
	args: ClassifyWorkflowArgs,
) => Promise<{ workflowId: string; alreadyRunning: boolean }>;

/**
 * The classifier sweep's state, from Temporal: its status, and its totals
 * (a query while it runs, the result once it completed). Never rejects:
 * Temporal being unreachable is the state `unavailable`.
 */
export type DescribeClassify = () => Promise<ClassifierSweep>;

/**
 * Starts the agent-run workflow for a recorded agent run, under the run's
 * workflow ID (`agent-run-<id>`); resolves once Temporal has accepted it.
 * Rejects with `StartFailed`.
 */
export type StartAgentRun = (
	args: AgentRunWorkflowArgs & { workflowId: string },
) => Promise<void>;

/**
 * Asks Temporal to cancel an agent run's workflow. Resolves when the request
 * was sent, or when the workflow is not there (it already ended); rejects
 * when Temporal does not answer.
 */
export type CancelAgentRun = (workflowId: string) => Promise<void>;

/**
 * Starts the apply-run workflow for a recorded attempt (SM4, the submitting
 * half), under the attempt's workflow ID (`apply-run-<id>`); resolves once
 * Temporal has accepted it. The workflow ends by itself within ten minutes.
 * Rejects with `StartFailed`.
 */
export type StartApplyRun = (
	args: ApplyRunWorkflowArgs & { workflowId: string },
) => Promise<void>;

/**
 * Signals a sandbox chat's workflow (`wake`, `stop`, `delete`), starting it
 * first when it is not running (`signalWithStart`), so a chat whose workflow
 * ended gets a new one. Resolves once Temporal has accepted the signal.
 * Rejects with `StartFailed`.
 */
export type SignalChat = (
	args: AgentChatWorkflowArgs & { workflowId: string; signal: ChatSignal },
) => Promise<void>;

/**
 * Runs the substrate probe workflow and resolves with what it says. Rejects
 * when Temporal or the worker does not answer within the deadline.
 */
export type ProbeSubstrate = () => Promise<SubstrateProbeResult>;

/** The longest an apply run may take, from start to end. */
export const APPLY_RUN_TIMEOUT = "10 minutes";

/**
 * The workflow did not start. `sent` is false when no request reached
 * Temporal (the connection failed), so the workflow certainly does not
 * exist; true when the start request may have been accepted.
 */
export class StartFailed extends Error {
	override name = "StartFailed";
	readonly sent: boolean;
	constructor(message: string, sent: boolean, cause: unknown) {
		super(message, { cause });
		this.sent = sent;
	}
}

export type Temporal = {
	runPing: RunPing;
	startSearchRun: StartSearchRun;
	startFeedSync: StartFeedSync;
	startClassify: StartClassify;
	describeClassify: DescribeClassify;
	startAgentRun: StartAgentRun;
	cancelAgentRun: CancelAgentRun;
	startApplyRun: StartApplyRun;
	signalChat: SignalChat;
	probeSubstrate: ProbeSubstrate;
	/**
	 * A client on the shared connection, connecting first if needed. Rejects
	 * when Temporal is unreachable. Used by schedules.ts.
	 */
	client: () => Promise<Client>;
	/** Closes the connection if one was opened. */
	close: () => Promise<void>;
};

/** The worker answered, but not with a ping result. */
export class BadWorkerAnswer extends Error {
	override name = "BadWorkerAnswer";
}

/** How long to wait for the Temporal server before giving up. */
const CONNECT_TIMEOUT = "5 seconds";
/** How long a ping may take, worker included, before Temporal ends it. */
const PING_TIMEOUT = "10 seconds";
/**
 * The whole ping call, connection included, fails after this long.
 * `connectTimeout` only bounds the first connection; once one exists, a call
 * to a Temporal server that went away is retried for about 20 seconds.
 */
export const PING_DEADLINE_MS = 10_000;

function isPingResult(value: unknown): value is PingWorkflowResult {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const { reply, worker } = value as Record<string, unknown>;
	return reply === "pong" && typeof worker === "string";
}

/** Resolves as `work` does, or rejects once `signal` aborts. */
function before<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const onAbort = () =>
			reject(
				new Error("Temporal did not answer in time", { cause: signal.reason }),
			);
		if (signal.aborted) {
			onAbort();
			return;
		}
		signal.addEventListener("abort", onAbort, { once: true });
		work.then(resolve, reject).finally(() => {
			signal.removeEventListener("abort", onAbort);
		});
	});
}

/**
 * The Temporal client. Nothing connects until the first call, so the server
 * starts without Temporal. A failed connection is not kept: the next call
 * tries again.
 */
export function createTemporal(
	address: string,
	deadlineMs = PING_DEADLINE_MS,
): Temporal {
	let connecting: Promise<Connection> | undefined;

	function connection(): Promise<Connection> {
		if (connecting === undefined) {
			const attempt = Connection.connect({
				address,
				connectTimeout: CONNECT_TIMEOUT,
			});
			connecting = attempt;
			attempt.catch(() => {
				if (connecting === attempt) {
					connecting = undefined;
				}
			});
		}
		return connecting;
	}

	/** Starts a run's workflow with the run's ID as its workflow ID. */
	async function startRun(
		workflowType: string,
		args: { runId: number },
	): Promise<void> {
		const signal = AbortSignal.timeout(deadlineMs);
		let sent = false;
		try {
			await before(
				signal,
				(async () => {
					const client = new Client({ connection: await connection() });
					sent = true;
					await client.withAbortSignal(signal, () =>
						client.workflow.start(workflowType, {
							taskQueue: TASK_QUEUE,
							workflowId: String(args.runId),
							args: [args],
						}),
					);
				})(),
			);
		} catch (error) {
			// Same ID, already started: the run's workflow exists.
			if (error instanceof WorkflowExecutionAlreadyStartedError) {
				return;
			}
			const cause = error instanceof Error ? error.message : String(error);
			throw new StartFailed(
				`${workflowType} for run ${args.runId} did not start: ${cause}`,
				sent,
				error,
			);
		}
	}

	return {
		async runPing() {
			const signal = AbortSignal.timeout(deadlineMs);
			const result: unknown = await before(
				signal,
				(async () => {
					const client = new Client({ connection: await connection() });
					// Also cancels the gRPC calls, so none outlives the deadline.
					return client.withAbortSignal(signal, () =>
						client.workflow.execute(WORKFLOWS.ping, {
							taskQueue: TASK_QUEUE,
							workflowId: `ping-${crypto.randomUUID()}`,
							workflowExecutionTimeout: PING_TIMEOUT,
							args: [],
						}),
					);
				})(),
			);
			if (!isPingResult(result)) {
				throw new BadWorkerAnswer(
					`${WORKFLOWS.ping} returned an unexpected result: ${JSON.stringify(result)}`,
				);
			}
			return result;
		},
		startSearchRun: (args) => startRun(WORKFLOWS.searchRun, args),
		startFeedSync: (args) => startRun(WORKFLOWS.feedSync, args),
		async startClassify(args) {
			const signal = AbortSignal.timeout(deadlineMs);
			let sent = false;
			try {
				await before(
					signal,
					(async () => {
						const client = new Client({ connection: await connection() });
						sent = true;
						await client.withAbortSignal(signal, () =>
							client.workflow.start(WORKFLOWS.classify, {
								taskQueue: TASK_QUEUE,
								workflowId: CLASSIFY_WORKFLOW_ID,
								args: [args],
							}),
						);
					})(),
				);
				return { workflowId: CLASSIFY_WORKFLOW_ID, alreadyRunning: false };
			} catch (error) {
				if (error instanceof WorkflowExecutionAlreadyStartedError) {
					return { workflowId: CLASSIFY_WORKFLOW_ID, alreadyRunning: true };
				}
				const cause = error instanceof Error ? error.message : String(error);
				throw new StartFailed(
					`${WORKFLOWS.classify} did not start: ${cause}`,
					sent,
					error,
				);
			}
		},
		async startAgentRun({ workflowId, ...args }) {
			const signal = AbortSignal.timeout(deadlineMs);
			let sent = false;
			try {
				await before(
					signal,
					(async () => {
						const client = new Client({ connection: await connection() });
						sent = true;
						await client.withAbortSignal(signal, () =>
							client.workflow.start(WORKFLOWS.agentRun, {
								taskQueue: TASK_QUEUE,
								workflowId,
								args: [args],
							}),
						);
					})(),
				);
			} catch (error) {
				// Same ID, already started: the run's workflow exists.
				if (error instanceof WorkflowExecutionAlreadyStartedError) return;
				const cause = error instanceof Error ? error.message : String(error);
				throw new StartFailed(
					`${WORKFLOWS.agentRun} for run ${args.runId} did not start: ${cause}`,
					sent,
					error,
				);
			}
		},
		async startApplyRun({ workflowId, ...args }) {
			const signal = AbortSignal.timeout(deadlineMs);
			let sent = false;
			try {
				await before(
					signal,
					(async () => {
						const client = new Client({ connection: await connection() });
						sent = true;
						await client.withAbortSignal(signal, () =>
							client.workflow.start(WORKFLOWS.applyRun, {
								taskQueue: TASK_QUEUE,
								workflowId,
								workflowExecutionTimeout: APPLY_RUN_TIMEOUT,
								args: [args],
							}),
						);
					})(),
				);
			} catch (error) {
				// Same ID, already started: the attempt's workflow exists.
				if (error instanceof WorkflowExecutionAlreadyStartedError) return;
				const cause = error instanceof Error ? error.message : String(error);
				throw new StartFailed(
					`${WORKFLOWS.applyRun} for attempt ${args.attemptId} did not start: ${cause}`,
					sent,
					error,
				);
			}
		},
		async signalChat({ workflowId, signal: name, ...args }) {
			const signal = AbortSignal.timeout(deadlineMs);
			let sent = false;
			try {
				await before(
					signal,
					(async () => {
						const client = new Client({ connection: await connection() });
						sent = true;
						await client.withAbortSignal(signal, () =>
							client.workflow.signalWithStart(WORKFLOWS.agentChat, {
								taskQueue: TASK_QUEUE,
								workflowId,
								args: [args],
								signal: CHAT_SIGNALS[name],
								signalArgs: [],
							}),
						);
					})(),
				);
			} catch (error) {
				const cause = error instanceof Error ? error.message : String(error);
				throw new StartFailed(
					`${WORKFLOWS.agentChat} for chat ${args.chatId} was not signalled (${name}): ${cause}`,
					sent,
					error,
				);
			}
		},
		async probeSubstrate() {
			const signal = AbortSignal.timeout(deadlineMs);
			const result: unknown = await before(
				signal,
				(async () => {
					const client = new Client({ connection: await connection() });
					return client.withAbortSignal(signal, () =>
						client.workflow.execute(WORKFLOWS.substrateProbe, {
							taskQueue: TASK_QUEUE,
							workflowId: `substrate-probe-${crypto.randomUUID()}`,
							workflowExecutionTimeout: PING_TIMEOUT,
							args: [],
						}),
					);
				})(),
			);
			return result as SubstrateProbeResult;
		},
		async cancelAgentRun(workflowId) {
			const signal = AbortSignal.timeout(deadlineMs);
			try {
				await before(
					signal,
					(async () => {
						const client = new Client({ connection: await connection() });
						await client.withAbortSignal(signal, () =>
							client.workflow.getHandle(workflowId).cancel(),
						);
					})(),
				);
			} catch (error) {
				// The workflow is not there, or already closed: nothing to cancel.
				if (error instanceof WorkflowNotFoundError) return;
				throw error;
			}
		},
		async describeClassify() {
			const signal = AbortSignal.timeout(deadlineMs);
			try {
				return await before(
					signal,
					(async () => {
						const client = new Client({ connection: await connection() });
						return client.withAbortSignal(signal, () =>
							readSweep(client.workflow.getHandle(CLASSIFY_WORKFLOW_ID)),
						);
					})(),
				);
			} catch (error) {
				return {
					...NO_SWEEP,
					state: "unavailable",
					error: error instanceof Error ? error.message : String(error),
				};
			}
		},
		async client() {
			return new Client({ connection: await connection() });
		},
		async close() {
			const open = connecting;
			connecting = undefined;
			if (open !== undefined) {
				await open.then(
					(c) => c.close(),
					() => undefined,
				);
			}
		},
	};
}

const NO_SWEEP: ClassifierSweep = {
	state: "none",
	startedAt: null,
	closedAt: null,
	totals: null,
	error: null,
};

type SweepHandle = ReturnType<Client["workflow"]["getHandle"]>;

/** The sweep's description and totals. Rejects only when Temporal does not answer. */
async function readSweep(handle: SweepHandle): Promise<ClassifierSweep> {
	let described: Awaited<ReturnType<SweepHandle["describe"]>>;
	try {
		described = await handle.describe();
	} catch (error) {
		if (error instanceof WorkflowNotFoundError) return NO_SWEEP;
		throw error;
	}
	const name = described.status.name.toLowerCase();
	const state = (
		[
			"running",
			"completed",
			"failed",
			"canceled",
			"terminated",
			"timed_out",
			"continued_as_new",
		] as const
	).find((s) => s === name);
	const sweep: ClassifierSweep = {
		state: state ?? "unknown",
		startedAt: described.startTime.toISOString(),
		closedAt: described.closeTime?.toISOString() ?? null,
		totals: null,
		error: null,
	};
	try {
		if (state === "running") {
			sweep.totals = toTotals(
				await handle.query<ClassifyWorkflowResult>(CLASSIFY_PROGRESS_QUERY),
			);
		} else if (state === "completed") {
			sweep.totals = toTotals(await handle.result());
		} else if (state === "failed") {
			await handle.result();
		}
	} catch (error) {
		const cause =
			error instanceof WorkflowFailedError && error.cause
				? error.cause.message
				: error instanceof Error
					? error.message
					: String(error);
		sweep.error = cause;
	}
	return sweep;
}

/** The workflow's totals as the contract shapes them; older runs lack the newer fields. */
function toTotals(value: unknown): ClassifierSweep["totals"] {
	const t = (value ?? {}) as Partial<ClassifyWorkflowResult>;
	return {
		all: t.all ?? false,
		classified: t.classified ?? 0,
		jevEnabled: t.jevEnabled ?? false,
		jevAsked: t.jevAsked ?? 0,
		jevAnswered: t.jevAnswered ?? 0,
		jevFailed: t.jevFailed ?? 0,
		inputTokens: t.inputTokens ?? 0,
		jevError: t.jevError ?? null,
		lastId: t.lastId ?? 0,
	};
}
