/**
 * The Host and Origin check ("Local API exposure" in the design).
 *
 * There is no login, so every route goes through this first:
 * - `Host` must be the app itself. This stops DNS rebinding, where a web
 *   page's own domain is pointed at 127.0.0.1.
 * - `Origin` must be absent (the CLI, an MCP client, curl) or the app itself
 *   (the page, served by the API from milestone 3). This stops any other web
 *   page in the browser from calling the API.
 * - `Sec-Fetch-Site`, when present, must be `same-origin` or `none` (typed
 *   in the address bar). Browsers send no `Origin` on a cross-site GET from
 *   a link, an image or a form, but they do send this header. Programs that
 *   send no `Sec-Fetch-*` headers at all are accepted.
 *
 * A local program can still call the API; that is accepted.
 *
 * Server to server (Compose): the worker calls the API as `api:4400` to
 * start scheduled runs. That Host is accepted only from a program: no
 * `Origin` and no `Sec-Fetch-*` header at all, which every browser sends.
 * So a web page can never use it, and a public domain cannot be the
 * single-label name `api`.
 */

/** A comma list from an environment variable, trimmed and lower-cased. */
function listFromEnv(value: string | undefined): string[] {
	return (value ?? "")
		.split(",")
		.map((item) => item.trim().toLowerCase())
		.filter((item) => item !== "");
}

/**
 * The `host:port` values that mean "the app itself" on a given port, plus
 * the public hostnames in `ALLOWED_HOSTS` (a comma list, for example
 * `exporter.syscd.tech` behind a gateway that ends TLS). A name without a
 * port is the default port, which is how the browser writes `Host` and
 * `Origin`. Unset means loopback only.
 */
export function allowedHosts(
	port: number,
	publicHosts: string | undefined = process.env.ALLOWED_HOSTS,
): Set<string> {
	return new Set([
		`127.0.0.1:${port}`,
		`localhost:${port}`,
		`[::1]:${port}`,
		...listFromEnv(publicHosts),
	]);
}

/**
 * The `host:port` values accepted only from programs, never browsers: the
 * API's name on the Compose network, plus the `host[:port]` values in
 * `API_INTERNAL_HOSTS` (a comma list, for example
 * `exporter-api:4400,exporter-api.exporter.svc:4400` in Kubernetes).
 */
export function serverHosts(
	port: number,
	internalHosts: string | undefined = process.env.API_INTERNAL_HOSTS,
): Set<string> {
	return new Set([`api:${port}`, ...listFromEnv(internalHosts)]);
}

export type OriginCheck = { ok: true } | { ok: false; reason: string };

export function checkOrigin(
	headers: Headers,
	allowed: ReadonlySet<string>,
	servers: ReadonlySet<string> = new Set(),
): OriginCheck {
	const host = headers.get("host")?.toLowerCase();
	if (host !== undefined && !allowed.has(host) && servers.has(host)) {
		const fromBrowser =
			headers.has("origin") ||
			headers.has("sec-fetch-site") ||
			headers.has("sec-fetch-mode") ||
			headers.has("sec-fetch-dest");
		return fromBrowser
			? { ok: false, reason: `Host "${host}" is for programs, not browsers` }
			: { ok: true };
	}
	if (host === undefined || !allowed.has(host)) {
		return { ok: false, reason: `Host "${host ?? ""}" is not this app` };
	}

	const site = headers.get("sec-fetch-site");
	if (site !== null && site !== "same-origin" && site !== "none") {
		return { ok: false, reason: `Sec-Fetch-Site "${site}" is not this app` };
	}

	const origin = headers.get("origin");
	if (origin === null) {
		return { ok: true };
	}
	// The page is served over plain HTTP on the loopback address, or over
	// either scheme on a configured public host (a gateway may end TLS, so
	// the browser's origin is https while the pod sees http). Anything else,
	// including the opaque origin "null", is another site.
	const lower = origin.toLowerCase();
	if (lower.startsWith("http://") && allowed.has(lower.slice(7))) {
		return { ok: true };
	}
	// Loopback is never served over https.
	const secure = lower.startsWith("https://") ? lower.slice(8) : undefined;
	if (
		secure !== undefined &&
		allowed.has(secure) &&
		!/^(127\.0\.0\.1|localhost|\[::1\])(:|$)/.test(secure)
	) {
		return { ok: true };
	}
	return { ok: false, reason: `Origin "${origin}" is not this app` };
}
