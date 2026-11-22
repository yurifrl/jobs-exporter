// Apify's HTTP API: start an actor run, poll it, download its dataset.
//
// Written from the public documentation read on 2026-11-21. NO REAL CALL HAS
// BEEN MADE: there is no Apify account yet (APIFY_TOKEN is not set). Correct
// this file from what the first recorded fixture shows.
//
// Pages relied on:
//   [R] https://docs.apify.com/api/v2/act-runs-post          (Run Actor)
//   [G] https://docs.apify.com/api/v2/actor-run-get          (Get run)
//   [I] https://docs.apify.com/api/v2/dataset-items-get      (Get dataset items)
//   [A] https://docs.apify.com/api/v2#authentication
//
// Auth [A]: header `Authorization: Bearer <token>` (the token may also go in a
// `token` query parameter; it is not put there, so it never sits in a URL).
//
// Run [R]: POST https://api.apify.com/v2/acts/{actorId}/runs
//   actorId: the actor's ID or `username~actor-name`.
//   body:    the actor's input, as JSON.
//   query:   maxItems  "the maximum number of dataset items that will be
//                      charged for pay-per-result Actors";
//            maxTotalChargeUsd "the maximum total cost of the run" (every
//                      pricing model); timeout (seconds); memory (MB).
//   201:     { data: { id, status, defaultDatasetId, ... } }
//   401:     { error: { type: "invalid-token", message } }
//
// Get run [G]: GET https://api.apify.com/v2/actor-runs/{runId}
//   200:     { data: { id, status, statusMessage?, defaultDatasetId, ... } },
//            status one of READY, RUNNING, SUCCEEDED, FAILED, TIMING-OUT,
//            TIMED-OUT, ABORTING, ABORTED.
//
// Dataset items [I]: GET https://api.apify.com/v2/datasets/{datasetId}/items
//   query:   format=json, clean=true (skip empty items and hidden fields),
//            offset, limit (pages are read until one comes back short).
//   200:     a JSON array of the items.
//
// The record limit: `maxItems` caps what a pay-per-result actor bills.
// Actors priced per event (most current LinkedIn and Wellfound actors) are
// capped by `maxTotalChargeUsd` instead, which needs a price; the plugins send
// the cap as `maxItems` and as the actor's own item limit input, and declare
// whether that is known to cap billing.
//
// Left unclear by the docs: whether a TIMED-OUT run's items are complete
// (they are kept: they are billed); whether the dataset download ever
// redirects (`providerFetch` refuses redirects).

import type { PollResult } from "../contract.ts";
import { type FetchLike, providerFetch } from "../http.ts";

const API = "https://api.apify.com/v2";

/** The environment variable holding the Apify API token. */
export const TOKEN_VARIABLE = "APIFY_TOKEN";

/** Every request, the body included, is abandoned after this long. */
const REQUEST_TIMEOUT_MS = 60_000;

/** The most of a provider's answer quoted in an error. */
const QUOTE_LIMIT = 500;

/** Items asked for per dataset page. */
export const PAGE_SIZE = 1000;

export type ApifyAuth = {
	/** The value of APIFY_TOKEN. Never logged, never in an error. */
	token: string;
	/** Replaces the real network in tests. */
	fetch?: FetchLike;
};

export type RunArgs = {
	/** The actor's ID or `username~actor-name`. */
	actorId: string;
	/** The actor's input, with its own field names. */
	input: Record<string, unknown>;
	/** The record cap, sent as `maxItems`. */
	maxItems: number;
};

export type RunRequest = {
	method: "POST";
	url: string;
	body: Record<string, unknown>;
};

export class ApifyError extends Error {
	override name = "ApifyError";
	/** The HTTP status, or 0 when there was no answer. */
	status: number;
	constructor(message: string, status: number) {
		super(message);
		this.status = status;
	}
}

function redact(text: string, token: string): string {
	return token === "" ? text : text.replaceAll(token, "[token removed]");
}

/** Redacts first, then cuts, so a token across the cut cannot leak in part. */
function quote(text: string, token: string): string {
	return redact(text, token).slice(0, QUOTE_LIMIT);
}

/** The run request, without the token. Makes no request. */
export function buildRunRequest(args: RunArgs): RunRequest {
	if (!/^[\w.-]+(~[\w.-]+)?$/.test(args.actorId)) {
		throw new ApifyError(`not an actor ID: ${args.actorId}`, 0);
	}
	if (!Number.isInteger(args.maxItems) || args.maxItems < 1) {
		throw new ApifyError("maxItems must be a whole number of 1 or more", 0);
	}
	const query = new URLSearchParams({ maxItems: String(args.maxItems) });
	return {
		method: "POST",
		url: `${API}/acts/${args.actorId}/runs?${query}`,
		body: args.input,
	};
}

async function send(
	what: string,
	url: string,
	init: RequestInit,
	auth: ApifyAuth,
): Promise<Response> {
	const headers = {
		...(init.headers as Record<string, string> | undefined),
		Authorization: `Bearer ${auth.token}`,
	};
	try {
		return await providerFetch(
			url,
			{ ...init, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
			auth.fetch ? { fetch: auth.fetch } : {},
		);
	} catch (error) {
		// The cause is dropped on purpose: it may hold the request headers.
		const detail = error instanceof Error ? error.message : String(error);
		throw new ApifyError(
			`Apify ${what}: no answer (${redact(detail, auth.token)})`,
			0,
		);
	}
}

async function failure(
	what: string,
	response: Response,
	auth: ApifyAuth,
): Promise<ApifyError> {
	let body = "";
	try {
		body = quote(await response.text(), auth.token);
	} catch {
		// The status alone is reported.
	}
	const detail = body === "" ? "" : `: ${body}`;
	return new ApifyError(
		`Apify ${what} failed with HTTP ${response.status}${detail}`,
		response.status,
	);
}

async function json(
	what: string,
	response: Response,
	auth: ApifyAuth,
): Promise<unknown> {
	const text = await response.text();
	try {
		return JSON.parse(text);
	} catch {
		throw new ApifyError(
			`Apify ${what}: the answer was not JSON: ${quote(text, auth.token)}`,
			response.status,
		);
	}
}

function field(value: unknown, name: string): unknown {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)[name]
		: undefined;
}

/** Starts an actor run and returns its run ID. Billed by the provider. */
export async function startRun(
	args: RunArgs,
	auth: ApifyAuth,
): Promise<string> {
	const request = buildRunRequest(args);
	const response = await send(
		"run",
		request.url,
		{
			method: request.method,
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(request.body),
		},
		auth,
	);
	if (response.status !== 201 && response.status !== 200) {
		throw await failure("run", response, auth);
	}
	const answer = await json("run", response, auth);
	const runId = field(field(answer, "data"), "id");
	if (typeof runId !== "string" || runId === "") {
		// The run may have started and be billed; the answer is the only trace.
		throw new ApifyError(
			`Apify run: the answer had no data.id: ${quote(JSON.stringify(answer), auth.token)}`,
			response.status,
		);
	}
	return runId;
}

/** Reads a run: its state and its dataset. Not billed. */
async function getRun(
	runId: string,
	auth: ApifyAuth,
): Promise<{ status: unknown; statusMessage: unknown; datasetId: unknown }> {
	const response = await send(
		"run status",
		`${API}/actor-runs/${encodeURIComponent(runId)}`,
		{ method: "GET" },
		auth,
	);
	if (response.status !== 200) {
		throw await failure("run status", response, auth);
	}
	const data = field(await json("run status", response, auth), "data");
	return {
		status: field(data, "status"),
		statusMessage: field(data, "statusMessage"),
		datasetId: field(data, "defaultDatasetId"),
	};
}

/** Asks for a run's status. Not billed. */
export async function pollRun(
	runId: string,
	auth: ApifyAuth,
): Promise<PollResult> {
	const run = await getRun(runId, auth);
	const message =
		typeof run.statusMessage === "string" && run.statusMessage !== ""
			? `: ${run.statusMessage}`
			: "";
	switch (run.status) {
		case "READY":
		case "RUNNING":
		case "TIMING-OUT":
		case "ABORTING":
			return { status: "running" };
		case "SUCCEEDED":
		// The items a timed-out run pushed are billed; they are downloaded.
		case "TIMED-OUT":
			return { status: "ready" };
		case "FAILED":
			return { status: "failed", reason: `the Apify run failed${message}` };
		case "ABORTED":
			return {
				status: "failed",
				reason: `the Apify run was aborted${message}`,
			};
		default:
			throw new ApifyError(
				`Apify run status: unknown status ${JSON.stringify(run.status)}`,
				200,
			);
	}
}

/**
 * Yields the items of a finished run's default dataset, a page at a time. Not
 * billed again; safe to repeat.
 */
export async function* downloadRun(
	runId: string,
	auth: ApifyAuth,
): AsyncGenerator<unknown, void, void> {
	const run = await getRun(runId, auth);
	if (typeof run.datasetId !== "string" || run.datasetId === "") {
		throw new ApifyError(`Apify run ${runId} has no default dataset`, 200);
	}
	for (let offset = 0; ; offset += PAGE_SIZE) {
		const query = new URLSearchParams({
			format: "json",
			clean: "true",
			offset: String(offset),
			limit: String(PAGE_SIZE),
		});
		const response = await send(
			"dataset download",
			`${API}/datasets/${encodeURIComponent(run.datasetId)}/items?${query}`,
			{ method: "GET" },
			auth,
		);
		if (response.status !== 200) {
			throw await failure("dataset download", response, auth);
		}
		const items = await json("dataset download", response, auth);
		if (!Array.isArray(items)) {
			throw new ApifyError(
				"Apify dataset download: expected a JSON array of items",
				response.status,
			);
		}
		yield* items;
		if (items.length < PAGE_SIZE) return;
	}
}

/** The token from the environment, or a clear error naming the plugin. */
export function apifyAuth(
	plugin: string,
	ctx: {
		env: Readonly<Record<string, string | undefined>>;
		fetch?: FetchLike;
	},
): ApifyAuth {
	const token = ctx.env[TOKEN_VARIABLE];
	if (token === undefined || token.trim() === "") {
		throw new Error(`${plugin}: ${TOKEN_VARIABLE} is not set`);
	}
	return ctx.fetch ? { token, fetch: ctx.fetch } : { token };
}
