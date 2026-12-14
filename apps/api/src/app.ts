import { contract } from "@exporter/contract";
import { OpenAPIGenerator } from "@orpc/openapi";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import type { AnyRouter } from "@orpc/server";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import type { LanguageModel } from "ai";
import {
	AGENT_STREAM_PATH,
	type AgentStreamOptions,
	createAgentStream,
} from "./agentStream.ts";
import { chatStatus, handleChat, type ToolCallLog } from "./chat.ts";
import { errorResponse } from "./errors.ts";
import { createHooks, HOOKS_PREFIX } from "./hooks.ts";
import { handleMcp } from "./mcp.ts";
import { checkOrigin } from "./origin.ts";
import { createChatStarter } from "./router/chats.ts";
import {
	type ApiContext,
	chatsDeps,
	createRouter,
	listImplemented,
	type RouterDeps,
} from "./router/index.ts";
import { startedByFromHeaders } from "./startedBy.ts";
import { createStaticHandler } from "./static.ts";

/** oRPC's routes live under this prefix. */
export const API_PREFIX = "/api";
/** `GET`: the OpenAPI file, generated from the contract. */
export const OPENAPI_PATH = "/api/openapi.json";
/** `POST`: the chat route. */
export const CHAT_PATH = "/chat";
/** `GET`: whether the chat is configured. */
export const CHAT_STATUS_PATH = "/chat/status";
/** `POST`: the MCP endpoint (stateless streamable HTTP). */
export const MCP_PATH = "/mcp";

export type AppOptions = RouterDeps & {
	/** The `host:port` values that are the app itself. See origin.ts. */
	allowedHosts: ReadonlySet<string>;
	/** The `host:port` values accepted from programs only. See origin.ts. */
	serverHosts?: ReadonlySet<string>;
	/** The chat's model. Default: Anthropic, from the environment. */
	chatModel?: () => LanguageModel;
	/** Where chat tool calls are logged. Default: the console. */
	chatLog?: (entry: ToolCallLog) => void;
	/**
	 * The built web page's folder (see static.ts). Without it, paths outside
	 * the API's own routes are 404.
	 */
	staticDir?: string;
	/** The chat stream's timings (agentStream.ts); tests shorten them. */
	agentStream?: Omit<AgentStreamOptions, "db">;
};

export type App = {
	fetch: (request: Request) => Promise<Response>;
	/** Ends the open streams to the page (the server is stopping). */
	close: () => Promise<void>;
};

/**
 * The HTTP adapter for the router: one route per procedure under `/api`.
 * Resolves to `undefined` when no route matches.
 */
export function createApiHandler(router: AnyRouter) {
	const handler = new OpenAPIHandler<ApiContext>(router);
	return async (request: Request): Promise<Response | undefined> => {
		const result = await handler.handle(request, {
			prefix: API_PREFIX,
			context: { startedBy: startedByFromHeaders(request.headers) },
		});
		return result.matched ? result.response : undefined;
	};
}

export function generateOpenApi() {
	return new OpenAPIGenerator({
		schemaConverters: [new ZodToJsonSchemaConverter()],
	}).generate(contract, {
		info: { title: "exporter API", version: "0.0.0" },
		servers: [{ url: API_PREFIX }],
	});
}

/**
 * The largest request body a study route takes. A page is at most 200
 * elements of short fields, far below this; the cap keeps a runaway caller
 * from making the server parse megabytes. The other routes (CV and YAML
 * imports among them) keep Bun's own limit.
 */
export const STUDY_BODY_MAX = 2 * 1024 * 1024;
const STUDY_PREFIX = `${API_PREFIX}/study/`;

/**
 * The request with its body read, or null when the body is over `max`
 * bytes. A Content-Length over the cap is refused unread; otherwise the body
 * is read only up to the cap, whatever the header claims.
 */
async function capBody(request: Request, max: number): Promise<Request | null> {
	const declared = Number(request.headers.get("content-length") ?? "");
	if (Number.isFinite(declared) && declared > max) return null;
	if (!request.body) return request;
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > max) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	return new Request(request, { body: Buffer.concat(chunks) });
}

function notFound(): Response {
	return errorResponse("NOT_FOUND", "No route here");
}

/**
 * The whole API as one `fetch` function, with everything outside it passed
 * in. `server.ts` gives it to `Bun.serve`; tests call it directly.
 */
export function createApp(options: AppOptions): App {
	const chats = chatsDeps(options);
	const router = createRouter(options, chats);
	// Agents' webhooks (S75): off unless AGENT_WEBHOOK_TOKEN is set.
	const hooks = createHooks({
		token: options.agents?.webhookToken ?? null,
		startChat: createChatStarter(chats),
		appUrl: options.apply?.appUrl ?? "http://127.0.0.1:4400",
	});
	const api = createApiHandler(router);
	// Built once; throws at start if the router misses a contract procedure.
	const procedures = listImplemented(router);
	let openApi: ReturnType<typeof generateOpenApi> | undefined;
	const agentStream = createAgentStream({
		db: options.db,
		...options.agentStream,
	});
	const page =
		options.staticDir === undefined
			? undefined
			: createStaticHandler(options.staticDir);

	async function route(request: Request): Promise<Response> {
		// First, for every route: is this request from the app itself?
		const check = checkOrigin(
			request.headers,
			options.allowedHosts,
			options.serverHosts,
		);
		if (!check.ok) {
			return errorResponse("FORBIDDEN", `Refused: ${check.reason}`);
		}

		const { pathname } = new URL(request.url);

		if (pathname === MCP_PATH) {
			return handleMcp(request, procedures);
		}
		if (pathname === CHAT_PATH) {
			return handleChat(request, {
				procedures,
				model: options.chatModel,
				log: options.chatLog,
			});
		}
		if (pathname === AGENT_STREAM_PATH) {
			return agentStream.handle(request);
		}
		if (pathname.startsWith(HOOKS_PREFIX)) {
			return hooks.handle(request);
		}
		if (pathname === CHAT_STATUS_PATH && request.method === "GET") {
			return chatStatus({ model: options.chatModel });
		}
		if (pathname === OPENAPI_PATH) {
			if (request.method !== "GET") {
				return errorResponse(
					"METHOD_NOT_SUPPORTED",
					"The OpenAPI file accepts GET only",
				);
			}
			openApi ??= generateOpenApi();
			return Response.json(await openApi);
		}
		if (pathname.startsWith(STUDY_PREFIX)) {
			const capped = await capBody(request, STUDY_BODY_MAX);
			if (!capped) {
				return errorResponse(
					"PAYLOAD_TOO_LARGE",
					`Refused: a study request body is at most ${STUDY_BODY_MAX} bytes`,
				);
			}
			return (await api(capped)) ?? notFound();
		}
		if (pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`)) {
			return (await api(request)) ?? notFound();
		}
		return page ? page(request) : notFound();
	}

	return {
		close: () => agentStream.close(),
		async fetch(request) {
			try {
				return await route(request);
			} catch (error) {
				console.error("Unhandled error:", error);
				return errorResponse("INTERNAL_SERVER_ERROR", "Internal server error");
			}
		},
	};
}
