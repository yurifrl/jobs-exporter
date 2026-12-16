// Database functions for sandbox chats. See "Storage" in
// docs/designs/substrate-agents.md.
//
// Postgres holds what is true and what the user asked for: the chat's state,
// `desired`, the queue and each message's state. The chat's workflow reads
// them (`chatFacts` and `nextStep` in chat-rules.ts) and keeps nothing of its
// own. Every write sets `seq` from `agent_chat_seq`, the change feed.
//
// A missing chat gives `null`, never an error the router must translate.
// Functions that write take the clock; none reads it. Nothing here reads
// another package's tables: the router checks that a submission exists.

import { and, asc, desc, eq, inArray, max, sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import {
	type ChatDesired,
	type ChatFacts,
	type ChatStarter,
	type ChatState,
	CLOSED_STATES,
	cutPart,
	type Harness,
	LIVE_STATES,
	MAX_DESCENDANTS,
	MAX_LEVELS,
	type MessageFacts,
	type MessageState,
	PAUSED_DURING_TURN_TEXT,
	type PartKind,
	RETRYABLE_STATES,
	type RequestKind,
	UNATTENDED_STARTERS,
} from "./chat-rules.ts";
import {
	agentChatMessages,
	agentChatParts,
	agentChatRequests,
	agentChats,
} from "./chat-tables.ts";

/** A connection or a transaction handle. */
type Db = PgDatabase<PostgresJsQueryResultHKT>;

/** The advisory lock `createChatIfRoom` takes; any number no other code uses. */
const CHAT_LIMIT_LOCK = 7_311_002;

/** The next value of the change feed, for a `set`. */
const nextSeq = sql`nextval('agent_chat_seq')`;

/** The Temporal workflow ID of a chat. */
export function chatWorkflowIdOf(chatId: number): string {
	return `agent-chat-${chatId}`;
}

export type StoredChat = typeof agentChats.$inferSelect;
export type StoredMessage = typeof agentChatMessages.$inferSelect;
export type StoredPart = typeof agentChatParts.$inferSelect;
export type StoredRequest = typeof agentChatRequests.$inferSelect;

export type NewChat = {
	title: string;
	agent: string | null;
	harness: Harness;
	model: string;
	shell: boolean;
	maxTurnMinutes: number;
	tools?: readonly string[];
	agents?: readonly string[];
	instructions?: string;
	submissionId?: number | null;
	startedBy: ChatStarter;
	/** The first message, if any. */
	text?: string;
};

/** How many chats hold a sandbox (starting, ready, working or pausing). */
export async function countLive(db: Db): Promise<number> {
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(agentChats)
		.where(inArray(agentChats.state, [...LIVE_STATES]));
	return row?.count ?? 0;
}

/**
 * Records a top-level chat, and its first message when there is text, only
 * when fewer than `limit` chats hold a sandbox; else says how many do.
 * Counting and inserting happen under one lock, so a burst of calls cannot
 * start more than the limit.
 */
export async function createChatIfRoom(
	db: Db,
	input: NewChat,
	now: Date,
	limit: number,
): Promise<{ ok: true; chat: StoredChat } | { ok: false; live: number }> {
	return db.transaction(async (tx) => {
		await tx.execute(sql`select pg_advisory_xact_lock(${CHAT_LIMIT_LOCK})`);
		const live = await countLive(tx);
		if (live >= limit) return { ok: false as const, live };
		const [row] = await tx
			.insert(agentChats)
			.values({
				title: input.title,
				agent: input.agent,
				harness: input.harness,
				model: input.model,
				shell: input.shell,
				maxTurnMinutes: input.maxTurnMinutes,
				tools: [...(input.tools ?? [])],
				agents: [...(input.agents ?? [])],
				instructions: input.instructions ?? "",
				submissionId: input.submissionId ?? null,
				startedBy: input.startedBy,
				workflowId: "",
				createdAt: now,
				lastActivityAt: now,
			})
			.returning({ id: agentChats.id });
		if (row === undefined) throw new Error("the chat was not recorded");
		const [chat] = await tx
			.update(agentChats)
			.set({ workflowId: chatWorkflowIdOf(row.id), rootChatId: row.id })
			.where(eq(agentChats.id, row.id))
			.returning();
		if (chat === undefined) throw new Error("the chat was not recorded");
		if (input.text !== undefined && input.text.trim() !== "") {
			await tx.insert(agentChatMessages).values({
				chatId: row.id,
				position: 1,
				text: input.text,
				sentBy: input.startedBy,
				queuedAt: now,
			});
		}
		return { ok: true as const, chat };
	});
}

export type QueueOutcome =
	| { ok: true; message: StoredMessage }
	| { ok: false; reason: "no_chat" | "closed"; state?: ChatState };

/**
 * Adds a message at the end of a chat's queue. The position is given under a
 * lock on the chat row, so messages from the user and from a parent agent share
 * one queue in the order they arrived. Refused for a chat that is deleted,
 * being deleted or ended.
 */
export async function queueMessage(
	db: Db,
	chatId: number,
	input: {
		text: string;
		sentBy: ChatStarter;
		fromChatId?: number | null;
		requestId?: string | null;
	},
	now: Date,
): Promise<QueueOutcome> {
	return db.transaction(async (tx) => {
		const [chat] = await tx
			.select({ state: agentChats.state, desired: agentChats.desired })
			.from(agentChats)
			.where(eq(agentChats.id, chatId))
			.for("update");
		if (chat === undefined) return { ok: false as const, reason: "no_chat" };
		if (CLOSED_STATES.includes(chat.state) || chat.desired === "deleted") {
			return { ok: false as const, reason: "closed", state: chat.state };
		}
		const [last] = await tx
			.select({ position: max(agentChatMessages.position) })
			.from(agentChatMessages)
			.where(eq(agentChatMessages.chatId, chatId));
		const [message] = await tx
			.insert(agentChatMessages)
			.values({
				chatId,
				position: (last?.position ?? 0) + 1,
				text: input.text,
				sentBy: input.sentBy,
				fromChatId: input.fromChatId ?? null,
				requestId: input.requestId ?? null,
				queuedAt: now,
			})
			.returning();
		if (message === undefined) throw new Error("the message was not recorded");
		await tx
			.update(agentChats)
			.set({ lastActivityAt: now, seq: nextSeq })
			.where(eq(agentChats.id, chatId));
		return { ok: true as const, message };
	});
}

export type RetryOutcome =
	| { ok: true; message: StoredMessage }
	| {
			ok: false;
			reason: "no_chat" | "no_message" | "closed" | "not_retryable";
			state?: string;
	  };

/**
 * Queues a failed or stopped message again, at the end of the queue (so the
 * transcript shows the order the agent saw), keeping its attempts: the next
 * turn is a new attempt, and the earlier attempts' parts stay.
 */
export async function retryMessage(
	db: Db,
	chatId: number,
	messageId: number,
	now: Date,
): Promise<RetryOutcome> {
	return db.transaction(async (tx) => {
		const [chat] = await tx
			.select({ state: agentChats.state, desired: agentChats.desired })
			.from(agentChats)
			.where(eq(agentChats.id, chatId))
			.for("update");
		if (chat === undefined) return { ok: false as const, reason: "no_chat" };
		if (CLOSED_STATES.includes(chat.state) || chat.desired === "deleted") {
			return { ok: false as const, reason: "closed", state: chat.state };
		}
		const [message] = await tx
			.select({ state: agentChatMessages.state })
			.from(agentChatMessages)
			.where(
				and(
					eq(agentChatMessages.id, messageId),
					eq(agentChatMessages.chatId, chatId),
				),
			);
		if (message === undefined) {
			return { ok: false as const, reason: "no_message" };
		}
		if (!RETRYABLE_STATES.includes(message.state)) {
			return {
				ok: false as const,
				reason: "not_retryable",
				state: message.state,
			};
		}
		const [last] = await tx
			.select({ position: max(agentChatMessages.position) })
			.from(agentChatMessages)
			.where(eq(agentChatMessages.chatId, chatId));
		const [queued] = await tx
			.update(agentChatMessages)
			.set({
				position: (last?.position ?? 0) + 1,
				state: "queued",
				error: null,
				activity: null,
				queuedAt: now,
				startedAt: null,
				finishedAt: null,
				seq: nextSeq,
			})
			.where(eq(agentChatMessages.id, messageId))
			.returning();
		if (queued === undefined) throw new Error("the message was not queued");
		await tx
			.update(agentChats)
			.set({ lastActivityAt: now, seq: nextSeq })
			.where(eq(agentChats.id, chatId));
		return { ok: true as const, message: queued };
	});
}

export async function getChat(db: Db, id: number): Promise<StoredChat | null> {
	const [row] = await db.select().from(agentChats).where(eq(agentChats.id, id));
	return row ?? null;
}

/** Newest first; deleted chats are left out unless asked for by state. */
export async function listChats(
	db: Db,
	filter: {
		agent?: string;
		submissionId?: number;
		state?: ChatState;
		startedBy?: ChatStarter;
		limit?: number;
	} = {},
): Promise<StoredChat[]> {
	const where = and(
		filter.agent === undefined ? undefined : eq(agentChats.agent, filter.agent),
		filter.startedBy === undefined
			? undefined
			: eq(agentChats.startedBy, filter.startedBy),
		filter.submissionId === undefined
			? undefined
			: eq(agentChats.submissionId, filter.submissionId),
		filter.state === undefined
			? sql`${agentChats.state} <> 'deleted'`
			: eq(agentChats.state, filter.state),
	);
	return db
		.select()
		.from(agentChats)
		.where(where)
		.orderBy(desc(agentChats.id))
		.limit(filter.limit ?? 100);
}

/** A chat's messages in position order, each with its parts in order. */
export async function listMessages(
	db: Db,
	chatId: number,
): Promise<(StoredMessage & { parts: StoredPart[] })[]> {
	const messages = await db
		.select()
		.from(agentChatMessages)
		.where(eq(agentChatMessages.chatId, chatId))
		.orderBy(asc(agentChatMessages.position));
	if (messages.length === 0) return [];
	const parts = await db
		.select()
		.from(agentChatParts)
		.where(
			inArray(
				agentChatParts.messageId,
				messages.map((message) => message.id),
			),
		)
		.orderBy(asc(agentChatParts.attempt), asc(agentChatParts.position));
	return messages.map((message) => ({
		...message,
		parts: parts.filter((part) => part.messageId === message.id),
	}));
}

export async function getMessage(
	db: Db,
	id: number,
): Promise<StoredMessage | null> {
	const [row] = await db
		.select()
		.from(agentChatMessages)
		.where(eq(agentChatMessages.id, id));
	return row ?? null;
}

/** How many messages wait in each chat's queue, by chat ID. */
export async function queuedCounts(
	db: Db,
	chatIds: readonly number[],
): Promise<Map<number, number>> {
	if (chatIds.length === 0) return new Map();
	const rows = await db
		.select({
			chatId: agentChatMessages.chatId,
			count: sql<number>`count(*)::int`,
		})
		.from(agentChatMessages)
		.where(
			and(
				inArray(agentChatMessages.chatId, [...chatIds]),
				eq(agentChatMessages.state, "queued"),
			),
		)
		.groupBy(agentChatMessages.chatId);
	return new Map(rows.map((row) => [row.chatId, row.count]));
}

/** The chats a chat started, and theirs, in ID order. */
export async function listDescendants(
	db: Db,
	chatId: number,
): Promise<StoredChat[]> {
	const rows = await db.execute<{ id: number }>(sql`
		with recursive tree as (
			select id from agent_chats where parent_chat_id = ${chatId}
			union all
			select c.id from agent_chats c join tree on c.parent_chat_id = tree.id
		)
		select id from tree`);
	const ids = rows.map((row) => Number(row.id));
	if (ids.length === 0) return [];
	return db
		.select()
		.from(agentChats)
		.where(inArray(agentChats.id, ids))
		.orderBy(asc(agentChats.id));
}

/** The current end of the change feed: what `list` and `get` return as `cursor`. */
export async function currentSeq(db: Db): Promise<number> {
	const rows = await db.execute<{ seq: string | number | null }>(
		sql`select greatest(
			(select max(seq) from agent_chats),
			(select max(seq) from agent_chat_messages),
			(select max(seq) from agent_chat_parts),
			(select max(seq) from agent_chat_requests)
		) as seq`,
	);
	return Number(rows[0]?.seq ?? 0);
}

/** At most this many rows of each table come back from one `changesSince`. */
export const CHANGES_PAGE = 500;

/** The rows changed after a point of the change feed (`changesSince`). */
export type Changes = {
	chats: StoredChat[];
	messages: StoredMessage[];
	/** Each part with the chat its message belongs to. */
	parts: (StoredPart & { chatId: number })[];
	requests: StoredRequest[];
	/**
	 * The highest `seq` this answer covers: every row of the asked chats up
	 * to it is in the answer. Below the feed's end when a table had more
	 * than `CHANGES_PAGE` rows; ask again from here for the rest.
	 */
	upTo: number;
};

/**
 * The change feed (S71: no separate event log): every chat row with `seq`
 * above `after`, and the messages, parts and requests of the chats in
 * `chatIds` above it, each in `seq` order. A deleted message is not in it:
 * its chat's `deleted` tombstone says so.
 */
export async function changesSince(
	db: Db,
	after: number,
	chatIds: readonly number[] = [],
): Promise<Changes> {
	const chats = await db
		.select()
		.from(agentChats)
		.where(sql`${agentChats.seq} > ${after}`)
		.orderBy(asc(agentChats.seq))
		.limit(CHANGES_PAGE);
	let messages: StoredMessage[] = [];
	let parts: (StoredPart & { chatId: number })[] = [];
	let requests: StoredRequest[] = [];
	if (chatIds.length > 0) {
		const ids = [...chatIds];
		messages = await db
			.select()
			.from(agentChatMessages)
			.where(
				and(
					sql`${agentChatMessages.seq} > ${after}`,
					inArray(agentChatMessages.chatId, ids),
				),
			)
			.orderBy(asc(agentChatMessages.seq))
			.limit(CHANGES_PAGE);
		const partRows = await db
			.select({ part: agentChatParts, chatId: agentChatMessages.chatId })
			.from(agentChatParts)
			.innerJoin(
				agentChatMessages,
				eq(agentChatParts.messageId, agentChatMessages.id),
			)
			.where(
				and(
					sql`${agentChatParts.seq} > ${after}`,
					inArray(agentChatMessages.chatId, ids),
				),
			)
			.orderBy(asc(agentChatParts.seq))
			.limit(CHANGES_PAGE);
		parts = partRows.map((row) => ({ ...row.part, chatId: row.chatId }));
		requests = await db
			.select()
			.from(agentChatRequests)
			.where(
				and(
					sql`${agentChatRequests.seq} > ${after}`,
					inArray(agentChatRequests.chatId, ids),
				),
			)
			.orderBy(asc(agentChatRequests.seq))
			.limit(CHANGES_PAGE);
	}
	// A full page may have more rows after it: the answer covers only up to
	// the lowest last row of a full page.
	let upTo = Math.max(
		after,
		...[chats, messages, parts, requests].flatMap((rows) =>
			rows.map((row) => row.seq),
		),
	);
	for (const rows of [chats, messages, parts, requests]) {
		if (rows.length === CHANGES_PAGE) {
			upTo = Math.min(upTo, rows.at(-1)?.seq ?? upTo);
		}
	}
	const within = <T extends { seq: number }>(rows: T[]) =>
		rows.filter((row) => row.seq <= upTo);
	return {
		chats: within(chats),
		messages: within(messages),
		parts: within(parts),
		requests: within(requests),
		upTo,
	};
}

/** What the chat's workflow decides its next step from (`nextStep`). */
export async function chatFacts(
	db: Db,
	chatId: number,
): Promise<{
	chat: ChatFacts;
	messages: MessageFacts[];
	maxTurnMinutes: number;
} | null> {
	const chat = await getChat(db, chatId);
	if (chat === null) return null;
	const rows = await db
		.select({
			id: agentChatMessages.id,
			position: agentChatMessages.position,
			state: agentChatMessages.state,
			attempts: agentChatMessages.attempts,
			sentBy: agentChatMessages.sentBy,
		})
		.from(agentChatMessages)
		.where(eq(agentChatMessages.chatId, chatId));
	const unattended =
		UNATTENDED_STARTERS.includes(chat.startedBy) &&
		rows.every((row) => UNATTENDED_STARTERS.includes(row.sentBy));
	return {
		chat: {
			state: chat.state,
			desired: chat.desired,
			pauseReason: chat.pauseReason,
			unattended,
		},
		messages: rows.map(({ sentBy: _, ...message }) => message),
		maxTurnMinutes: chat.maxTurnMinutes,
	};
}

export type PauseOutcome =
	| { ok: true; chat: StoredChat }
	| { ok: false; reason: "no_chat" | "not_live"; state?: ChatState };

/**
 * Asks to pause a chat that holds a sandbox (Pause): `desired = paused`,
 * reason `owner`. A chat already paused or pausing is returned as it is.
 */
export async function requestPause(
	db: Db,
	chatId: number,
	now: Date,
): Promise<PauseOutcome> {
	const chat = await getChat(db, chatId);
	if (chat === null) return { ok: false, reason: "no_chat" };
	if (chat.desired === "paused" || chat.state === "paused") {
		return { ok: true, chat };
	}
	if (!LIVE_STATES.includes(chat.state) || chat.desired !== "run") {
		return { ok: false, reason: "not_live", state: chat.state };
	}
	const [row] = await db
		.update(agentChats)
		.set({
			desired: "paused",
			pauseReason: "owner",
			lastActivityAt: now,
			seq: nextSeq,
		})
		.where(and(eq(agentChats.id, chatId), eq(agentChats.desired, "run")))
		.returning();
	return row === undefined
		? { ok: false, reason: "not_live", state: chat.state }
		: { ok: true, chat: row };
}

export type ResumeOutcome =
	| { ok: true; chat: StoredChat }
	| {
			ok: false;
			reason: "no_chat" | "not_paused" | "no_room";
			state?: ChatState;
			live?: number;
	  };

/**
 * Brings a paused or failed chat back (Continue, or a message to a chat
 * paused for being idle): `starting`, `desired = run`, only when fewer than
 * `limit` chats hold a sandbox. Counted and set under the same lock as
 * `createChatIfRoom`, so the cap holds against both.
 */
export async function resumeChatIfRoom(
	db: Db,
	chatId: number,
	now: Date,
	limit: number,
): Promise<ResumeOutcome> {
	return db.transaction(async (tx) => {
		await tx.execute(sql`select pg_advisory_xact_lock(${CHAT_LIMIT_LOCK})`);
		const [chat] = await tx
			.select()
			.from(agentChats)
			.where(eq(agentChats.id, chatId))
			.for("update");
		if (chat === undefined) return { ok: false as const, reason: "no_chat" };
		if (
			(chat.state !== "paused" && chat.state !== "failed") ||
			chat.desired === "deleted"
		) {
			return { ok: false as const, reason: "not_paused", state: chat.state };
		}
		const live = await countLive(tx);
		if (live >= limit) return { ok: false as const, reason: "no_room", live };
		const [row] = await tx
			.update(agentChats)
			.set({
				state: "starting",
				desired: "run",
				pauseReason: null,
				error: null,
				lastActivityAt: now,
				seq: nextSeq,
			})
			.where(eq(agentChats.id, chatId))
			.returning();
		if (row === undefined) throw new Error("the chat was not resumed");
		return { ok: true as const, chat: row };
	});
}

/**
 * The sandbox is suspended: the chat is `paused`. A message still marked
 * running (a turn the pause cut, or one from before a restart) is stopped.
 */
export async function markPaused(
	db: Db,
	chatId: number,
	now: Date,
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx
			.update(agentChatMessages)
			.set({
				state: "stopped",
				error: PAUSED_DURING_TURN_TEXT,
				activity: null,
				finishedAt: now,
				seq: nextSeq,
			})
			.where(
				and(
					eq(agentChatMessages.chatId, chatId),
					eq(agentChatMessages.state, "running"),
				),
			);
		await tx
			.update(agentChats)
			.set({ state: "paused", error: null, lastActivityAt: now, seq: nextSeq })
			.where(eq(agentChats.id, chatId));
	});
}

/**
 * After `IDLE_MINUTES` with nothing to do: asks to pause the chat (reason
 * `idle`), only if it is still ready, wants to run and has no message
 * queued or running. Returns whether it did.
 */
export async function markIdle(
	db: Db,
	chatId: number,
	now: Date,
): Promise<boolean> {
	const rows = await db
		.update(agentChats)
		.set({
			desired: "paused",
			pauseReason: "idle",
			lastActivityAt: now,
			seq: nextSeq,
		})
		.where(
			and(
				eq(agentChats.id, chatId),
				eq(agentChats.state, "ready"),
				eq(agentChats.desired, "run"),
				sql`not exists (select 1 from ${agentChatMessages} where ${agentChatMessages.chatId} = ${chatId} and ${agentChatMessages.state} in ('queued', 'running'))`,
			),
		)
		.returning({ id: agentChats.id });
	return rows.length > 0;
}

/** Sets a chat's state; `error` is cleared unless given. */
export async function setChatState(
	db: Db,
	chatId: number,
	state: ChatState,
	now: Date,
	extra: { error?: string | null; taskName?: string } = {},
): Promise<void> {
	await db
		.update(agentChats)
		.set({
			state,
			error: extra.error ?? null,
			...(extra.taskName === undefined ? {} : { taskName: extra.taskName }),
			lastActivityAt: now,
			seq: nextSeq,
		})
		.where(eq(agentChats.id, chatId));
}

/** The task a chat's sandbox runs in, named once by the host at bring-up. */
export async function nameTask(
	db: Db,
	chatId: number,
	taskName: string,
): Promise<string> {
	const [row] = await db
		.update(agentChats)
		.set({
			taskName: sql`coalesce(${agentChats.taskName}, ${taskName})`,
			seq: nextSeq,
		})
		.where(eq(agentChats.id, chatId))
		.returning({ taskName: agentChats.taskName });
	if (row?.taskName == null) throw new Error(`no chat ${chatId}`);
	return row.taskName;
}

/**
 * Marks a message's turn as started: `running`, the attempt number, the chat
 * `working`. Running it again for the same attempt changes nothing more.
 */
export async function startTurn(
	db: Db,
	messageId: number,
	attempt: number,
	now: Date,
): Promise<void> {
	await db.transaction(async (tx) => {
		const [message] = await tx
			.update(agentChatMessages)
			.set({
				state: "running",
				attempts: attempt,
				error: null,
				activity: "starting",
				startedAt: now,
				finishedAt: null,
				seq: nextSeq,
			})
			.where(eq(agentChatMessages.id, messageId))
			.returning({ chatId: agentChatMessages.chatId });
		if (message === undefined) return;
		await tx
			.update(agentChats)
			.set({ state: "working", lastActivityAt: now, seq: nextSeq })
			.where(eq(agentChats.id, message.chatId));
	});
}

/** A part of a reply as a harness parser makes it. */
export type PartInput = {
	position: number;
	kind: PartKind;
	toolCallId?: string | null;
	toolName?: string | null;
	input: string;
	output?: string | null;
	isError?: boolean;
};

/**
 * Writes parts of one attempt, keyed by `(message, attempt, position)`: the
 * same lines read twice give the same rows. Long texts are cut with a note.
 */
export async function upsertParts(
	db: Db,
	messageId: number,
	attempt: number,
	parts: readonly PartInput[],
): Promise<void> {
	if (parts.length === 0) return;
	await db
		.insert(agentChatParts)
		.values(
			parts.map((part) => ({
				messageId,
				attempt,
				position: part.position,
				kind: part.kind,
				toolCallId: part.toolCallId ?? null,
				toolName: part.toolName ?? null,
				input: cutPart(part.input),
				output: part.output == null ? null : cutPart(part.output),
				isError: part.isError ?? false,
			})),
		)
		.onConflictDoUpdate({
			target: [
				agentChatParts.messageId,
				agentChatParts.attempt,
				agentChatParts.position,
			],
			set: {
				kind: sql`excluded.kind`,
				toolCallId: sql`excluded.tool_call_id`,
				toolName: sql`excluded.tool_name`,
				input: sql`excluded.input`,
				output: sql`excluded.output`,
				isError: sql`excluded.is_error`,
				seq: nextSeq,
			},
		});
}

/** The short line a running message shows ("running Bash"). */
export async function setActivity(
	db: Db,
	messageId: number,
	activity: string | null,
): Promise<void> {
	await db
		.update(agentChatMessages)
		.set({ activity, seq: nextSeq })
		.where(
			and(
				eq(agentChatMessages.id, messageId),
				eq(agentChatMessages.state, "running"),
			),
		);
}

export type TurnOutcome = {
	state: Extract<MessageState, "done" | "failed" | "stopped">;
	error?: string | null;
	/** Where the next turn forks from; set when the turn ended well. */
	session?: { id: string; at: string | null } | null;
	inputTokens?: number;
	outputTokens?: number;
};

/**
 * Ends a message's turn. A `done` turn moves the chat's session pointer. The
 * chat goes back to `ready` unless something else changed its state meanwhile.
 */
export async function finishMessage(
	db: Db,
	messageId: number,
	outcome: TurnOutcome,
	now: Date,
): Promise<void> {
	await db.transaction(async (tx) => {
		const [message] = await tx
			.update(agentChatMessages)
			.set({
				state: outcome.state,
				error: outcome.error ?? null,
				activity: null,
				inputTokens: sql`${agentChatMessages.inputTokens} + ${outcome.inputTokens ?? 0}`,
				outputTokens: sql`${agentChatMessages.outputTokens} + ${outcome.outputTokens ?? 0}`,
				finishedAt: now,
				seq: nextSeq,
			})
			.where(eq(agentChatMessages.id, messageId))
			.returning({ chatId: agentChatMessages.chatId });
		if (message === undefined) return;
		const session =
			outcome.state === "done" && outcome.session
				? { sessionId: outcome.session.id, sessionAt: outcome.session.at }
				: {};
		await tx
			.update(agentChats)
			.set({
				...session,
				state: sql`case when ${agentChats.state} = 'working' then 'ready' else ${agentChats.state} end`,
				inputTokens: sql`${agentChats.inputTokens} + ${outcome.inputTokens ?? 0}`,
				outputTokens: sql`${agentChats.outputTokens} + ${outcome.outputTokens ?? 0}`,
				lastActivityAt: now,
				seq: nextSeq,
			})
			.where(eq(agentChats.id, message.chatId));
	});
}

/**
 * Asks to delete a chat and every chat under it: `desired = deleted`. Returns
 * the chats to signal, the chat itself first. Chats already deleted are left.
 */
export async function requestDelete(
	db: Db,
	chatId: number,
	now: Date,
): Promise<StoredChat[]> {
	const chat = await getChat(db, chatId);
	if (chat === null) return [];
	const all = [chat, ...(await listDescendants(db, chatId))].filter(
		(c) => c.state !== "deleted",
	);
	if (all.length === 0) return [];
	return db
		.update(agentChats)
		.set({
			desired: "deleted" satisfies ChatDesired,
			lastActivityAt: now,
			seq: nextSeq,
		})
		.where(
			inArray(
				agentChats.id,
				all.map((c) => c.id),
			),
		)
		.returning()
		.then((rows) => rows.sort((a, b) => a.id - b.id));
}

/**
 * The chat's task is gone: its messages, parts and requests are deleted and
 * the row stays as a `deleted` tombstone.
 */
export async function markDeleted(
	db: Db,
	chatId: number,
	now: Date,
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx
			.delete(agentChatMessages)
			.where(eq(agentChatMessages.chatId, chatId));
		await tx
			.delete(agentChatRequests)
			.where(eq(agentChatRequests.chatId, chatId));
		await tx
			.update(agentChats)
			.set({
				state: "deleted",
				error: null,
				sessionId: null,
				sessionAt: null,
				lastActivityAt: now,
				seq: nextSeq,
			})
			.where(eq(agentChats.id, chatId));
	});
}

/** A request is kept at most this long; the answer at `MAX_PART_CHARS`. */
const REQUEST_TEXT_CHARS = 2000;

/**
 * Records a request from a chat's sandbox, keyed by `(chat, request ID)`.
 * `created` says whether this call made the row: a request listed again
 * (after a watcher reconnect or a host restart) finds the row it left, with
 * its state and, when answered, its answer.
 */
export async function recordRequest(
	db: Db,
	input: {
		chatId: number;
		requestId: string;
		kind: RequestKind;
		name: string | null;
		request: string;
	},
	now: Date,
): Promise<{ created: boolean; request: StoredRequest }> {
	const [inserted] = await db
		.insert(agentChatRequests)
		.values({
			chatId: input.chatId,
			requestId: input.requestId,
			kind: input.kind,
			name: input.name,
			request:
				input.request.length <= REQUEST_TEXT_CHARS
					? input.request
					: `${input.request.slice(0, REQUEST_TEXT_CHARS - 1)}…`,
			createdAt: now,
		})
		.onConflictDoNothing({
			target: [agentChatRequests.chatId, agentChatRequests.requestId],
		})
		.returning();
	if (inserted !== undefined) return { created: true, request: inserted };
	const [existing] = await db
		.select()
		.from(agentChatRequests)
		.where(
			and(
				eq(agentChatRequests.chatId, input.chatId),
				eq(agentChatRequests.requestId, input.requestId),
			),
		);
	if (existing === undefined) throw new Error("the request was not recorded");
	return { created: false, request: existing };
}

/** Records a request's answer; it is then `answered` and never run again. */
export async function answerRequest(
	db: Db,
	chatId: number,
	requestId: string,
	answer: { ok: boolean; text: string },
	now: Date,
): Promise<void> {
	await db
		.update(agentChatRequests)
		.set({
			state: "answered",
			ok: answer.ok,
			answer: cutPart(answer.text),
			answeredAt: now,
			seq: nextSeq,
		})
		.where(
			and(
				eq(agentChatRequests.chatId, chatId),
				eq(agentChatRequests.requestId, requestId),
			),
		);
}

/** A chat's requests, oldest first: what its agent ran in the app. */
export async function listRequests(
	db: Db,
	chatId: number,
): Promise<StoredRequest[]> {
	return db
		.select()
		.from(agentChatRequests)
		.where(eq(agentChatRequests.chatId, chatId))
		.orderBy(asc(agentChatRequests.id));
}

/** The chat a sandbox request started (a subagent), found again on a repeat. */
export async function childOfRequest(
	db: Db,
	parentChatId: number,
	requestId: string,
): Promise<StoredChat | null> {
	const [row] = await db
		.select()
		.from(agentChats)
		.where(
			and(
				eq(agentChats.parentChatId, parentChatId),
				eq(agentChats.startedByRequest, requestId),
			),
		);
	return row ?? null;
}

/** The message a sandbox request sent to a chat, found again on a repeat. */
export async function messageOfRequest(
	db: Db,
	chatId: number,
	requestId: string,
): Promise<StoredMessage | null> {
	const [row] = await db
		.select()
		.from(agentChatMessages)
		.where(
			and(
				eq(agentChatMessages.chatId, chatId),
				eq(agentChatMessages.requestId, requestId),
			),
		);
	return row ?? null;
}

/** How many chats there are under a top-level chat, deleted ones left out. */
async function countUnder(db: Db, rootChatId: number): Promise<number> {
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(agentChats)
		.where(
			and(
				eq(agentChats.rootChatId, rootChatId),
				sql`${agentChats.id} <> ${rootChatId}`,
				sql`${agentChats.state} <> 'deleted'`,
			),
		);
	return row?.count ?? 0;
}

export type ChildOutcome =
	| { ok: true; chat: StoredChat; message: StoredMessage }
	| { ok: false; reason: "too_deep"; level: number }
	| { ok: false; reason: "too_many"; count: number }
	| { ok: false; reason: "no_room"; live: number };

/**
 * Records a chat an agent starts (S76), with its first message from the
 * parent, only within the limits: the parent below `MAX_LEVELS`, fewer than
 * `MAX_DESCENDANTS` chats under the top-level chat, and fewer than `limit`
 * live sandboxes. Checked and inserted under the same lock as
 * `createChatIfRoom`, so a burst of starts cannot pass a limit. The child
 * keeps the request that started it (`startedByRequest`), and its message
 * the request too, so a repeated request finds both.
 */
export async function createChildChatIfRoom(
	db: Db,
	parent: Pick<StoredChat, "id" | "level" | "rootChatId">,
	input: Omit<NewChat, "startedBy" | "text"> & {
		requestId: string;
		text: string;
	},
	now: Date,
	limit: number,
): Promise<ChildOutcome> {
	return db.transaction(async (tx) => {
		await tx.execute(sql`select pg_advisory_xact_lock(${CHAT_LIMIT_LOCK})`);
		if (parent.level >= MAX_LEVELS) {
			return {
				ok: false as const,
				reason: "too_deep" as const,
				level: parent.level,
			};
		}
		const root = parent.rootChatId ?? parent.id;
		const count = await countUnder(tx, root);
		if (count >= MAX_DESCENDANTS) {
			return { ok: false as const, reason: "too_many" as const, count };
		}
		const live = await countLive(tx);
		if (live >= limit) {
			return { ok: false as const, reason: "no_room" as const, live };
		}
		const [row] = await tx
			.insert(agentChats)
			.values({
				title: input.title,
				agent: input.agent,
				harness: input.harness,
				model: input.model,
				shell: input.shell,
				maxTurnMinutes: input.maxTurnMinutes,
				tools: [...(input.tools ?? [])],
				agents: [...(input.agents ?? [])],
				instructions: input.instructions ?? "",
				submissionId: input.submissionId ?? null,
				parentChatId: parent.id,
				rootChatId: root,
				level: parent.level + 1,
				startedBy: "agent",
				startedByRequest: input.requestId,
				workflowId: "",
				createdAt: now,
				lastActivityAt: now,
			})
			.returning({ id: agentChats.id });
		if (row === undefined) throw new Error("the chat was not recorded");
		const [chat] = await tx
			.update(agentChats)
			.set({ workflowId: chatWorkflowIdOf(row.id) })
			.where(eq(agentChats.id, row.id))
			.returning();
		const [message] = await tx
			.insert(agentChatMessages)
			.values({
				chatId: row.id,
				position: 1,
				text: input.text,
				sentBy: "agent",
				fromChatId: parent.id,
				requestId: input.requestId,
				queuedAt: now,
			})
			.returning();
		if (chat === undefined || message === undefined) {
			throw new Error("the chat was not recorded");
		}
		return { ok: true as const, chat, message };
	});
}

/** Whether `chatId` is under `ancestorId` (started by it, or by one it started). */
export async function isUnder(
	db: Db,
	ancestorId: number,
	chatId: number,
): Promise<boolean> {
	return (await listDescendants(db, ancestorId)).some(
		(chat) => chat.id === chatId,
	);
}
