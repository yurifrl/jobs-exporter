// The one place that starts `gws`, the Google Workspace CLI (SM5). It lives
// here, not in `packages/mail`, because the access rule's test
// (packages/sources/src/access-rule.test.ts) allows no child process in a
// package. `gws` talks to Google about the user's own mailbox and calendar and to
// no job site. `@exporter/mail` takes the function as `run`, so tests there
// pass a fake.

import { spawn } from "node:child_process";
import { GwsError } from "@exporter/mail";

export type GwsOptions = {
	timeoutMs: number;
	/** The binary. Default `gws`, found on the PATH. */
	path?: string;
};

/** How long one `gws` call may take. */
export const GWS_TIMEOUT_MS = 30_000;

const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

/** The `message` of an API error body (`{"error": {"message": ...}}`), if it is one. */
function apiErrorMessage(stdout: string): string | undefined {
	try {
		const error: unknown = (JSON.parse(stdout) as { error?: unknown }).error;
		const message =
			typeof error === "object" && error !== null
				? (error as { message?: unknown }).message
				: undefined;
		return typeof message === "string" && message !== "" ? message : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Starts `gws` with an argument array (never through a shell), asks for JSON
 * and parses what it prints. A failure throws `GwsError` with the exit code
 * and one line: the API's own message when `gws` printed one as JSON, else the
 * first line of stderr.
 */
export function runGws(
	args: string[],
	{ timeoutMs, path = "gws" }: GwsOptions,
): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const child = spawn(path, [...args, "--format", "json"], {
			stdio: ["ignore", "pipe", "pipe"],
		});
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		let size = 0;
		let done = false;
		const finish = (action: () => void) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			action();
		};
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			finish(() =>
				reject(
					new GwsError(`gws did not answer within ${timeoutMs} ms`, null, true),
				),
			);
		}, timeoutMs);

		child.stdout.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_OUTPUT_BYTES) {
				child.kill("SIGKILL");
				finish(() =>
					reject(new GwsError("gws printed too much output", null, true)),
				);
				return;
			}
			out.push(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => {
			if (err.length < 64) err.push(chunk);
		});
		child.on("error", (error: NodeJS.ErrnoException) => {
			finish(() =>
				reject(
					new GwsError(
						error.code === "ENOENT"
							? `gws was not found (${path}); set GWS_PATH`
							: `gws could not start: ${error.message}`,
					),
				),
			);
		});
		child.on("close", (code) => {
			finish(() => {
				const stdout = Buffer.concat(out).toString("utf8");
				if (code !== 0) {
					const stderrLine = Buffer.concat(err)
						.toString("utf8")
						.split("\n")
						.map((line) => line.trim())
						.find((line) => line !== "");
					reject(
						new GwsError(
							apiErrorMessage(stdout) ??
								stderrLine ??
								`gws exited with code ${code}`,
							code,
						),
					);
					return;
				}
				try {
					resolve(stdout.trim() === "" ? {} : JSON.parse(stdout));
				} catch {
					reject(
						new GwsError("gws printed something that is not JSON", code, true),
					);
				}
			});
		});
	});
}
