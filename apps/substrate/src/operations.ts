// The app's operations as a sandboxed agent reaches them (S73): the host
// checks a call against the chat's tools, then calls the API over HTTP as
// the caller `agent`, through `appFetch`, the one function allowed to reach
// the app's own API. The API refuses attended operations to `agent` a second
// time, so the AI rules (S40, S18) hold as they do for the local runner.
//
// The OpenAPI client is a small copy of the worker's (apps/worker/src/
// activities/agent.ts): two apps cannot share code, and moving it into a
// package would put a network client in a package. Keep the two alike.

import { cutPart } from "@exporter/agents/chat-rules";
import { operationToolName, resolveTool } from "@exporter/agents/loop";
import {
	contract,
	operationsByName,
	operationTool,
	STARTED_BY_HEADER,
} from "@exporter/contract";
import { appFetch, type FetchLike } from "@exporter/sources";
import { createORPCClient, ORPCError } from "@orpc/client";
import { OpenAPILink } from "@orpc/openapi-client/fetch";

/** How long one operation call may take, the answer included. */
const CALL_TIMEOUT_MS = 60_000;

const KNOWN = operationsByName(contract);

/** An answer to a sandbox's request, as the harness reads it. */
export type Answer = { ok: boolean; text: string };

/** An MCP tool as `tools.json` lists it. */
export type McpTool = {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
};

/**
 * Why an operation may not be called by an agent, or undefined: it does not
 * exist, only a person may call it, or it is one of `agents.*`. The same text
 * the local runner gives (`agentCallOperation`).
 */
export function refusalOf(operation: string): string | undefined {
	const known = KNOWN.get(operation);
	if (
		known === undefined ||
		known.attendedOnly ||
		operation.startsWith("agents.")
	) {
		return `${operation} is not an operation an agent may call`;
	}
	return undefined;
}

/**
 * The MCP tools of a chat's operations, for `tools.json`: each operation the
 * chat may call, by its model-facing name, with its summary and input schema.
 * One that is refused (`refusalOf`) is left out.
 */
export function operationTools(tools: readonly string[]): McpTool[] {
	return tools.flatMap((operation) => {
		const tool =
			refusalOf(operation) === undefined
				? operationTool(contract, operation)
				: undefined;
		return tool === undefined
			? []
			: [{ name: operationToolName(operation), ...tool }];
	});
}

type ErrorBody = {
	code: string;
	status?: unknown;
	message: string;
	data?: unknown;
};

function isErrorBody(body: unknown): body is ErrorBody {
	return (
		typeof body === "object" &&
		body !== null &&
		typeof (body as ErrorBody).code === "string" &&
		typeof (body as ErrorBody).message === "string"
	);
}

/** An API error as the model reads it: the message and any input issues. */
function apiErrorText(error: ORPCError<string, unknown>): string {
	const lines = [`${error.code}: ${error.message}`];
	const data = error.data as { issues?: unknown } | undefined;
	if (Array.isArray(data?.issues)) {
		for (const issue of data.issues) {
			const { path, message } = issue as { path?: unknown; message?: unknown };
			const where = Array.isArray(path) ? path.join(".") : "";
			lines.push(`  ${where === "" ? "" : `${where}: `}${String(message)}`);
		}
	}
	return lines.join("\n");
}

export type OperationCaller = (
	/** The chat's tools, fixed when it was created. */
	allowed: readonly string[],
	tool: string,
	input: unknown,
) => Promise<Answer>;

/**
 * Calls the operation a tool name stands for, as `agent`. Refused without a
 * request: a tool the chat does not list (a blank chat lists none), and an
 * operation an agent may not call whatever the chat lists.
 */
export function createOperationCaller(options: {
	apiUrl: string;
	/** Replaces the network in tests; `appFetch`'s refusals still apply. */
	fetch?: FetchLike;
}): OperationCaller {
	const link = new OpenAPILink(contract, {
		url: `${options.apiUrl}/api`,
		headers: { [STARTED_BY_HEADER]: "agent" },
		fetch: async (request, init) =>
			appFetch(
				request.url,
				{
					...init,
					method: request.method,
					headers: request.headers,
					body:
						request.method === "GET" || request.method === "HEAD"
							? undefined
							: await request.text(),
					signal: AbortSignal.any([
						request.signal,
						AbortSignal.timeout(CALL_TIMEOUT_MS),
					]),
				},
				{ fetch: options.fetch },
			),
		// The API sends every error as `{ code, status, message }`.
		customErrorResponseBodyDecoder: (body, response) =>
			isErrorBody(body)
				? new ORPCError(body.code, {
						status:
							typeof body.status === "number" && body.status >= 400
								? body.status
								: response.status,
						message: body.message,
						data: body.data,
					})
				: null,
	});
	const client = createORPCClient(link);

	return async (allowed, tool, input) => {
		const target = resolveTool(tool, { tools: allowed, agents: [] });
		if (target?.kind !== "operation") {
			return {
				ok: false,
				text: `${tool} is not a tool of this agent: it may call only the operations its file lists`,
			};
		}
		const refused = refusalOf(target.operation);
		if (refused !== undefined) return { ok: false, text: refused };
		try {
			let node: unknown = client;
			for (const key of target.operation.split(".")) {
				node = Reflect.get(node as object, key);
			}
			const output = await (node as (input: unknown) => Promise<unknown>)(
				input ?? {},
			);
			// Cut to what the request row keeps, so an answer written again
			// after a reconnect is the same text.
			return { ok: true, text: cutPart(JSON.stringify(output ?? {})) };
		} catch (error) {
			return {
				ok: false,
				text:
					error instanceof ORPCError
						? apiErrorText(error)
						: `the call to ${target.operation} failed: ${error instanceof Error ? error.message : String(error)}`,
			};
		}
	};
}
