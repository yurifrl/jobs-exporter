// The access rule: this is the only module in `packages/sources` and
// `apps/worker` that may open an HTTP connection (biome.json and
// access-rule.test.ts enforce it).
//
// `providerFetch` sends to a job-data provider (Bright Data or Apify).
// `feedFetch` sends a GET to a public job-board feed, directly from this
// machine (D57). LinkedIn is reached only through a provider: `feedFetch`
// refuses every LinkedIn host, and no LinkedIn host can be on either list.

export type FetchLike = (
	input: string | URL,
	init?: RequestInit,
) => Promise<Response>;

/** Thrown before any connection is opened. */
export class AccessRefusedError extends Error {
	override name = "AccessRefusedError";
}

/**
 * Hosts of job-data providers. Exact host names; a subdomain is a different
 * host. To add a provider, add its API host here.
 */
export const PROVIDER_HOSTS: ReadonlySet<string> = new Set([
	"api.brightdata.com",
	"api.apify.com",
]);

/**
 * Hosts of public job-board feeds, fetched directly (D57): the five remote
 * job boards, and the public job-board APIs of Greenhouse, Lever and Ashby.
 * Exact host names.
 */
export const FEED_HOSTS: ReadonlySet<string> = new Set([
	"himalayas.app",
	"remotive.com",
	"remoteok.com",
	"weworkremotely.com",
	"jobicy.com",
	"boards-api.greenhouse.io",
	"api.lever.co",
	"api.eu.lever.co",
	"api.ashbyhq.com",
]);

/**
 * Whether a host is LinkedIn's: `linkedin.com`, any subdomain of it, or the
 * `lnkd.in` short links. LinkedIn is never contacted from this machine.
 */
export function isLinkedInHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/\.$/, "");
	return (
		host === "linkedin.com" ||
		host.endsWith(".linkedin.com") ||
		host === "lnkd.in" ||
		host.endsWith(".lnkd.in")
	);
}

for (const host of [...PROVIDER_HOSTS, ...FEED_HOSTS]) {
	if (isLinkedInHost(host)) {
		throw new Error(`http.ts: ${host} is LinkedIn and cannot be on a list`);
	}
}

function parseTarget(input: string | URL, what: string): URL {
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		throw new AccessRefusedError(`${what}: not a valid address`);
	}
	if (url.protocol !== "https:") {
		throw new AccessRefusedError(
			`${what}: only https is allowed, got ${url.protocol}//${url.hostname}`,
		);
	}
	if (url.username !== "" || url.password !== "") {
		throw new AccessRefusedError(
			`${what}: an address with credentials is refused (${url.hostname})`,
		);
	}
	if (url.port !== "") {
		throw new AccessRefusedError(
			`${what}: a non-default port is refused (${url.host})`,
		);
	}
	return url;
}

function refuseRedirect(what: string, url: URL, response: Response): void {
	if (
		response.type === "opaqueredirect" ||
		(response.status >= 300 && response.status < 400)
	) {
		throw new AccessRefusedError(
			`${what}: ${url.hostname} answered with a redirect (HTTP ${response.status}), which is not followed`,
		);
	}
}

/**
 * Sends a request to a job-data provider. Refuses any host that is not on
 * `PROVIDER_HOSTS`. A redirect is never followed, because it could lead to a
 * host outside the list.
 */
export async function providerFetch(
	input: string | URL,
	init: RequestInit = {},
	options: { fetch?: FetchLike } = {},
): Promise<Response> {
	const url = parseTarget(input, "providerFetch");
	if (!PROVIDER_HOSTS.has(url.hostname)) {
		throw new AccessRefusedError(
			`providerFetch: ${url.hostname} is not on the provider allow-list`,
		);
	}
	const send = options.fetch ?? globalThis.fetch;
	const response = await send(url, { ...init, redirect: "manual" });
	refuseRedirect("providerFetch", url, response);
	return response;
}

/** The largest feed response read into memory. */
export const MAX_FEED_BYTES = 25 * 1024 * 1024;
/** How long one feed request may take, body included. */
export const FEED_TIMEOUT_MS = 60_000;
/** Generic; says nothing about who runs the app. */
export const FEED_USER_AGENT = "exporter-feed-reader/1";

/** Reads the body, failing once it is over `MAX_FEED_BYTES`. */
async function readCapped(url: URL, response: Response): Promise<Uint8Array> {
	const declared = Number(response.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > MAX_FEED_BYTES) {
		await response.body?.cancel();
		throw new Error(
			`feedFetch: the answer from ${url.hostname} is over ${MAX_FEED_BYTES} bytes`,
		);
	}
	if (response.body === null) return new Uint8Array();
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_FEED_BYTES) {
			await reader.cancel();
			throw new Error(
				`feedFetch: the answer from ${url.hostname} is over ${MAX_FEED_BYTES} bytes`,
			);
		}
		chunks.push(value);
	}
	const body = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return body;
}

/**
 * Sends one GET to a public job-board feed, directly (D57). Refuses any
 * LinkedIn host, any host not on `FEED_HOSTS`, anything but https, and
 * anything but GET. Never follows a redirect. Sends a generic User-Agent,
 * gives up after `FEED_TIMEOUT_MS`, and reads at most `MAX_FEED_BYTES`.
 *
 * Uses the global fetch, on Bun and on Node. `options.fetch` replaces the
 * network in tests; the refusals still apply.
 */
export async function feedFetch(
	input: string | URL,
	init: RequestInit = {},
	options: { fetch?: FetchLike } = {},
): Promise<Response> {
	const url = parseTarget(input, "feedFetch");
	if (isLinkedInHost(url.hostname)) {
		throw new AccessRefusedError(
			`feedFetch: ${url.hostname} is LinkedIn, which is reached only through a provider`,
		);
	}
	if (!FEED_HOSTS.has(url.hostname)) {
		throw new AccessRefusedError(
			`feedFetch: ${url.hostname} is not on the feed allow-list`,
		);
	}
	const method = (init.method ?? "GET").toUpperCase();
	if (method !== "GET") {
		throw new AccessRefusedError(
			`feedFetch: only GET is sent to a feed, got ${method}`,
		);
	}
	if (init.body !== undefined && init.body !== null) {
		throw new AccessRefusedError("feedFetch: a feed request has no body");
	}
	const headers = new Headers(init.headers);
	headers.set("user-agent", FEED_USER_AGENT);
	const timeout = AbortSignal.timeout(FEED_TIMEOUT_MS);
	const signal = init.signal
		? AbortSignal.any([init.signal, timeout])
		: timeout;
	const send = options.fetch ?? globalThis.fetch;
	const response = await send(url, {
		...init,
		method: "GET",
		headers,
		signal,
		redirect: "manual",
	});
	refuseRedirect("feedFetch", url, response);
	const status = response.status;
	const nullBody = status === 204 || status === 205 || status === 304;
	const body = await readCapped(url, response);
	// The body is already decoded and read in full.
	const responseHeaders = new Headers(response.headers);
	responseHeaders.delete("content-encoding");
	responseHeaders.delete("content-length");
	return new Response(nullBody ? null : body, {
		status,
		statusText: response.statusText,
		headers: responseHeaders,
	});
}

/**
 * Hosts of the app's own API: the loopback addresses, and `api`, the API's
 * service name in compose. Never a job site.
 */
export const APP_HOSTS: ReadonlySet<string> = new Set([
	"127.0.0.1",
	"localhost",
	"[::1]",
	"api",
]);

/**
 * Sends a request to the app's own API, under `/api/` (the worker's
 * scheduled runs ask it to start a run). Refuses any host not on
 * `APP_HOSTS` and any other path. Never follows a redirect.
 */
export async function appFetch(
	input: string | URL,
	init: RequestInit = {},
	options: { fetch?: FetchLike } = {},
): Promise<Response> {
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		throw new AccessRefusedError("appFetch: not a valid address");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new AccessRefusedError(
			`appFetch: only http and https are allowed, got ${url.protocol}`,
		);
	}
	if (!APP_HOSTS.has(url.hostname) || url.username !== "") {
		throw new AccessRefusedError(
			`appFetch: ${url.hostname} is not the app's own API`,
		);
	}
	if (!url.pathname.startsWith("/api/")) {
		throw new AccessRefusedError(
			`appFetch: only the API's /api/ routes, got ${url.pathname}`,
		);
	}
	const send = options.fetch ?? globalThis.fetch;
	const response = await send(url, { ...init, redirect: "manual" });
	refuseRedirect("appFetch", url, response);
	return response;
}
