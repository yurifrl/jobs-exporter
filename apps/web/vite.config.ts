import type { IncomingMessage, ServerResponse } from "node:http";
import react from "@vitejs/plugin-react";
import { defineConfig, type ProxyOptions } from "vite";

/** The API the dev server forwards to. */
const API = "http://127.0.0.1:4400";

/**
 * True for a request the dev server's own page (or a program) sent: no
 * cross-site `Sec-Fetch-Site`, and an Origin that is absent or on the dev
 * server's own host. Any other website open in the browser could otherwise
 * post to the proxy and reach the API as if it were a program.
 */
export function fromDevPage(request: IncomingMessage): boolean {
	const site = request.headers["sec-fetch-site"];
	if (site !== undefined && site !== "same-origin" && site !== "none") {
		return false;
	}
	const origin = request.headers.origin;
	if (origin === undefined) return true;
	const host = request.headers.host;
	try {
		const url = new URL(origin);
		return (
			host !== undefined &&
			url.host === host &&
			(url.protocol === "http:" || url.protocol === "https:")
		);
	} catch {
		return false;
	}
}

/**
 * The API accepts only its own Host and Origin (apps/api/src/origin.ts). The
 * dev server's page lives on another port, so the proxy rewrites Host and
 * drops Origin and Sec-Fetch-Site, which makes the forwarded request look
 * like a program's. It does that only for requests from the dev page itself;
 * a cross-site request is refused with 403 before it is forwarded.
 */
const toApi: ProxyOptions = {
	target: API,
	changeOrigin: true,
	bypass(request: IncomingMessage, response: ServerResponse | undefined) {
		if (fromDevPage(request)) return undefined;
		if (response) {
			response.writeHead(403, { "content-type": "text/plain" });
			response.end("Refused: cross-site request to the dev proxy");
		}
		return false;
	},
	configure(proxy) {
		proxy.on("proxyReq", (request) => {
			request.removeHeader("origin");
			request.removeHeader("sec-fetch-site");
		});
	},
};

export default defineConfig({
	plugins: [react()],
	build: { outDir: "dist", emptyOutDir: true },
	server: {
		proxy: {
			"/api": toApi,
			"/chat": toApi,
			"/mcp": toApi,
			"/agents/stream": toApi,
		},
	},
});
