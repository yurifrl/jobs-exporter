// The substrate host's activities, on the task queue `exporter-substrate`.
// Every one that touches a sandbox reads the chat's row itself (its task, its
// harness, its session). See "Activities and their settings" in
// docs/designs/substrate-agents.md.

import { getChat, nameTask } from "@exporter/agents";
import type { SubstrateActivities } from "@exporter/contract/workflows";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { Ax } from "./ax.ts";
import { harnessOf } from "./harnesses/index.ts";
import type { OperationCaller } from "./operations.ts";
import { type AgentToolHandler, watchRequests } from "./requests.ts";
import { agentCommand, setupScript } from "./sandbox/setup.ts";
import {
	bringUpTask,
	checkGateway,
	deleteTask,
	GatewayRefusedError,
	NoRoomError,
	suspendTask,
	type TaskSettings,
	taskState,
} from "./task.ts";
import { chatMcpTools, runTurn } from "./turn.ts";

export type SubstrateDeps = {
	db: PostgresJsDatabase;
	ax: Ax;
	task: TaskSettings;
	/** `SUBSTRATE_TASK_PREFIX`: a chat's task is `<prefix><chat id>`. */
	taskPrefix: string;
	chatModel: string | null;
	/** `AGENT_MAX_TOKENS`: the most tokens one turn may use. */
	maxTokens: number;
	/** How often turn parts are written; tests shorten it. */
	flushMs?: number;
	/** How long one minute of `maxTurnMinutes` lasts; tests shorten it. */
	minuteMs?: number;
	now?: () => number;
	/** The app's operations, as the caller `agent` (operations.ts). */
	callOperation: OperationCaller;
	/** The subagent tools (`agents_*`); without it they are refused. */
	agentTool?: AgentToolHandler;
	/** The pause before a dropped request watcher is started again. */
	watchRetryMs?: number;
	log?: (line: string) => void;
};

/** The Gateway is read again after this long (S77: at start and every hour). */
const GATEWAY_CHECK_MS = 60 * 60_000;

export function createSubstrateActivities(deps: SubstrateDeps) {
	const { db, ax } = deps;
	const now = deps.now ?? Date.now;
	let gatewayCheckedAt = Number.NEGATIVE_INFINITY;
	/** Requests being handled in this process: one listed again waits for it. */
	const inFlight = new Set<string>();

	/** The chat's task name, or null when it never had a sandbox. */
	async function taskOf(chatId: number): Promise<string | null> {
		return (await getChat(db, chatId))?.taskName ?? null;
	}

	const activities = {
		async substrateBringUp({ chatId }: { chatId: number }) {
			const chat = await getChat(db, chatId);
			if (chat === null) {
				throw ApplicationFailure.nonRetryable(
					`there is no chat ${chatId}`,
					"TaskGone",
				);
			}
			const harness = harnessOf(chat.harness);
			if (harness === null) {
				throw ApplicationFailure.nonRetryable(
					`the ${chat.harness} harness is not built yet`,
					"HarnessMissing",
				);
			}
			// `ax` calls retry transport errors for up to a minute: the beat
			// goes on beside them, not only between them.
			const context = Context.current();
			const beat = () => context.heartbeat();
			const beating = setInterval(beat, 5000);
			try {
				if (now() - gatewayCheckedAt > GATEWAY_CHECK_MS) {
					await checkGateway(ax, deps.task.gateway);
					gatewayCheckedAt = now();
				}
				const taskName = await nameTask(
					db,
					chatId,
					`${deps.taskPrefix}${chatId}`,
				);
				const before = await taskState(ax, taskName);
				if (before === null && chat.sessionId !== null) {
					// The sandbox held the agent's memory and files: making a new
					// one would pretend to continue a conversation it cannot.
					throw ApplicationFailure.nonRetryable(
						`the sandbox ${taskName} is gone (deleted outside the app), and the agent's memory and files with it; delete this chat and start a new one`,
						"TaskGone",
					);
				}
				try {
					await bringUpTask(ax, taskName, deps.task, beat);
				} catch (error) {
					// A new chat's task that found no room holds nothing: it goes,
					// so no task is left behind. A paused chat's task keeps its
					// files for a later Continue.
					if (error instanceof NoRoomError && chat.sessionId === null) {
						await deleteTask(ax, taskName).catch(() => undefined);
					}
					throw error;
				}
				beat();
				await ax.run([
					"ssh",
					taskName,
					"--",
					"sh",
					"-ec",
					setupScript({
						harnessSetup: harness.setup,
						tools: chatMcpTools(chat),
					}),
				]);
				return { taskName };
			} catch (error) {
				if (error instanceof NoRoomError) {
					throw ApplicationFailure.nonRetryable(error.message, "NoRoom");
				}
				if (error instanceof GatewayRefusedError) {
					throw ApplicationFailure.nonRetryable(
						error.message,
						"GatewayRefused",
					);
				}
				throw error;
			} finally {
				clearInterval(beating);
			}
		},

		async substrateTurn(
			args: Parameters<SubstrateActivities["substrateTurn"]>[0],
		) {
			const context = Context.current();
			return runTurn(
				{
					db,
					ax,
					chatModel: deps.chatModel,
					maxTokens: deps.maxTokens,
					flushMs: deps.flushMs,
					minuteMs: deps.minuteMs,
				},
				args,
				{
					attempt: context.info.attempt,
					heartbeat: (details) => context.heartbeat(details),
					signal: context.cancellationSignal,
				},
			);
		},

		async substrateStopTurn({ chatId }: { chatId: number }) {
			const task = await taskOf(chatId);
			if (task === null) return;
			// Straight to the sandbox (Stop is timed); the task's state is read
			// only when that fails: a task that is not running has no turn.
			try {
				await ax.run(agentCommand(task, ["turn", "stop"]));
			} catch (error) {
				const state = await taskState(ax, task);
				if (state !== "RUNNING" && state !== "WORKING") return;
				throw error;
			}
		},

		async substrateSuspend({ chatId }: { chatId: number }) {
			const task = await taskOf(chatId);
			if (task !== null) await suspendTask(ax, task);
		},

		async substrateDelete({ chatId }: { chatId: number }) {
			const task = await taskOf(chatId);
			if (task !== null) await deleteTask(ax, task);
		},

		async substrateWatch({ chatId }: { chatId: number }) {
			const context = Context.current();
			await watchRequests(
				{
					db,
					ax,
					callOperation: deps.callOperation,
					agentTool: deps.agentTool,
					inFlight,
					log: deps.log,
					retryMs: deps.watchRetryMs,
				},
				chatId,
				{
					heartbeat: () => context.heartbeat(),
					signal: context.cancellationSignal,
				},
			);
		},

		async substrateProbe() {
			const listed = await ax.run(["get", "tasks"]);
			const rows = listed.split("\n").filter((line) => line.trim() !== "");
			return { tasks: Math.max(0, rows.length - 1) };
		},
	} satisfies SubstrateActivities;
	return activities;
}
