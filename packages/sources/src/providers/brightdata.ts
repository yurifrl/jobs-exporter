// Bright Data's dataset ("Scraper") HTTP API: trigger, poll, download.
//
// Written from the public documentation read on 2026-11-21 and checked live
// on 2026-11-22: trigger (with limit_per_input in the body and
// limit_multiple_results in the query, sent together), progress (starting,
// running, ready) and download with format=json (one JSON array, no redirect)
// all worked as written below. Snapshot IDs look like "sd_mwr8j8cu2qgq9392xe".
// Delivered records never exceeded the limit (caps 25 and 50). Not yet seen:
// a failed or empty snapshot, error records, 202/409 on download.
//
// Pages relied on:
//   [T] https://docs.brightdata.com/api-reference/web-scraper-api/asynchronous-requests
//   [P] https://docs.brightdata.com/api-reference/web-scraper-api/management-apis/monitor-progress
//   [D] https://docs.brightdata.com/api-reference/web-scraper-api/delivery-apis/download-snapshot
//   [A] https://docs.brightdata.com/products/scrapers/scrapers-library/async-requests.md
//   [F] https://docs.brightdata.com/products/scrapers/scrapers-library/faqs.md
//   [C] https://docs.brightdata.com/cli/commands
//
// Auth, all three calls [T][P][D]: header `Authorization: Bearer <API key>`.
//
// Trigger [T]: POST https://api.brightdata.com/datasets/v3/trigger
//   query: dataset_id (required); type=discover_new and discover_by=<method>
//          for a discovery scraper; include_errors (boolean); format;
//          limit_multiple_results (number, min 1, "Limit the total number of
//          results"); limit_per_input (also accepted here, body recommended).
//   body:  { "input": [ {...}, ... ], "limit_per_input": <integer >= 1 | null> }
//          Content-Type application/json.
//   200:   { "snapshot_id": "s_..." }
//   400:   JSON with `error` (validation_error, parse_error, ...); 401 and 404
//          are plain text; 429 "You have too many running jobs for this
//          dataset."; 500.
//
// Progress [P]: GET https://api.brightdata.com/datasets/v3/progress/{snapshot_id}
//   200:   { snapshot_id, dataset_id, status }, status one of
//          starting | running | ready | failed | canceled [P][A][F].
//          Seen live (2026-11-22) but not in the schema: "closing", between
//          running and ready. Other in-between states Bright Data uses in its
//          UI ("collecting", "digesting", "building") are treated the same:
//          still running. Any other unknown status is logged once and also
//          treated as running, so the poll loop keeps going until its
//          deadline instead of failing the run.
//          On `failed` the page mentions an `error_message` value (for example
//          "No data found in discovery", "Snapshot is empty"), though the field
//          is not in the response schema.
//
// Download [D]: GET https://api.brightdata.com/datasets/v3/snapshot/{snapshot_id}
//   query: format = json | ndjson | jsonl | csv. Without it the answer is
//          NDJSON; `json` gives one JSON array. Also compress, batch_size
//          (min 1000) and part, which are not used here.
//   200:   the records. 202: { status, message } "Snapshot is not ready yet".
//          400: "Snapshot is empty" or "Snapshot is expired". 404, 409
//          "Snapshot is not ready for download", 500.
//          A snapshot can be downloaded for 30 days after the job completes.
//
// The record limit, and what it caps:
//   [A] "When running a discovery collection, you can cap the number of
//       results returned per input." "With "limit_per_input": 10, each input
//       returns at most 10 records."
//   [F] Pricing is "Per delivered record." "Records that fail because the
//       input was incorrect are still billed".
//   [C] "--limit-per-input: discover_by_* only: max records per input
//       (default: 10). Every record is billed".
//   No page says in so many words that the limit caps BILLING. That it does is
//   an inference from "billed per delivered record" plus "at most N records
//   per input". Unknown until the first real call is checked against the
//   account's usage: whether error records count, and whether records the
//   scraper visited but did not deliver are billed.
//
// Date or time-range filter: the API itself has none. A dataset may take one
// as an input field (LinkedIn jobs has `time_range`); see the plugin.
//
// Left unclear by the docs:
//   * whether `limit_multiple_results` and `limit_per_input` may be sent
//     together (both are documented on [T]; neither page shows them combined);
//   * the default of `limit_per_input` when it is null over HTTP (the CLI
//     defaults to 10);
//   * when download answers 202 and when 409;
//   * the shape of error records inside a downloaded snapshot;
//   * whether the download ever redirects (`providerFetch` refuses redirects);
//   * the cancel endpoint: `canceled` is a status, but no page read here
//     documents how to cancel.

import type { PollResult } from "../contract.ts";
import { type FetchLike, providerFetch } from "../http.ts";

const API = "https://api.brightdata.com/datasets/v3";

/** Every request, the body included, is abandoned after this long. */
const REQUEST_TIMEOUT_MS = 60_000;

/** The most of a provider's answer quoted in an error. */
const QUOTE_LIMIT = 500;

export type BrightDataAuth = {
	/** The value of BRIGHTDATA_API_TOKEN. Never logged, never in an error. */
	token: string;
	/** Replaces the real network in tests. */
	fetch?: FetchLike;
};

export type TriggerArgs = {
	datasetId: string;
	/** A discovery method, for example `keyword`. Adds `type=discover_new`. */
	discoverBy?: string;
	/** One object per input, with the dataset's own field names. */
	input: readonly Record<string, unknown>[];
	/** Per-search record limit: `limit_per_input` in the body. Required. */
	limitPerInput: number;
	/** Limit over all inputs: `limit_multiple_results` in the query. */
	limitTotal?: number;
};

export type TriggerRequest = {
	method: "POST";
	url: string;
	body: { input: readonly Record<string, unknown>[]; limit_per_input: number };
};

export class BrightDataError extends Error {
	override name = "BrightDataError";
	/** The HTTP status, or 0 when there was no answer. */
	status: number;
	constructor(message: string, status: number) {
		super(message);
		this.status = status;
	}
}

function positiveInteger(value: number, name: string): number {
	if (!Number.isInteger(value) || value < 1) {
		throw new BrightDataError(`${name} must be a whole number of 1 or more`, 0);
	}
	return value;
}

function redact(text: string, token: string): string {
	return token === "" ? text : text.replaceAll(token, "[token removed]");
}

/** Redacts first, then cuts, so a token across the cut cannot leak in part. */
function quote(text: string, token: string): string {
	return redact(text, token).slice(0, QUOTE_LIMIT);
}

/** The trigger request, without the token. Makes no request. */
export function buildTriggerRequest(args: TriggerArgs): TriggerRequest {
	if (args.input.length === 0) {
		throw new BrightDataError("trigger needs at least one input", 0);
	}
	const query = new URLSearchParams({ dataset_id: args.datasetId });
	if (args.discoverBy !== undefined) {
		query.set("type", "discover_new");
		query.set("discover_by", args.discoverBy);
	}
	// Error records are delivered beside the results, so a run that bills
	// for them shows them.
	query.set("include_errors", "true");
	if (args.limitTotal !== undefined) {
		query.set(
			"limit_multiple_results",
			String(positiveInteger(args.limitTotal, "limitTotal")),
		);
	}
	return {
		method: "POST",
		url: `${API}/trigger?${query}`,
		body: {
			input: args.input,
			limit_per_input: positiveInteger(args.limitPerInput, "limitPerInput"),
		},
	};
}

async function send(
	what: string,
	url: string,
	init: RequestInit,
	auth: BrightDataAuth,
): Promise<Response> {
	// The token is checked once, by the plugin, before it reaches here.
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
		throw new BrightDataError(
			`Bright Data ${what}: no answer (${redact(detail, auth.token)})`,
			0,
		);
	}
}

async function failure(
	what: string,
	response: Response,
	auth: BrightDataAuth,
): Promise<BrightDataError> {
	let body = "";
	try {
		body = quote(await response.text(), auth.token);
	} catch {
		// The status alone is reported.
	}
	const detail = body === "" ? "" : `: ${body}`;
	return new BrightDataError(
		`Bright Data ${what} failed with HTTP ${response.status}${detail}`,
		response.status,
	);
}

async function json(
	what: string,
	response: Response,
	auth: BrightDataAuth,
): Promise<unknown> {
	const text = await response.text();
	try {
		return JSON.parse(text);
	} catch {
		throw new BrightDataError(
			`Bright Data ${what}: the answer was not JSON: ${quote(text, auth.token)}`,
			response.status,
		);
	}
}

function field(value: unknown, name: string): unknown {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)[name]
		: undefined;
}

/** Starts a collection and returns its snapshot ID. Billed by the provider. */
export async function trigger(
	args: TriggerArgs,
	auth: BrightDataAuth,
): Promise<string> {
	const request = buildTriggerRequest(args);
	const response = await send(
		"trigger",
		request.url,
		{
			method: request.method,
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(request.body),
		},
		auth,
	);
	if (response.status !== 200) throw await failure("trigger", response, auth);
	const answer = await json("trigger", response, auth);
	const snapshotId = field(answer, "snapshot_id");
	if (typeof snapshotId !== "string" || snapshotId === "") {
		// The run may have started and be billed; the answer is the only trace.
		throw new BrightDataError(
			`Bright Data trigger: the answer had no snapshot_id: ${quote(JSON.stringify(answer), auth.token)}`,
			response.status,
		);
	}
	return snapshotId;
}

/** Asks for a snapshot's status. Not billed. */
export async function poll(
	snapshotId: string,
	auth: BrightDataAuth,
): Promise<PollResult> {
	const response = await send(
		"progress",
		`${API}/progress/${encodeURIComponent(snapshotId)}`,
		{ method: "GET" },
		auth,
	);
	if (response.status !== 200) throw await failure("progress", response, auth);
	const answer = await json("progress", response, auth);
	const status = field(answer, "status");
	switch (status) {
		case "starting":
		case "running":
		case "closing":
		case "collecting":
		case "digesting":
		case "building":
			return { status: "running" };
		case "ready":
			return { status: "ready" };
		case "failed": {
			const message = field(answer, "error_message");
			return {
				status: "failed",
				reason:
					typeof message === "string" && message !== ""
						? message
						: "Bright Data reported the snapshot as failed, with no message",
			};
		}
		case "canceled":
			return { status: "failed", reason: "the snapshot was canceled" };
		default: {
			const shown = JSON.stringify(status);
			if (!warnedStatuses.has(shown)) {
				warnedStatuses.add(shown);
				console.warn(
					`Bright Data progress: unknown status ${shown}; treating it as still running`,
				);
			}
			return { status: "running" };
		}
	}
}

/** Unknown progress statuses already logged, so each is logged once. */
const warnedStatuses = new Set<string>();

/**
 * Yields the records of a ready snapshot. Not billed again; safe to repeat.
 * The whole answer is read into memory, which suits capped runs.
 */
export async function* download(
	snapshotId: string,
	auth: BrightDataAuth,
): AsyncGenerator<unknown, void, void> {
	const response = await send(
		"download",
		`${API}/snapshot/${encodeURIComponent(snapshotId)}?format=json`,
		{ method: "GET" },
		auth,
	);
	if (response.status === 202 || response.status === 409) {
		throw new BrightDataError(
			`Bright Data download: snapshot ${snapshotId} is not ready yet (HTTP ${response.status})`,
			response.status,
		);
	}
	if (response.status !== 200) {
		const error = await failure("download", response, auth);
		// Documented 400 message for a snapshot with no records.
		if (response.status === 400 && error.message.includes("Snapshot is empty"))
			return;
		throw error;
	}
	const records = await json("download", response, auth);
	if (!Array.isArray(records)) {
		throw new BrightDataError(
			"Bright Data download: expected a JSON array of records",
			response.status,
		);
	}
	yield* records;
}
