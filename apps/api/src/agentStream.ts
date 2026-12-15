// The page's stream of sandbox chat changes: `GET /agents/stream?chat=<id>&after=<seq>`,
// Server-Sent Events. See "The stream to the page" in
// docs/designs/substrate-agents.md.
//
// Not an operation: neither MCP nor the chat sees it. It sits behind the
// same Host and Origin check as every route (app.ts).
//
// The change feed is the `seq` column every chat table has (S71): every row
// write takes `nextval('agent_chat_seq')`. One shared poller reads
// `changesSince` every 300 ms, only while a client is connected, and hands
// each client the rows above its own point: every chat row, and the
// messages and parts of the chat it opened (`chat`).
//
// A `seq` is taken when a row is written and seen when its transaction
// commits, so a row can appear below a `seq` already seen. Each client
// therefore keeps reading the last `SETTLE_MS` of the feed again and skips
// the rows it already sent at that `seq`; its resume point (the SSE `id`,
// which the browser sends back as `Last-Event-ID`) only moves past a part of
// the feed once that part has been read for `SETTLE_MS`. A row may come
// twice after a reconnect; the page keeps the newest `seq` of each row.

import {
	type Changes,
	changesSince,
	currentSeq,
	queuedCounts,
} from "@exporter/agents";
import type { AgentChatEvent } from "@exporter/contract";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { errorResponse } from "./errors.ts";
import { toChat, toMessage, toPart, toRequest } from "./router/chats.ts";

export { AGENT_STREAM_PATH } from "@exporter/contract";

/** How often the shared poller reads the feed. */
export const POLL_MS = 300;
/** A comment line this often keeps the connection inside the API's idle timeout (120 s). */
export const PING_MS = 15_000;
/** How long a part of the feed is read again before a client's resume point passes it. */
export const SETTLE_MS = 2_000;

export type AgentStreamOptions = {
	db: PostgresJsDatabase;
	pollMs?: number;
	pingMs?: number;
	settleMs?: number;
	clock?: () => number;
};

type Client = {
	/** The chat whose messages and parts it gets; null: chat rows only. */
	chatId: number | null;
	/** Everything up to here was sent: the resume point. */
	after: number;
	/** Rows sent above `after`, by key, with the `seq` they were sent at. */
	sent: Map<string, number>;
	/** The feed's ends this client's polls covered, and when. */
	seen: { at: number; upTo: number }[];
	write(text: string): void;
	close(): void;
};

export type AgentStream = {
	handle(request: Request): Promise<Response>;
	/** Ends every open stream and the poller, once a read under way is done. */
	close(): Promise<void>;
	/** How many clients are connected (tests). */
	readonly clients: number;
};

const encoder = new TextEncoder();

/** A whole number at least `min`, or null when absent; undefined when malformed. */
function wholeNumber(
	value: string | null,
	min: number,
): number | null | undefined {
	if (value === null || value === "") return null;
	if (!/^\d+$/.test(value)) return undefined;
	const number = Number(value);
	return Number.isSafeInteger(number) && number >= min ? number : undefined;
}

function sse(event: AgentChatEvent, id: number): string {
	return `id: ${id}\nevent: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function createAgentStream(options: AgentStreamOptions): AgentStream {
	const { db } = options;
	const pollMs = options.pollMs ?? POLL_MS;
	const pingMs = options.pingMs ?? PING_MS;
	const settleMs = options.settleMs ?? SETTLE_MS;
	const clock = options.clock ?? Date.now;
	const clients = new Set<Client>();
	let pollTimer: ReturnType<typeof setTimeout> | null = null;
	let pingTimer: ReturnType<typeof setInterval> | null = null;
	/** The read under way, if any. */
	let polling: Promise<void> | null = null;
	let lastError: string | null = null;

	function schedule(delay: number) {
		if (pollTimer !== null || clients.size === 0) return;
		pollTimer = setTimeout(() => {
			pollTimer = null;
			void poll();
		}, delay);
	}

	function poll(): Promise<void> {
		if (polling !== null || clients.size === 0)
			return polling ?? Promise.resolve();
		polling = read().finally(() => {
			polling = null;
			schedule(pollMs);
		});
		return polling;
	}

	async function read(): Promise<void> {
		try {
			const joined = [...clients];
			const from = Math.min(...joined.map((client) => client.after));
			const chatIds = [
				...new Set(
					joined
						.map((client) => client.chatId)
						.filter((id): id is number => id !== null),
				),
			];
			const changes = await changesSince(db, from, chatIds);
			const counts = await queuedCounts(
				db,
				changes.chats.map((chat) => chat.id),
			);
			const at = clock();
			for (const client of joined) {
				if (clients.has(client)) deliver(client, changes, counts, at);
			}
			lastError = null;
		} catch (error) {
			const said = error instanceof Error ? error.message : String(error);
			if (said !== lastError) console.error(`agents stream: ${said}`);
			lastError = said;
		}
	}

	function deliver(
		client: Client,
		changes: Changes,
		counts: Map<number, number>,
		at: number,
	) {
		const events: { key: string; seq: number; event: AgentChatEvent }[] = [];
		for (const chat of changes.chats) {
			events.push({
				key: `c${chat.id}`,
				seq: chat.seq,
				event: { kind: "chat", chat: toChat(chat, counts.get(chat.id) ?? 0) },
			});
		}
		if (client.chatId !== null) {
			for (const message of changes.messages) {
				if (message.chatId !== client.chatId) continue;
				events.push({
					key: `m${message.id}`,
					seq: message.seq,
					event: { kind: "message", message: toMessage(message) },
				});
			}
			for (const part of changes.parts) {
				if (part.chatId !== client.chatId) continue;
				events.push({
					key: `p${part.id}`,
					seq: part.seq,
					event: {
						kind: "part",
						chatId: part.chatId,
						messageId: part.messageId,
						part: toPart(part),
					},
				});
			}
			for (const request of changes.requests) {
				if (request.chatId !== client.chatId) continue;
				events.push({
					key: `r${request.id}`,
					seq: request.seq,
					event: {
						kind: "request",
						chatId: request.chatId,
						request: toRequest(request),
					},
				});
			}
		}
		// The resume point moves to the feed's end read `settleMs` ago.
		client.seen.push({ at, upTo: changes.upTo });
		let settled = client.after;
		while (
			client.seen.length > 0 &&
			at - (client.seen[0]?.at ?? at) >= settleMs
		) {
			settled = Math.max(settled, client.seen.shift()?.upTo ?? settled);
		}
		const fresh = events
			.filter(
				(each) =>
					each.seq > client.after &&
					(client.sent.get(each.key) ?? -1) < each.seq,
			)
			.sort((a, b) => a.seq - b.seq);
		client.after = settled;
		for (const [key, seq] of client.sent) {
			if (seq <= settled) client.sent.delete(key);
		}
		if (fresh.length === 0) return;
		let text = "";
		for (const each of fresh) {
			if (each.seq > client.after) client.sent.set(each.key, each.seq);
			text += sse(each.event, client.after);
		}
		client.write(text);
	}

	function remove(client: Client) {
		if (!clients.delete(client)) return;
		if (clients.size === 0) {
			if (pollTimer !== null) clearTimeout(pollTimer);
			if (pingTimer !== null) clearInterval(pingTimer);
			pollTimer = null;
			pingTimer = null;
		}
	}

	function add(client: Client) {
		clients.add(client);
		pingTimer ??= setInterval(() => {
			for (const each of clients) each.write(": ping\n\n");
		}, pingMs);
		schedule(0);
	}

	return {
		get clients() {
			return clients.size;
		},

		async handle(request) {
			if (request.method !== "GET") {
				return errorResponse(
					"METHOD_NOT_SUPPORTED",
					"The agents stream accepts GET only",
				);
			}
			const url = new URL(request.url);
			const chatId = wholeNumber(url.searchParams.get("chat"), 1);
			const resume = wholeNumber(request.headers.get("last-event-id"), 0);
			const asked = wholeNumber(url.searchParams.get("after"), 0);
			if (chatId === undefined || asked === undefined) {
				return errorResponse(
					"BAD_REQUEST",
					"chat must be a chat ID and after a seq (whole numbers)",
				);
			}
			// The browser's Last-Event-ID wins over the address it reconnects to.
			const after =
				typeof resume === "number" ? resume : (asked ?? (await currentSeq(db)));

			let client: Client | null = null;
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					const made: Client = {
						chatId,
						after,
						sent: new Map(),
						seen: [],
						write(text) {
							try {
								controller.enqueue(encoder.encode(text));
							} catch {
								remove(made);
							}
						},
						close() {
							remove(made);
							try {
								controller.close();
							} catch {
								// Already closed.
							}
						},
					};
					client = made;
					// The browser waits 2 s before it reconnects.
					made.write(`retry: 2000\n: open after ${after}\n\n`);
					add(made);
				},
				cancel() {
					if (client !== null) remove(client);
				},
			});
			request.signal.addEventListener("abort", () => {
				client?.close();
			});
			return new Response(body, {
				headers: {
					"content-type": "text/event-stream; charset=utf-8",
					"cache-control": "no-cache, no-transform",
					"x-accel-buffering": "no",
				},
			});
		},

		async close() {
			for (const client of [...clients]) client.close();
			await polling;
		},
	};
}
