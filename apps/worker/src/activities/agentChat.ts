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
	nextStep,
	setChatState,
	startTurn,
	type TurnOutcome,
} from "@exporter/agents";
import { DEFAULT_MAX_TURN_MINUTES } from "@exporter/agents/chat-rules";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

export type AgentChatDeps = {
	db: PostgresJsDatabase;
	now?: () => Date;
};

/** What the workflow does next, and how long a turn may take. */
export type ChatPlan = { step: ChatStep; maxTurnMinutes: number };

export function createAgentChatActivities(deps: AgentChatDeps) {
	const { db } = deps;
	const now = deps.now ?? (() => new Date());

	return {
		/** Decides the next step from the chat's rows (`nextStep`). */
		async chatNextStep(args: { chatId: number }): Promise<ChatPlan> {
			const facts = await chatFacts(db, args.chatId);
			if (facts === null) {
				// The row is gone: nothing more to do for this chat.
				return {
					step: { kind: "done" },
					maxTurnMinutes: DEFAULT_MAX_TURN_MINUTES,
				};
			}
			return {
				step: nextStep(facts.chat, facts.messages),
				maxTurnMinutes: facts.maxTurnMinutes,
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
