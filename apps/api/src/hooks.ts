// The agents' webhook (S75, "Cron and webhook" in
// docs/designs/substrate-agents.md): `POST /hooks/agents/<name>` starts a
// sandbox chat of an agent file that has `webhook: true`, as `webhook`. It is
// outside `/api`, so it is not an operation: neither MCP nor the chat sees it.
//
// It needs `Authorization: Bearer <AGENT_WEBHOOK_TOKEN>`, compared in
// constant time; with no token set it answers 404 "webhooks are off". The
// API listens on 127.0.0.1, so only programs on this machine can call it; an
// outside service needs a tunnel Yuri sets up himself. Each agent takes at
// most 30 calls an hour, counted in this process's memory.
//
// Body: {"text": string (1 to 20,000 characters), "inputs"?: {name: value}}.
// Answers: 202 {chatId, url}, 400 (bad body or inputs), 401 (bad or missing
// token), 404 (unknown agent, no webhook, or off), 405, 409, 429 (rate or
// room) and 503 (the substrate is off or out of reach, with its sentence).
// The message's text reaches the agent wrapped as third-party data
// (`turnPrompt` in @exporter/agents).

import { createHash, timingSafeEqual } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { StartChat } from "./router/chats.ts";

export const HOOKS_PREFIX = "/hooks/agents/";
/** Calls one agent takes in an hour. */
export const WEBHOOK_CALLS_PER_HOUR = 30;
/** The longest text a webhook may send. */
export const WEBHOOK_TEXT_MAX = 20_000;
/** The largest body read; the rest is refused unread. */
const BODY_MAX = 64 * 1024;
const HOUR_MS = 60 * 60 * 1000;

export type HooksDeps = {
	/** `AGENT_WEBHOOK_TOKEN`; null: webhooks are off. */
	token: string | null;
	startChat: StartChat;
	/** `APP_URL`, for the link in the answer. */
	appUrl: string;
	/** The clock, in milliseconds. */
	clock?: () => number;
};

function answer(status: number, body: Record<string, unknown>): Response {
	return Response.json(body, { status });
}

/** The two values are equal, compared in constant time whatever their lengths. */
function sameSecret(given: string, expected: string): boolean {
	const digest = (value: string) => createHash("sha256").update(value).digest();
	return timingSafeEqual(digest(given), digest(expected));
}

/** The HTTP status of a refusal from `startChat`. */
const STATUS: Record<string, number> = {
	BAD_REQUEST: 400,
	FORBIDDEN: 403,
	NOT_FOUND: 404,
	CONFLICT: 409,
	TOO_MANY_REQUESTS: 429,
	PRECONDITION_FAILED: 503,
	SERVICE_UNAVAILABLE: 503,
};

type Body = { text: string; inputs: { name: string; value: string }[] };

/** The body as the chat takes it, or what is wrong with it. */
function readBody(raw: unknown): Body | string {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return 'the body must be a JSON object: {"text": "...", "inputs": {...}}';
	}
	const { text, inputs, ...rest } = raw as Record<string, unknown>;
	const extra = Object.keys(rest);
	if (extra.length > 0) return `unknown field "${extra[0]}"`;
	if (typeof text !== "string" || text.trim() === "") {
		return '"text" must be a text of 1 to 20,000 characters';
	}
	if (text.length > WEBHOOK_TEXT_MAX) {
		return `"text" is ${text.length} characters, over ${WEBHOOK_TEXT_MAX}`;
	}
	if (inputs === undefined) return { text, inputs: [] };
	if (typeof inputs !== "object" || inputs === null || Array.isArray(inputs)) {
		return '"inputs" must be an object of name: value';
	}
	const pairs: { name: string; value: string }[] = [];
	for (const [name, value] of Object.entries(inputs)) {
		if (
			typeof value !== "string" &&
			typeof value !== "number" &&
			typeof value !== "boolean"
		) {
			return `input "${name}" must be a text, a number or yes/no`;
		}
		pairs.push({ name, value: String(value) });
	}
	return { text, inputs: pairs };
}

export function createHooks(deps: HooksDeps) {
	const clock = deps.clock ?? Date.now;
	/** The times of the calls each agent took in the last hour. */
	const calls = new Map<string, number[]>();

	function overRate(agent: string): boolean {
		const now = clock();
		const recent = (calls.get(agent) ?? []).filter((t) => now - t < HOUR_MS);
		if (recent.length >= WEBHOOK_CALLS_PER_HOUR) {
			calls.set(agent, recent);
			return true;
		}
		recent.push(now);
		calls.set(agent, recent);
		return false;
	}

	return {
		async handle(request: Request): Promise<Response> {
			if (deps.token === null) {
				return answer(404, {
					message: "webhooks are off (AGENT_WEBHOOK_TOKEN is not set)",
				});
			}
			if (request.method !== "POST") {
				return answer(405, { message: "a webhook takes POST only" });
			}
			const auth = request.headers.get("authorization") ?? "";
			const given = /^Bearer (.+)$/.exec(auth)?.[1] ?? "";
			if (given === "" || !sameSecret(given, deps.token)) {
				return answer(401, {
					message:
						"a webhook needs Authorization: Bearer <AGENT_WEBHOOK_TOKEN>",
				});
			}
			const name = decodeURIComponent(
				new URL(request.url).pathname.slice(HOOKS_PREFIX.length),
			);
			if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) {
				return answer(404, { message: `No agent named "${name}"` });
			}
			const declared = Number(request.headers.get("content-length") ?? "");
			if (Number.isFinite(declared) && declared > BODY_MAX) {
				return answer(400, { message: `the body is over ${BODY_MAX} bytes` });
			}
			const text = await request.text();
			if (text.length > BODY_MAX) {
				return answer(400, { message: `the body is over ${BODY_MAX} bytes` });
			}
			let raw: unknown;
			try {
				raw = JSON.parse(text);
			} catch {
				return answer(400, { message: "the body is not JSON" });
			}
			const body = readBody(raw);
			if (typeof body === "string") return answer(400, { message: body });
			if (overRate(name)) {
				return answer(429, {
					message: `Refused: agent "${name}" took ${WEBHOOK_CALLS_PER_HOUR} webhook calls in the last hour, the most`,
					reason: "rate",
				});
			}
			try {
				const chat = await deps.startChat(
					"hooks.agents",
					{ agent: name, text: body.text, inputs: body.inputs },
					"webhook",
				);
				return answer(202, {
					chatId: chat.id,
					url: `${deps.appUrl}/#agents/${chat.id}`,
				});
			} catch (error) {
				if (!(error instanceof ORPCError)) throw error;
				const reason = (error.data as { reason?: unknown } | undefined)?.reason;
				return answer(STATUS[error.code] ?? 500, {
					message: error.message,
					...(typeof reason === "string" ? { reason } : {}),
				});
			}
		},
	};
}
