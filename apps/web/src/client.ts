import { contract, STARTED_BY_HEADER } from "@exporter/contract";
import { createORPCClient, ORPCError } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { OpenAPILink } from "@orpc/openapi-client/fetch";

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

/**
 * Reads the API's one error shape, `{ code, status, message }`, out of a
 * response body. `null` when the body has another shape.
 */
export function parseErrorBody(text: string): ErrorBody | null {
	try {
		const body: unknown = JSON.parse(text);
		return isErrorBody(body) ? body : null;
	} catch {
		return null;
	}
}

const link = new OpenAPILink(contract, {
	url: `${location.origin}/api`,
	headers: { [STARTED_BY_HEADER]: "page" },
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

/** The typed client, made from the contract. */
export const client: ContractRouterClient<typeof contract> =
	createORPCClient(link);

/**
 * Calls the procedure at `path` (e.g. `["searches", "list"]`) by name, so
 * the page needs nothing written per operation.
 */
export function callByPath(path: string[], input: unknown): Promise<unknown> {
	let node: unknown = client;
	for (const key of path) {
		node = (node as Record<string, unknown>)[key];
	}
	return (node as (input: unknown) => Promise<unknown>)(input);
}

/** The API's `{ code, status, message }` from a failed call, or `null`. */
export function errorBodyOf(
	error: unknown,
): { code: string; status: number; message: string } | null {
	return error instanceof ORPCError
		? { code: error.code, status: error.status, message: error.message }
		: null;
}

/** A failure as one line: the API's code and message when it sent them. */
export function describeError(error: unknown): string {
	if (error instanceof ORPCError) {
		return `${error.code} (${error.status}): ${error.message}`;
	}
	return error instanceof Error ? error.message : String(error);
}

/** Why the budget check refused a costly call. */
export const REFUSALS = [
	"no_ceiling",
	"over_ceiling",
	"already_running",
] as const;
export type Refusal = (typeof REFUSALS)[number];

/** A failed call, ready to show: the API's code and message, and a refusal reason when there is one. */
export type Failure = {
	code: string;
	status: number | null;
	message: string;
	refusal: Refusal | null;
	/** The API error's own `data`, when it is an API error that carries some. */
	data?: unknown;
};

function refusalOf(...texts: unknown[]): Refusal | null {
	for (const text of texts) {
		if (typeof text !== "string") {
			continue;
		}
		const found = REFUSALS.find((reason) => text.includes(reason));
		if (found !== undefined) {
			return found;
		}
	}
	return null;
}

/**
 * A failed call as `{ code, status, message }`. A refusal reason is read
 * from the error's `data.reason`, the code or the message, whichever has it.
 */
export function failureOf(error: unknown): Failure {
	if (error instanceof ORPCError) {
		const data: unknown = error.data;
		const reason =
			typeof data === "object" && data !== null && "reason" in data
				? (data as { reason: unknown }).reason
				: undefined;
		// A validation failure names each problem in `data.issues`.
		const issues =
			typeof data === "object" && data !== null && "issues" in data
				? (data as { issues: unknown }).issues
				: undefined;
		const details = Array.isArray(issues)
			? issues
					.map((i: { message?: unknown }) => i?.message)
					.filter((m): m is string => typeof m === "string")
			: [];
		return {
			code: error.code,
			status: error.status,
			message:
				details.length > 0
					? `${error.message}: ${details.join("; ")}`
					: error.message,
			refusal: refusalOf(reason, error.code, error.message),
			...(error.data === undefined ? {} : { data: error.data }),
		};
	}
	return {
		code: "CLIENT_ERROR",
		status: null,
		message: error instanceof Error ? error.message : String(error),
		refusal: null,
	};
}

/**
 * The ID of the company a CONFLICT answer points at (`data.existingId`), or
 * `null` when the failure is another one.
 */
export function existingCompanyId(failure: Failure): number | null {
	if (failure.code !== "CONFLICT") {
		return null;
	}
	const data = failure.data;
	if (typeof data !== "object" || data === null || !("existingId" in data)) {
		return null;
	}
	const id = (data as { existingId: unknown }).existingId;
	return typeof id === "number" && Number.isInteger(id) && id > 0 ? id : null;
}
