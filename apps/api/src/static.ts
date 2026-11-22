/**
 * The web page (`apps/web`), served from its built files.
 *
 * - `GET /` and any path that does not look like a file (a client route)
 *   return `index.html`.
 * - A path that looks like a file (`/assets/index-abc.js`) returns that file
 *   with its content type, or 404 when there is none.
 * - When the page is not built, `/` and client routes return a short page
 *   that says so and names the command to build it.
 *
 * Every request has already passed the Host and Origin check in app.ts.
 */
import { stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { errorResponse } from "./errors.ts";

/** The variable that names the built page's folder. */
export const STATIC_DIR_ENV = "WEB_DIST_DIR";

/** `apps/web/dist`, found from this file's location. */
export const DEFAULT_STATIC_DIR = fileURLToPath(
	new URL("../../web/dist", import.meta.url),
);

export function staticDirFromEnv(
	env: Record<string, string | undefined> = process.env,
): string {
	const value = env[STATIC_DIR_ENV]?.trim();
	return value ? resolve(value) : DEFAULT_STATIC_DIR;
}

const NOT_BUILT = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>exporter</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 40rem; margin: 3rem auto; padding: 0 1rem">
<h1>exporter</h1>
<p>The web app is not built.</p>
<p>Build it from the repository root with <code>bun run build</code>, then reload this page.</p>
<p>The API itself works: <a href="/api/openapi.json">/api/openapi.json</a>.</p>
</body></html>
`;

async function isFile(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isFile();
	} catch {
		return false;
	}
}

function fileResponse(path: string, cache: string): Response {
	// Bun.file sets Content-Type from the extension.
	return new Response(Bun.file(path), {
		headers: { "cache-control": cache },
	});
}

/** A request handler for the built page in `dir`. */
export function createStaticHandler(dir: string) {
	const root = resolve(dir);
	const index = resolve(root, "index.html");

	async function page(): Promise<Response> {
		if (await isFile(index)) {
			return fileResponse(index, "no-cache");
		}
		return new Response(NOT_BUILT, {
			headers: { "content-type": "text/html; charset=utf-8" },
		});
	}

	return async (request: Request): Promise<Response> => {
		if (request.method !== "GET" && request.method !== "HEAD") {
			return errorResponse(
				"METHOD_NOT_SUPPORTED",
				"The web page accepts GET only",
			);
		}

		// The URL parser has already removed `.` and `..` segments, encoded
		// ones included. Decode the rest and check again: `%2f` and `%5c`
		// become separators only now.
		let path: string;
		try {
			path = decodeURIComponent(new URL(request.url).pathname);
		} catch {
			return errorResponse("NOT_FOUND", "No file here");
		}
		if (path.includes("\0")) {
			return errorResponse("NOT_FOUND", "No file here");
		}
		const target = resolve(root, `.${path}`);
		if (target !== root && !target.startsWith(root + sep)) {
			return errorResponse("NOT_FOUND", "No file here");
		}

		const last = path.slice(path.lastIndexOf("/") + 1);
		if (target === root || target === index || !last.includes(".")) {
			// `/`, `/index.html` or a client route.
			return page();
		}
		if (await isFile(target)) {
			const immutable = path.startsWith("/assets/");
			return fileResponse(
				target,
				immutable ? "public, max-age=31536000, immutable" : "no-cache",
			);
		}
		return errorResponse("NOT_FOUND", "No file here");
	};
}
