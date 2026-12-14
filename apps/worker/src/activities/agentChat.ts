// The database steps of a sandbox chat's workflow (workflows/agentChat.ts):
// read what to do next, and record what happened. Everything that touches
// `ax` runs on the substrate host (apps/substrate), on its own task queue.
// See "Temporal (the chat workflow)" in docs/designs/substrate-agents.md.

import {
	type ChatState,
	type ChatStep,
	chatFacts,
	finishMessage,
	markDeleted,
	markIdle,
	markPaused,
	nextStep,
	setChatState,
	startTurn,
	type TurnOutcome,
} from "@exporter/agents";
import {
	DEFAULT_MAX_TURN_MINUTES,
	MAX_HISTORY_EVENTS,
} from "@exporter/agents/chat-rules";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

export type AgentChatDeps = {
	db: PostgresJsDatabase;
	now?: () => Date;
	/** Past this many history events the workflow continues as new; tests lower it. */
	maxHistoryEvents?: number;
};

/**
 * What the workflow does next, how long a turn may take, and past how many
 * history events it continues as new at an idle point.
 */
export type ChatPlan = {
	step: ChatStep;
	maxTurnMinutes: number;
	historyLimit: number;
};

export function createAgentChatActivities(deps: AgentChatDeps) {
	const { db } = deps;
	const now = deps.now ?? (() => new Date());
	const historyLimit = deps.maxHistoryEvents ?? MAX_HISTORY_EVENTS;

	return {
		/** Decides the next step from the chat's rows (`nextStep`). */
		async chatNextStep(args: { chatId: number }): Promise<ChatPlan> {
			const facts = await chatFacts(db, args.chatId);
			if (facts === null) {
				// The row is gone: nothing more to do for this chat.
				return {
					step: { kind: "done" },
					maxTurnMinutes: DEFAULT_MAX_TURN_MINUTES,
					historyLimit,
				};
			}
			return {
				step: nextStep(facts.chat, facts.messages),
				maxTurnMinutes: facts.maxTurnMinutes,
				historyLimit,
			};
		},

		async chatSetState(args: {
			chatId: number;
			state: ChatState;
		}): Promise<void> {
			await setChatState(db, args.chatId, args.state, now());
		},

		/** The chat cannot go on (bring-up failed): `failed`, with why. */
		async chatFailed(args: { chatId: number; error: string }): Promise<void> {
			await setChatState(db, args.chatId, "failed", now(), {
				error: args.error,
			});
		},

		/** The sandbox is suspended: `paused`; a turn it cut is stopped. */
		async chatPaused(args: { chatId: number }): Promise<void> {
			await markPaused(db, args.chatId, now());
		},

		/**
		 * Idle for `IDLE_MINUTES`: asks to pause it (or, for an unattended
		 * chat, to end it), unless something arrived meanwhile.
		 */
		async chatIdle(args: { chatId: number }): Promise<boolean> {
			return markIdle(db, args.chatId, now());
		},

		/** An idle unattended chat's task is gone; its transcript stays. */
		async chatEnded(args: { chatId: number }): Promise<void> {
			await setChatState(db, args.chatId, "ended", now());
		},

		/** The task is gone: the transcript goes and a tombstone stays. */
		async chatDeleted(args: { chatId: number }): Promise<void> {
			await markDeleted(db, args.chatId, now());
		},

		async chatStartTurn(args: {
			messageId: number;
			attempt: number;
		}): Promise<void> {
			await startTurn(db, args.messageId, args.attempt, now());
		},

		async finishMessage(args: {
			messageId: number;
			outcome: TurnOutcome;
		}): Promise<void> {
			await finishMessage(db, args.messageId, args.outcome, now());
		},
	};
}

export type AgentChatActivities = ReturnType<typeof createAgentChatActivities>;
