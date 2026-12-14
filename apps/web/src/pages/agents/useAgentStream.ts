// The Agents tab's data: the chat list and the open chat, read once with
// `agents.chats.list` and `agents.chats.get`, then kept current from the
// API's stream of changes (`GET /agents/stream`, Server-Sent Events; see
// "The stream to the page" in docs/designs/substrate-agents.md).
//
// Every row carries its place in the change feed (`seq`). A row is replaced
// only by a newer `seq`, so an event read twice (after a reconnect) or late
// changes nothing. `applyChatEvent` is the whole rule, and it is pure.

import {
	AGENT_STREAM_PATH,
	type AgentChat,
	type AgentChatDetail,
	type AgentChatEvent,
	type AgentChatMessage,
	type AgentChatPart,
} from "@exporter/contract";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { client, type Failure, failureOf } from "../../client.ts";

/** What the tab shows: the list, and the open chat with its messages. */
export type ChatView = {
	chats: AgentChat[] | null;
	detail: AgentChatDetail | null;
	/** Parts that came before their message: kept until it comes. */
	orphans: Record<number, AgentChatPart[]>;
};

export const EMPTY_VIEW: ChatView = { chats: null, detail: null, orphans: {} };

/** Puts `row` in `rows` (by `same`) unless a row there is as new or newer. */
function upsert<T extends { seq: number }>(
	rows: readonly T[],
	row: T,
	same: (a: T, b: T) => boolean,
	merge: (old: T, row: T) => T = (_old, row) => row,
): T[] | null {
	const at = rows.findIndex((each) => same(each, row));
	if (at < 0) return [...rows, row];
	const old = rows[at] as T;
	if (old.seq >= row.seq) return null;
	const next = [...rows];
	next[at] = merge(old, row);
	return next;
}

const byPosition = (a: AgentChatMessage, b: AgentChatMessage) =>
	a.position - b.position;
const byAttempt = (a: AgentChatPart, b: AgentChatPart) =>
	a.attempt - b.attempt || a.position - b.position;
const samePart = (a: AgentChatPart, b: AgentChatPart) =>
	a.attempt === b.attempt && a.position === b.position;

function withPart(
	message: AgentChatMessage,
	part: AgentChatPart,
): AgentChatMessage | null {
	const parts = upsert(message.parts, part, samePart);
	return parts === null ? null : { ...message, parts: parts.sort(byAttempt) };
}

/** The view with one event of the stream applied. */
export function applyChatEvent(
	view: ChatView,
	event: AgentChatEvent,
): ChatView {
	if (event.kind === "chat") {
		const { chat } = event;
		let chats = view.chats;
		if (chats !== null) {
			const known = chats.find((each) => each.id === chat.id);
			if (chat.state === "deleted") {
				chats = chats.filter((each) => each.id !== chat.id);
			} else if (known === undefined || known.seq < chat.seq) {
				chats = (upsert(chats, chat, (a, b) => a.id === b.id) ?? chats).sort(
					(a, b) => b.id - a.id,
				);
			}
		}
		let detail = view.detail;
		if (detail !== null && detail.id === chat.id && detail.seq < chat.seq) {
			detail = {
				...detail,
				...chat,
				messages: detail.messages,
				requests: detail.requests,
				children: detail.children,
				cursor: detail.cursor,
			};
		} else if (detail !== null && chat.parentChatId === detail.id) {
			const children =
				chat.state === "deleted"
					? detail.children.filter((each) => each.id !== chat.id)
					: upsert(detail.children, chat, (a, b) => a.id === b.id);
			if (children !== null) detail = { ...detail, children };
		}
		return chats === view.chats && detail === view.detail
			? view
			: { ...view, chats, detail };
	}

	const detail = view.detail;
	if (event.kind === "message") {
		const { message } = event;
		if (detail === null || message.chatId !== detail.id) return view;
		const waiting = view.orphans[message.id] ?? [];
		const messages = upsert(
			detail.messages,
			message,
			(a, b) => a.id === b.id,
			// The event has no parts: they come on their own.
			(old, row) => ({ ...row, parts: old.parts }),
		);
		if (messages === null) return view;
		let placed = messages.sort(byPosition);
		if (waiting.length > 0) {
			placed = placed.map((each) =>
				each.id === message.id
					? waiting.reduce((m, part) => withPart(m, part) ?? m, each)
					: each,
			);
		}
		const orphans = { ...view.orphans };
		delete orphans[message.id];
		return { ...view, detail: { ...detail, messages: placed }, orphans };
	}

	if (event.kind === "request") {
		const { request } = event;
		if (detail === null || event.chatId !== detail.id) return view;
		const requests = upsert(
			detail.requests,
			request,
			(a, b) => a.requestId === b.requestId,
		);
		return requests === null
			? view
			: { ...view, detail: { ...detail, requests } };
	}

	// A part.
	if (detail === null || event.chatId !== detail.id) return view;
	const at = detail.messages.findIndex((each) => each.id === event.messageId);
	if (at < 0) {
		return {
			...view,
			orphans: {
				...view.orphans,
				[event.messageId]: [
					...(view.orphans[event.messageId] ?? []),
					event.part,
				],
			},
		};
	}
	const message = withPart(detail.messages[at] as AgentChatMessage, event.part);
	if (message === null) return view;
	const messages = [...detail.messages];
	messages[at] = message;
	return { ...view, detail: { ...detail, messages } };
}

type Action =
	| { type: "loaded"; view: ChatView }
	| { type: "event"; event: AgentChatEvent };

function reduce(view: ChatView, action: Action): ChatView {
	return action.type === "loaded"
		? action.view
		: applyChatEvent(view, action.event);
}

/** The stream's address for the open chat, from a point of the feed. */
export function streamUrl(openId: number | null, after: number): string {
	const query = new URLSearchParams({ after: String(after) });
	if (openId !== null) query.set("chat", String(openId));
	return `${AGENT_STREAM_PATH}?${query}`;
}

export type AgentStream = {
	chats: AgentChat[] | null;
	chat: AgentChatDetail | null;
	/** Why the list could not be read. */
	listFailure: Failure | null;
	/** Why the open chat could not be read (`NOT_FOUND` when deleted). */
	chatFailure: Failure | null;
	/** False while the stream is reconnecting. */
	live: boolean;
	/** Reads the list and the open chat again. */
	reload: () => void;
};

/**
 * Loads the list and the open chat, then applies the stream's events. A
 * new open chat loads again and opens a new stream; the browser reconnects
 * a dropped stream on its own, from the last event it had.
 */
export function useAgentStream(openId: number | null): AgentStream {
	const [view, dispatch] = useReducer(reduce, EMPTY_VIEW);
	const [listFailure, setListFailure] = useState<Failure | null>(null);
	const [chatFailure, setChatFailure] = useState<Failure | null>(null);
	const [live, setLive] = useState(true);
	const [generation, setGeneration] = useState(0);
	const reload = useCallback(() => setGeneration((n) => n + 1), []);
	const current = useRef(0);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `generation` makes `reload` read again
	useEffect(() => {
		const call = ++current.current;
		let source: EventSource | null = null;
		void (async () => {
			const [list, detail] = await Promise.allSettled([
				client.agents.chats.list({}),
				openId === null
					? Promise.resolve(null)
					: client.agents.chats.get({ id: openId }),
			]);
			if (call !== current.current) return;
			setListFailure(
				list.status === "rejected" ? failureOf(list.reason) : null,
			);
			setChatFailure(
				detail.status === "rejected" ? failureOf(detail.reason) : null,
			);
			const chats = list.status === "fulfilled" ? list.value : null;
			const chat = detail.status === "fulfilled" ? detail.value : null;
			dispatch({
				type: "loaded",
				view: { chats: chats?.chats ?? null, detail: chat, orphans: {} },
			});
			const cursors = [chats?.cursor, chat?.cursor].filter(
				(cursor): cursor is number => cursor !== undefined,
			);
			if (cursors.length === 0 || typeof EventSource === "undefined") return;
			source = new EventSource(streamUrl(openId, Math.min(...cursors)));
			const onEvent = (message: MessageEvent<string>) => {
				dispatch({
					type: "event",
					event: JSON.parse(message.data) as AgentChatEvent,
				});
			};
			for (const kind of ["chat", "message", "part", "request"] as const) {
				source.addEventListener(kind, onEvent);
			}
			source.onopen = () => setLive(true);
			source.onerror = () => setLive(false);
		})();
		return () => {
			current.current++;
			source?.close();
		};
	}, [openId, generation]);

	return {
		chats: view.chats,
		chat: view.detail,
		listFailure,
		chatFailure,
		live,
		reload,
	};
}
