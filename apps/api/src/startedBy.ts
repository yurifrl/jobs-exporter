import { STARTED_BY_HEADER, type StartedBy } from "@exporter/contract";

/**
 * Who started an operation that arrived over HTTP under `/api`, read from
 * the `x-exporter-started-by` header the page, the CLI and the worker's
 * scheduled runs send.
 *
 * It is whatever the caller says, so it must never widen what is allowed.
 * `page` and `cli` are taken from a request; so is `schedule` (the worker's
 * scheduled runs call the API over HTTP), which is safe because it only
 * narrows what may run: the unattended rule refuses more for it, never less.
 * `chat` and `mcp` are set by the code that runs them. Anything else, or no
 * header, is recorded as `cli`.
 */
export function startedByFromHeaders(headers: Headers): StartedBy {
	const claimed = headers.get(STARTED_BY_HEADER)?.trim().toLowerCase();
	return claimed === "page" || claimed === "schedule" ? claimed : "cli";
}
