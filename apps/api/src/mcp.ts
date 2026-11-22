import { effectOf, type OperationMeta } from "@exporter/contract";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { call } from "@orpc/server";
import * as z from "zod";
import { errorResponse } from "./errors.ts";
import type { ApiContext, ImplementedProcedure } from "./router/index.ts";

export const MCP_SERVER_NAME = "exporter";
export const MCP_SERVER_VERSION = "0.0.0";

const context: ApiContext = { startedBy: "mcp" };

/**
 * An MCP server with one tool per contract procedure, except `attendedOnly`
 * ones (only a person may call them), registered by hand
 * with the official SDK (`@orpc/mcp` only exists for oRPC 2.0 beta; see
 * docs/notes/m1-library-notes.md).
 */
export function createMcpServer(procedures: ImplementedProcedure[]): McpServer {
	const server = new McpServer({
		name: MCP_SERVER_NAME,
		version: MCP_SERVER_VERSION,
	});

	for (const {
		name,
		path,
		toolName,
		procedure,
		implementation,
	} of procedures) {
		const { inputSchema, outputSchema, route } = procedure["~orpc"];
		const meta: OperationMeta = procedure["~orpc"].meta;
		if (meta.attendedOnly === true) continue;
		if (!(inputSchema instanceof z.ZodObject)) {
			throw new Error(
				`The contract procedure "${name}" needs a Zod object as its input to be an MCP tool`,
			);
		}
		// MCP's structured result must be an object. Any other output shape is
		// returned as JSON text only.
		const structured = outputSchema instanceof z.ZodObject;

		server.registerTool(
			toolName,
			{
				description: route.summary ?? name,
				inputSchema,
				...(structured ? { outputSchema } : {}),
				annotations: { readOnlyHint: effectOf(procedure) === "read" },
			},
			async (input: unknown) => {
				// A thrown error becomes an MCP tool error with its message.
				const output: unknown = await call(implementation, input, {
					context,
					path,
				});
				return {
					content: [{ type: "text" as const, text: JSON.stringify(output) }],
					...(structured
						? { structuredContent: output as Record<string, unknown> }
						: {}),
				};
			},
		);
	}
	return server;
}

/**
 * Answers one MCP request at `/mcp`. Stateless: a new server and transport
 * per request, no session, a plain JSON response. `GET` (a server-to-client
 * stream) and `DELETE` (end a session) mean nothing without sessions, so
 * they get a 405, as in the SDK's stateless example.
 */
export async function handleMcp(
	request: Request,
	procedures: ImplementedProcedure[],
): Promise<Response> {
	if (request.method !== "POST") {
		return errorResponse(
			"METHOD_NOT_SUPPORTED",
			"The MCP endpoint accepts POST only",
		);
	}
	const server = createMcpServer(procedures);
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true,
	});
	try {
		await server.connect(transport);
		// In JSON mode the response is complete once this resolves.
		return await transport.handleRequest(request);
	} finally {
		// Closes the transport too.
		await server.close();
	}
}
