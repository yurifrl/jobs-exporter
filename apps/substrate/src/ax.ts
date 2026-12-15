// The only file in the app that starts a process, and it starts only `ax`
// (`AX_PATH`), with an argument array and never a shell. spawn-rule.test.ts
// holds it to that.
//
// Every call names the kube context when the host has one (`AX_CONTEXT`; in
// the cluster it has none, and ax and its kubectl use the pod's service
// account), and the ax server when the host has one
// (`AX_SERVER`, `server` here): control calls (get, apply, resume, suspend,
// delete) then go straight to it, through the tailnet gateway, instead of
// through ax's own kubectl tunnel to the cluster. Every proxy variable is
// dropped: kubectl cannot reach the cluster through a proxy (the proof of
// concept's findings), and `ax ssh` always goes through kubectl.
//
// Without a server, ax opens its tunnel on first use. Two calls opening it at
// once, or a slow kubectl, fail with "timeout waiting for kubectl
// port-forward"; a call through a tunnel being replaced can fail with "error
// reading server preface" or "health check failed". `ax ssh` opens its own
// port-forward to the cluster's router every time, and that fails with "timed
// out waiting for port-forward" or, while the router is being replaced, "does
// not have a service port" (observed 2026-12-14). Through the server, a gRPC
// connection that is not up yet fails with "while waiting for connections to
// become ready" (observed the same day). These fail before the request
// reaches the cluster, and only these are retried.

import { spawn } from "node:child_process";

/** The errors that mean the request never reached the cluster. */
export const TRANSPORT =
	/waiting for kubectl port-forward|timed out waiting for port-forward|does not have a service port|while waiting for connections to become ready|error reading server preface|health check failed/;

/** `ax` said no. `stderr` is what it printed. */
export class AxError extends Error {
	override name = "AxError";
	readonly stderr: string;
	readonly code: number | null;
	constructor(message: string, stderr: string, code: number | null) {
		super(message);
		this.stderr = stderr;
		this.code = code;
	}
}

export type Ax = {
	/** Runs `ax <args>` to the end and returns its output; retries transport errors. */
	run(
		args: readonly string[],
		options?: { signal?: AbortSignal; stdin?: string },
	): Promise<string>;
	/**
	 * Runs `ax <args>` once, handing each line of its output to `onLine` as
	 * it arrives. Resolves when it exits; `signal` kills it.
	 */
	stream(
		args: readonly string[],
		options: { signal?: AbortSignal; onLine: (line: string) => void },
	): Promise<{ code: number | null; stderr: string }>;
};

export type AxOptions = {
	path: string;
	/** `AX_CONTEXT`: the kube context every call names; null: none. */
	context: string | null;
	/** `AX_SERVER`: the ax server every call names with `--server`; none: ax's own tunnel. */
	server?: string | null;
	/** The environment to clean; default the process's. */
	env?: NodeJS.ProcessEnv;
	/** How many tries a transport error gets, and the pause between them. */
	tries?: number;
	pauseMs?: () => number;
};

/** The environment `ax` runs with: no proxy. */
export function axEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const clean: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(env)) {
		if (/proxy/i.test(key)) continue;
		clean[key] = value;
	}
	return clean;
}

export function createAx(options: AxOptions): Ax {
	const env = axEnvironment(options.env ?? process.env);
	const tries = options.tries ?? 5;
	const pause = options.pauseMs ?? (() => 2000 + Math.random() * 4000);
	const context = options.context ? ["--context", options.context] : [];
	const server = options.server ? ["--server", options.server] : [];
	// The first call opens the tunnel alone; the others wait for it.
	let opened: Promise<unknown> | undefined;

	function start(
		args: readonly string[],
		signal?: AbortSignal,
		stdin?: string,
	) {
		const child = spawn(options.path, [...context, ...server, ...args], {
			env,
			stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
			signal,
		});
		if (stdin !== undefined) child.stdin?.end(stdin);
		return child;
	}

	async function once(
		args: readonly string[],
		signal: AbortSignal | undefined,
		onLine?: (line: string) => void,
		stdin?: string,
	): Promise<{ code: number | null; stdout: string; stderr: string }> {
		const child = start(args, signal, stdin);
		let stdout = "";
		let stderr = "";
		let pending = "";
		const out = child.stdout;
		const err = child.stderr;
		if (out === null || err === null) throw new Error("ax: no output pipes");
		out.setEncoding("utf8");
		err.setEncoding("utf8");
		out.on("data", (chunk: string) => {
			if (onLine === undefined) {
				stdout += chunk;
				return;
			}
			pending += chunk;
			let nl = pending.indexOf("\n");
			while (nl >= 0) {
				onLine(pending.slice(0, nl));
				pending = pending.slice(nl + 1);
				nl = pending.indexOf("\n");
			}
		});
		err.on("data", (chunk: string) => {
			stderr = (stderr + chunk).slice(-20_000);
		});
		const code = await new Promise<number | null>((resolve, reject) => {
			child.on("error", (error) => {
				if (signal?.aborted) resolve(null);
				else reject(error);
			});
			child.on("close", (exit) => resolve(exit));
		});
		if (onLine !== undefined && pending !== "") onLine(pending);
		return { code, stdout, stderr };
	}

	async function warm<T>(work: () => Promise<T>): Promise<T> {
		if (opened === undefined) {
			const first = work();
			opened = first.catch(() => undefined);
			return first;
		}
		await opened;
		return work();
	}

	return {
		async run(args, runOptions = {}) {
			for (let attempt = 1; ; attempt++) {
				const result = await warm(() =>
					once(args, runOptions.signal, undefined, runOptions.stdin),
				);
				if (result.code === 0) return result.stdout;
				const said = (result.stderr || result.stdout).trim();
				if (
					attempt < tries &&
					TRANSPORT.test(said) &&
					!runOptions.signal?.aborted
				) {
					await new Promise((resolve) => setTimeout(resolve, pause()));
					continue;
				}
				throw new AxError(
					`ax ${args.slice(0, 2).join(" ")}: ${said || `exit ${result.code}`}`,
					said,
					result.code,
				);
			}
		},
		async stream(args, streamOptions) {
			// A stream (a turn, the request watcher) may last hours: it waits
			// for a tunnel being opened, but never holds the others back.
			await opened;
			const result = await once(
				args,
				streamOptions.signal,
				streamOptions.onLine,
			);
			return { code: result.code, stderr: result.stderr };
		},
	};
}
