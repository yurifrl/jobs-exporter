// Requests from a chat's sandbox (S73): `substrateWatch` keeps one
// `ax ssh <task> -- exporter-agent watch` per live chat and handles each
// request it lists. See "Requests from the sandbox" in
// docs/designs/substrate-agents.md.
//
// What holds here, whatever the sandbox writes:
// - The caller is the chat whose sandbox the request came from (the watch
//   this runs for), never anything the request says.
// - An operation is called only when the chat's tools list it, and never an
//   attended one or one of `agents.*` (operations.ts), as the caller `agent`.
// - A request is recorded in `agent_chat_requests` before it runs, keyed by
//   `(chat, request ID)`, so one listed again (a watcher reconnect, a host
//   restart) is never run twice: an answered one gets its answer again, and
//   an operation call left `handling` by a host that stopped is answered
//   with INTERRUPTED_TEXT.

import {
	answerRequest,
	getChat,
	type RequestKind,
	recordRequest,
	type StoredChat,
} from "@exporter/agents";
import { REQUEST_KINDS } from "@exporter/agents/chat-rules";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { Ax } from "./ax.ts";
import type { Answer, OperationCaller } from "./operations.ts";
import { agentCommand } from "./sandbox/setup.ts";

/** What an operation call left `handling` by a host that stopped is answered. */
export const INTERRUPTED_TEXT =
	"the app restarted while this call ran; it may or may not have been applied: read before you call it again";

/** How many times an answer is written back before the request is left to the next watcher. */
const RESPOND_TRIES = 3;

/** A request as `exporter-agent watch` prints it. */
export type SandboxRequest = { id: string; tool: string; arguments: unknown };

/** Handles a subagent tool (`agents_*`) for the chat that asked (slice 7). */
export type AgentToolHandler = (
	chat: StoredChat,
	kind: Exclude<RequestKind, "call">,
	request: SandboxRequest,
) => Promise<Answer>;

export type RequestDeps = {
	db: PostgresJsDatabase;
	ax: Ax;
	callOperation: OperationCaller;
	/** The `agents_*` tools; without it they are refused. */
	agentTool?: AgentToolHandler;
	/** Requests being handled in this process, by `<chat>:<request>`. */
	inFlight: Set<string>;
	now?: () => Date;
	log?: (line: string) => void;
	/** The pause before a dropped watcher is started again. */
	retryMs?: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The kind of a tool's request: a subagent tool by its name, else a call. */
export function kindOf(tool: string): RequestKind {
	return (REQUEST_KINDS as readonly string[]).includes(tool) && tool !== "call"
		? (tool as RequestKind)
		: "call";
}

/** A request line of `exporter-agent watch`, or null for anything else. */
export function parseRequest(line: string): SandboxRequest | null {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return null;
	}
	if (typeof value !== "object" || value === null) return null;
	const { type, id, tool, arguments: args } = value as Record<string, unknown>;
	if (type !== "request" || typeof id !== "string" || !UUID.test(id)) {
		return null;
	}
	if (typeof tool !== "string" || tool === "") return null;
	return { id, tool, arguments: args ?? {} };
}

/**
 * Handles one request of a chat: records it, runs it unless it ran before,
 * records the answer and writes it into the sandbox. A request already being
 * handled in this process is left alone.
 */
export async function handleRequest(
	deps: RequestDeps,
	chat: StoredChat,
	request: SandboxRequest,
): Promise<void> {
	const task = chat.taskName;
	if (task === null) return;
	const key = `${chat.id}:${request.id}`;
	if (deps.inFlight.has(key)) return;
	deps.inFlight.add(key);
	const now = deps.now ?? (() => new Date());
	const seen = Date.now();
	try {
		const kind = kindOf(request.tool);
		const { created, request: row } = await recordRequest(
			deps.db,
			{
				chatId: chat.id,
				requestId: request.id,
				kind,
				name: kind === "call" ? request.tool : null,
				request: JSON.stringify(request.arguments),
			},
			now(),
		);
		let answer: Answer;
		let ran = false;
		if (row.state === "answered") {
			answer = { ok: row.ok === true, text: row.answer ?? "" };
		} else {
			if (kind === "call") {
				answer = created
					? await deps.callOperation(
							chat.tools,
							request.tool,
							request.arguments,
						)
					: { ok: false, text: INTERRUPTED_TEXT };
			} else if (deps.agentTool === undefined) {
				answer = {
					ok: false,
					text: `${request.tool} is not a tool of this agent`,
				};
			} else {
				// Idempotent: a repeated start finds its child, a repeated send
				// its message.
				answer = await deps.agentTool(chat, kind, request);
			}
			ran = true;
			await answerRequest(deps.db, chat.id, request.id, answer, now());
		}
		const answeredMs = Date.now() - seen;
		// The watcher lists a request once per connection: an answer that
		// could not be written is tried again here (ax retries its transport
		// errors on its own besides), else only a new watcher brings it back.
		const respond = agentCommand(task, [
			"respond",
			request.id,
			Buffer.from(JSON.stringify(answer)).toString("base64"),
		]);
		for (let attempt = 1; ; attempt++) {
			try {
				await deps.ax.run(respond);
				break;
			} catch (error) {
				if (attempt >= RESPOND_TRIES) throw error;
				await new Promise((resolve) =>
					setTimeout(resolve, deps.retryMs ?? 2000),
				);
			}
		}
		deps.log?.(
			`substrate: chat ${chat.id} request ${request.id} ${request.tool}: ${ran ? (answer.ok ? "ok" : "refused or failed") : "answered before"} in ${answeredMs} ms, written back after ${Date.now() - seen} ms`,
		);
	} finally {
		deps.inFlight.delete(key);
	}
}

/** What the activity's context gives the watcher. */
export type WatchContext = {
	heartbeat: () => void;
	signal: AbortSignal;
};

/**
 * Follows a chat's request spool until cancelled: one `exporter-agent watch`
 * over `ax ssh`, started again 2 s after it drops. Each request is handled
 * on its own (a subagent call waits minutes); a request still being handled
 * when the watch is cancelled finishes on its own.
 */
export async function watchRequests(
	deps: RequestDeps,
	chatId: number,
	context: WatchContext,
): Promise<void> {
	const chat = await getChat(deps.db, chatId);
	if (chat === null || chat.taskName === null) return;
	const task = chat.taskName;
	const beat = setInterval(() => context.heartbeat(), 5000);
	context.heartbeat();
	try {
		while (!context.signal.aborted) {
			const ended = await deps.ax.stream(agentCommand(task, ["watch"]), {
				signal: context.signal,
				onLine(line) {
					const request = parseRequest(line.trim());
					if (request === null) return;
					handleRequest(deps, chat, request).catch((error: unknown) => {
						// Not answered: the next watcher lists it again.
						deps.log?.(
							`substrate: chat ${chat.id} request ${request.id} not answered: ${error instanceof Error ? error.message : String(error)}`,
						);
					});
				},
			});
			if (context.signal.aborted) break;
			deps.log?.(
				`substrate: chat ${chat.id} watcher ended (code ${ended.code}); starting it again`,
			);
			await new Promise((resolve) => setTimeout(resolve, deps.retryMs ?? 2000));
		}
	} finally {
		clearInterval(beat);
	}
	throw context.signal.reason;
}
