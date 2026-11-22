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
 */

/** The `host:port` values that mean "the app itself" on a given port. */
export function allowedHosts(port: number): Set<string> {
	return new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
}

export type OriginCheck = { ok: true } | { ok: false; reason: string };

export function checkOrigin(
	headers: Headers,
	allowed: ReadonlySet<string>,
): OriginCheck {
	const host = headers.get("host")?.toLowerCase();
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
	// The page is served over plain HTTP on the loopback address. Anything
	// else, including the opaque origin "null", is another site.
	const lower = origin.toLowerCase();
	if (lower.startsWith("http://") && allowed.has(lower.slice(7))) {
		return { ok: true };
	}
	return { ok: false, reason: `Origin "${origin}" is not this app` };
}
