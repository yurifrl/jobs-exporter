// One sandbox chat. See "Temporal (the chat workflow)" in
// docs/designs/substrate-agents.md.
//
// Postgres holds what is true and what the user asked for; this workflow keeps
// nothing of its own. Each loop reads the next step from the rows
// (`chatNextStep`, decided by `nextStep` in @exporter/agents/chat-rules) and
// runs it. Signals only wake it, so a lost signal is repaired by the next one
// and continue-as-new carries only `{ chatId }`.
//
// Everything that touches `ax` runs on the substrate host, on its own task
// queue: if nothing polls it, the activity fails before it starts and the
// chat says the host is down.
//
// Sandbox: imports only `@temporalio/workflow`, `@exporter/contract/workflows`,
// `@exporter/agents/chat-rules` (no imports of its own) and types.

import {
	IDLE_MINUTES,
	MAX_AUTOMATIC_RETRIES,
	PAUSED_DURING_TURN_TEXT,
	substrateSentence,
} from "@exporter/agents/chat-rules";
import {
	type AgentChatWorkflowArgs,
	CHAT_SIGNALS,
	SUBSTRATE_TASK_QUEUE,
	type SubstrateActivities,
} from "@exporter/contract/workflows";
import {
	ActivityFailure,
	ApplicationFailure,
	CancellationScope,
	condition,
	continueAsNew,
	defineSignal,
	isCancellation,
	proxyActivities,
	setHandler,
	TimeoutFailure,
	workflowInfo,
} from "@temporalio/workflow";
import type { AgentChatActivities } from "../activities/agentChat.ts";

export const wakeSignal = defineSignal(CHAT_SIGNALS.wake);
export const stopSignal = defineSignal(CHAT_SIGNALS.stop);
export const pauseSignal = defineSignal(CHAT_SIGNALS.pause);
export const deleteSignal = defineSignal(CHAT_SIGNALS.delete);

/** Reads and writes in Postgres, on the main worker. */
const db = proxyActivities<AgentChatActivities>({
	startToCloseTimeout: "1 minute",
	retry: { initialInterval: "1 second", maximumAttempts: 5 },
});

/** If nothing polls the host's queue for this long, the host is down. */
const HOST_SCHEDULE_TO_START = "60 seconds";

/** Stop, suspend, delete: short `ax` calls. */
const host = proxyActivities<SubstrateActivities>({
	taskQueue: SUBSTRATE_TASK_QUEUE,
	scheduleToStartTimeout: HOST_SCHEDULE_TO_START,
	startToCloseTimeout: "2 minutes",
	retry: { maximumAttempts: 5 },
});

/** Creates or resumes the task and sets it up. */
const bringUp = proxyActivities<SubstrateActivities>({
	taskQueue: SUBSTRATE_TASK_QUEUE,
	scheduleToStartTimeout: HOST_SCHEDULE_TO_START,
	startToCloseTimeout: "10 minutes",
	heartbeatTimeout: "30 seconds",
	retry: {
		initialInterval: "5 seconds",
		backoffCoefficient: 1,
		maximumAttempts: 3,
		nonRetryableErrorTypes: ["NoRoom", "TaskGone", "GatewayRefused"],
	},
});

/**
 * The request watcher (app operations and subagents), beside a turn.
 * Retried without end while its scope lives.
 */
const watchHost = proxyActivities<SubstrateActivities>({
	taskQueue: SUBSTRATE_TASK_QUEUE,
	scheduleToStartTimeout: HOST_SCHEDULE_TO_START,
	startToCloseTimeout: "6 hours",
	heartbeatTimeout: "60 seconds",
	retry: {
		initialInterval: "1 second",
		backoffCoefficient: 2,
		maximumInterval: "30 seconds",
	},
});

/** One turn: `maxTurnMinutes` plus 5 minutes, re-attached on a retry. */
function turnHost(maxTurnMinutes: number) {
	return proxyActivities<SubstrateActivities>({
		taskQueue: SUBSTRATE_TASK_QUEUE,
		scheduleToStartTimeout: HOST_SCHEDULE_TO_START,
		startToCloseTimeout: `${maxTurnMinutes + 5} minutes`,
		heartbeatTimeout: "60 seconds",
		retry: {
			initialInterval: "2 seconds",
			backoffCoefficient: 1,
			maximumAttempts: 5,
			nonRetryableErrorTypes: ["TurnFailed"],
		},
	});
}

/** Why a host activity failed, in the words the page shows. */
function hostError(error: unknown): string {
	if (error instanceof ActivityFailure) {
		const cause = error.cause;
		if (
			cause instanceof TimeoutFailure &&
			cause.timeoutType === "SCHEDULE_TO_START"
		) {
			return substrateSentence("host_down");
		}
		if (cause instanceof Error) return hostError(cause);
	}
	if (error instanceof ApplicationFailure) return error.message;
	return error instanceof Error ? error.message : String(error);
}

/**
 * Registered under `WORKFLOWS.agentChat` (@exporter/contract/workflows); the
 * function name is the workflow type.
 */
export async function agentChatWorkflow(
	args: AgentChatWorkflowArgs,
): Promise<void> {
	const { chatId } = args;
	let woken = false;
	let deleteAsked = false;
	// A stop is not stored: it ends the turn running now. One that comes
	// while the turn is being set up ends it as soon as it starts; one that
	// comes while nothing runs is forgotten when the chat goes idle.
	let stopAsked = false;
	// Pause is stored (`desired = paused`); the signal only cuts a turn short.
	let pauseAsked = false;
	let turnScope: CancellationScope | undefined;
	// The request watcher's scope while it runs. Requests come only from a
	// running turn, so it runs beside each turn: started with the turn and
	// cancelled when it ends (and before a pause, a deletion, an end, a wait
	// and a continue-as-new). An idle chat holds no `ax ssh` open.
	let watcher: CancellationScope | undefined;
	const startWatcher = () => {
		if (watcher !== undefined) return;
		const scope = new CancellationScope();
		watcher = scope;
		scope
			.run(() => watchHost.substrateWatch({ chatId }))
			.catch(() => undefined)
			.finally(() => {
				if (watcher === scope) watcher = undefined;
			});
	};
	const stopWatcher = () => {
		watcher?.cancel();
		watcher = undefined;
	};
	setHandler(wakeSignal, () => {
		woken = true;
	});
	setHandler(stopSignal, () => {
		woken = true;
		stopAsked = true;
		turnScope?.cancel();
	});
	setHandler(pauseSignal, () => {
		woken = true;
		pauseAsked = true;
		turnScope?.cancel();
	});
	setHandler(deleteSignal, () => {
		woken = true;
		deleteAsked = true;
		turnScope?.cancel();
	});

	for (;;) {
		// A signal that arrives while the rows are read sets this again, so
		// the wait below returns at once and the rows are read again.
		woken = false;
		const { step, maxTurnMinutes, historyLimit } = await db.chatNextStep({
			chatId,
		});
		switch (step.kind) {
			case "done":
				return;

			case "delete": {
				stopWatcher();
				await db.chatSetState({ chatId, state: "deleting" });
				try {
					await host.substrateStopTurn({ chatId });
					await host.substrateDelete({ chatId });
				} catch (error) {
					// The task may still exist: the chat says why, and a later
					// Delete tries again.
					await db.chatFailed({
						chatId,
						error: `could not delete the sandbox: ${hostError(error)}`,
					});
					await condition(() => woken);
					continue;
				}
				await db.chatDeleted({ chatId });
				return;
			}

			case "bringUp": {
				try {
					await bringUp.substrateBringUp({ chatId });
				} catch (error) {
					if (!deleteAsked) {
						await db.chatFailed({ chatId, error: hostError(error) });
					}
					continue;
				}
				await db.chatSetState({ chatId, state: "ready" });
				continue;
			}

			case "turn": {
				startWatcher();
				const { messageId } = step;
				let { attempt } = step;
				// Null when the turn was stopped: its message is already finished.
				let outcome:
					| Parameters<AgentChatActivities["finishMessage"]>[0]["outcome"]
					| null;
				// A turn that left no output is started again as a new attempt,
				// at most MAX_AUTOMATIC_RETRIES times (S74).
				for (let automatic = 0; ; automatic++) {
					await db.chatStartTurn({ messageId, attempt });
					const scope = new CancellationScope();
					turnScope = scope;
					if (stopAsked || deleteAsked || pauseAsked) scope.cancel();
					try {
						const result = await scope.run(() =>
							turnHost(maxTurnMinutes).substrateTurn({
								chatId,
								messageId,
								attempt,
							}),
						);
						if (
							!result.ok &&
							result.noOutput === true &&
							automatic < MAX_AUTOMATIC_RETRIES
						) {
							attempt++;
							continue;
						}
						outcome = result.ok
							? {
									state: "done",
									session: result.session,
									inputTokens: result.inputTokens,
									outputTokens: result.outputTokens,
								}
							: {
									state: "failed",
									error: result.error,
									inputTokens: result.inputTokens,
									outputTokens: result.outputTokens,
								};
					} catch (error) {
						if (isCancellation(error)) {
							// Stop or Delete: the message shows stopped at once, then the
							// turn is ended in the sandbox before anything else runs.
							await CancellationScope.nonCancellable(async () => {
								await db.finishMessage({
									messageId,
									outcome: {
										state: "stopped",
										error: deleteAsked
											? "the chat is being deleted"
											: pauseAsked
												? PAUSED_DURING_TURN_TEXT
												: null,
									},
								});
								await host.substrateStopTurn({ chatId }).catch(() => undefined);
							});
							outcome = null;
						} else {
							outcome = { state: "failed", error: hostError(error) };
						}
					} finally {
						turnScope = undefined;
					}
					break;
				}
				stopWatcher();
				stopAsked = false;
				pauseAsked = false;
				if (outcome !== null) await db.finishMessage({ messageId, outcome });
				continue;
			}

			case "pause": {
				stopWatcher();
				await db.chatSetState({ chatId, state: "pausing" });
				try {
					await host.substrateStopTurn({ chatId });
					await host.substrateSuspend({ chatId });
				} catch (error) {
					// The sandbox may still run: the chat says why; Continue or
					// Delete acts on it.
					await db.chatFailed({
						chatId,
						error: `could not pause the sandbox: ${hostError(error)}`,
					});
					pauseAsked = false;
					continue;
				}
				await db.chatPaused({ chatId });
				pauseAsked = false;
				continue;
			}

			case "end": {
				// An idle unattended chat: the task goes, the transcript stays.
				stopWatcher();
				try {
					await host.substrateStopTurn({ chatId });
					await host.substrateDelete({ chatId });
				} catch (error) {
					await db.chatFailed({
						chatId,
						error: `could not end the sandbox: ${hostError(error)}`,
					});
					continue;
				}
				await db.chatEnded({ chatId });
				return;
			}

			case "idle": {
				stopAsked = false;
				pauseAsked = false;
				const info = workflowInfo();
				if (info.continueAsNewSuggested || info.historyLength > historyLimit) {
					stopWatcher();
					await continueAsNew<typeof agentChatWorkflow>({ chatId });
				}
				const woke = await condition(() => woken, `${IDLE_MINUTES} minutes`);
				// Nothing for IDLE_MINUTES: pause it (or end it), unless
				// something arrived meanwhile.
				if (!woke) await db.chatIdle({ chatId });
				continue;
			}

			case "wait":
				stopWatcher();
				stopAsked = false;
				await condition(() => woken);
				continue;
		}
	}
}
