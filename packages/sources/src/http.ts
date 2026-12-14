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
	const host = hostname.toLowerCase().replace(/\.+$/, "");
	return (
		host === "linkedin.com" ||
		host.endsWith(".linkedin.com") ||
		host === "lnkd.in" ||
		host.endsWith(".lnkd.in")
	);
}

/**
 * Whether a page's host is not a public name: an IP address (v4 or v6, in any
 * spelling the URL parser has already turned into one), `localhost` in any
 * spelling (a trailing dot, a subdomain), a name with no dot (a service of the
 * compose network, such as `postgres` or `api`), or a `.local` or `.internal`
 * name. A browser service must never be pointed at such a host. Takes
 * `URL.hostname`, so an IPv6 address has its brackets.
 */
export function isNonPublicPageHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/\.+$/, "");
	return (
		host === "" ||
		hostname.includes("..") ||
		host.startsWith("[") ||
		/^[0-9.]+$/.test(host) ||
		host === "localhost" ||
		host.endsWith(".localhost") ||
		!host.includes(".") ||
		host.endsWith(".local") ||
		host.endsWith(".internal")
	);
}

/**
 * Hosts of FOSDEM's video archive (study video, ST4). Exact host names.
 */
export const FOSDEM_HOSTS: ReadonlySet<string> = new Set(["video.fosdem.org"]);
export const FOSDEM_USER_AGENT = "exporter-study-reader/1";
/** The largest subtitle file read into memory. */
export const MAX_VTT_BYTES = 2 * 1024 * 1024;
/** How long one FOSDEM request may take, body included. */
export const FOSDEM_TIMEOUT_MS = 30_000;

for (const host of [...PROVIDER_HOSTS, ...FEED_HOSTS, ...FOSDEM_HOSTS]) {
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
async function readCapped(
	url: URL,
	response: Response,
	what = "feedFetch",
	cap = MAX_FEED_BYTES,
): Promise<Uint8Array> {
	const declared = Number(response.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > cap) {
		await response.body?.cancel();
		throw new Error(
			`${what}: the answer from ${url.hostname} is over ${cap} bytes`,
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
		if (size > cap) {
			await reader.cancel();
			throw new Error(
				`${what}: the answer from ${url.hostname} is over ${cap} bytes`,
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

/** The API's stream of sandbox chat changes, outside `/api/` (read only). */
export const APP_STREAM_PATH = "/agents/stream";
/** The agents' webhook, outside `/api/` (`POST /hooks/agents/<name>`). */
export const APP_HOOKS_PREFIX = "/hooks/agents/";

/**
 * Sends a request to the app's own API, under `/api/` (the worker's
 * scheduled runs ask it to start a run), to its chat stream
 * (`/agents/stream`, which the substrate smoke check reads) or to an agent's
 * webhook (`/hooks/agents/<name>`, which `smoke webhook` calls). Refuses any
 * host not on `APP_HOSTS` and any other path. Never follows a redirect.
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
	if (
		!url.pathname.startsWith("/api/") &&
		url.pathname !== APP_STREAM_PATH &&
		!/^\/hooks\/agents\/[a-z0-9-]+$/.test(url.pathname)
	) {
		throw new AccessRefusedError(
			`appFetch: only the API's /api/ routes, ${APP_STREAM_PATH} and ${APP_HOOKS_PREFIX}<name>, got ${url.pathname}`,
		);
	}
	const send = options.fetch ?? globalThis.fetch;
	const response = await send(url, { ...init, redirect: "manual" });
	refuseRedirect("appFetch", url, response);
	return response;
}

/**
 * Hosts of Firecrawl Local (S41, S42): the loopback addresses, and `firecrawl`,
 * the service's name in compose. The address is a setting, but only these
 * hosts are accepted, so a mistyped or hostile setting cannot send the app's
 * requests elsewhere.
 */
export const FIRECRAWL_HOSTS: ReadonlySet<string> = new Set([
	"127.0.0.1",
	"localhost",
	"[::1]",
	"firecrawl",
]);

/** The one Firecrawl route the app uses. */
export const FIRECRAWL_SCRAPE_PATH = "/v2/scrape";
/** How long one Firecrawl scrape may take, body included. */
export const FIRECRAWL_TIMEOUT_MS = 90_000;

/**
 * Sends one scrape request to Firecrawl Local, which loads a job site's page
 * on its own and answers with the HTML (the submission manager's form reader).
 * Refuses any host not on `FIRECRAWL_HOSTS`, any other route, anything but
 * POST, a body that is not JSON with an http or https `url`, and a `url` that
 * is LinkedIn's (`linkedin.com`, `lnkd.in`, any subdomain), an IP address,
 * `localhost` or a name with no dot (see `isNonPublicPageHost`), or the app's
 * own or Firecrawl's: LinkedIn is reached only through a provider, and no
 * site is reached through Firecrawl to get around this rule. Never follows a
 * redirect, gives up after `FIRECRAWL_TIMEOUT_MS`, and reads at most
 * `MAX_FEED_BYTES`. A redirect that Firecrawl itself follows is outside what
 * this function can see: the caller reads `data.metadata.url` (the final
 * address) from the answer and drops the page when it is LinkedIn or not
 * public, and the firecrawl container resolves LinkedIn names to `0.0.0.0`
 * (`extra_hosts` in compose.yaml).
 */
export async function firecrawlFetch(
	input: string | URL,
	init: RequestInit = {},
	options: { fetch?: FetchLike } = {},
): Promise<Response> {
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		throw new AccessRefusedError("firecrawlFetch: not a valid address");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new AccessRefusedError(
			`firecrawlFetch: only http and https are allowed, got ${url.protocol}`,
		);
	}
	if (!FIRECRAWL_HOSTS.has(url.hostname) || url.username !== "") {
		throw new AccessRefusedError(
			`firecrawlFetch: ${url.hostname} is not Firecrawl Local`,
		);
	}
	if (url.pathname !== FIRECRAWL_SCRAPE_PATH || url.search !== "") {
		throw new AccessRefusedError(
			`firecrawlFetch: only ${FIRECRAWL_SCRAPE_PATH}, got ${url.pathname}`,
		);
	}
	const method = (init.method ?? "GET").toUpperCase();
	if (method !== "POST") {
		throw new AccessRefusedError(
			`firecrawlFetch: only POST is sent to Firecrawl, got ${method}`,
		);
	}
	let target: URL;
	try {
		if (typeof init.body !== "string") throw new Error("not a string");
		const body: unknown = JSON.parse(init.body);
		const page = (body as { url?: unknown } | null)?.url;
		if (typeof page !== "string") throw new Error("no url");
		target = new URL(page);
	} catch {
		throw new AccessRefusedError(
			"firecrawlFetch: the body must be JSON with the page's url",
		);
	}
	if (target.protocol !== "http:" && target.protocol !== "https:") {
		throw new AccessRefusedError(
			`firecrawlFetch: only http and https pages, got ${target.protocol}`,
		);
	}
	if (isLinkedInHost(target.hostname)) {
		throw new AccessRefusedError(
			`firecrawlFetch: ${target.hostname} is LinkedIn, which is reached only through a provider`,
		);
	}
	if (
		isNonPublicPageHost(target.hostname) ||
		FIRECRAWL_HOSTS.has(target.hostname) ||
		APP_HOSTS.has(target.hostname) ||
		target.username !== "" ||
		target.password !== ""
	) {
		throw new AccessRefusedError(
			`firecrawlFetch: ${target.hostname} is not a public job site`,
		);
	}
	const timeout = AbortSignal.timeout(FIRECRAWL_TIMEOUT_MS);
	const signal = init.signal
		? AbortSignal.any([init.signal, timeout])
		: timeout;
	const send = options.fetch ?? globalThis.fetch;
	const response = await send(url, { ...init, signal, redirect: "manual" });
	refuseRedirect("firecrawlFetch", url, response);
	const body = await readCapped(url, response, "firecrawlFetch");
	const headers = new Headers(response.headers);
	headers.delete("content-encoding");
	headers.delete("content-length");
	return new Response(body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

export type FosdemResponse = {
	status: number;
	location: string | null;
	body: string | null;
};

/**
 * Sends one request to FOSDEM's video archive: a GET for a subtitle file
 * (`/<year>/<room>/<file>.vtt`) or a HEAD to see whether a video file
 * (`.av1.webm`, `.mp4`) exists. Any other method, path or host is refused
 * before a request is made, so a video is never downloaded. A redirect is
 * never followed: it comes back as status and location. The body is read
 * (capped at `MAX_VTT_BYTES`) only for a GET answered 2xx.
 */
export async function fosdemFetch(
	input: string,
	init: { method: "GET" | "HEAD" },
	options: { fetch?: FetchLike } = {},
): Promise<FosdemResponse> {
	const url = parseTarget(input, "fosdemFetch");
	if (isLinkedInHost(url.hostname)) {
		throw new AccessRefusedError(
			`fosdemFetch: ${url.hostname} is LinkedIn, which is reached only through a provider`,
		);
	}
	if (!FOSDEM_HOSTS.has(url.hostname)) {
		throw new AccessRefusedError(
			`fosdemFetch: ${url.hostname} is not on the FOSDEM allow-list`,
		);
	}
	if (url.search !== "" || url.hash !== "") {
		throw new AccessRefusedError(
			"fosdemFetch: a query string or fragment is refused",
		);
	}
	if (!/^\/[^/]+\/[^/]+\/[^/]+$/.test(url.pathname)) {
		throw new AccessRefusedError(
			`fosdemFetch: only /<year>/<room>/<file>, got ${url.pathname}`,
		);
	}
	const method: string = init.method;
	const isVtt = url.pathname.endsWith(".vtt");
	const isVideo =
		url.pathname.endsWith(".av1.webm") || url.pathname.endsWith(".mp4");
	if (!((method === "GET" && isVtt) || (method === "HEAD" && isVideo))) {
		throw new AccessRefusedError(
			`fosdemFetch: only GET of a .vtt or HEAD of a video file, got ${method} ${url.pathname}`,
		);
	}
	const send = options.fetch ?? globalThis.fetch;
	const response = await fetchWithFosdemRules(url, method, send);
	const status = response.status;
	const location =
		status >= 300 && status < 400 ? response.headers.get("location") : null;
	let body: string | null = null;
	if (method === "GET" && status >= 200 && status < 300) {
		const bytes = await readCapped(url, response, "fosdemFetch", MAX_VTT_BYTES);
		body = new TextDecoder().decode(bytes);
	} else {
		await response.body?.cancel();
	}
	return { status, location, body };
}

function fetchWithFosdemRules(
	url: URL,
	method: string,
	send: FetchLike,
): Promise<Response> {
	return send(url, {
		method,
		headers: { "user-agent": FOSDEM_USER_AGENT },
		signal: AbortSignal.timeout(FOSDEM_TIMEOUT_MS),
		redirect: "manual",
	});
}
