import { ORPCError } from "@orpc/server";

/** The oRPC error codes the API's own responses use. */
export type ErrorCode =
	| "BAD_REQUEST"
	| "FORBIDDEN"
	| "NOT_FOUND"
	| "METHOD_NOT_SUPPORTED"
	| "PAYLOAD_TOO_LARGE"
	| "INTERNAL_SERVER_ERROR"
	| "SERVICE_UNAVAILABLE";

/**
 * An error response outside oRPC (Host and Origin refusals, unknown routes,
 * the chat route, crashes) in the shape oRPC gives its own errors:
 * `{ code, status, message }`. One shape, so a client reads every failure
 * the same way. The status comes from oRPC's table for the code.
 */
export function errorResponse(code: ErrorCode, message: string): Response {
	const { status } = new ORPCError(code);
	return Response.json({ code, status, message }, { status });
}
