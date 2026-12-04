// The SQL exercise engine's host side (ST5, §3): one child process running
// PGlite (sql-worker.ts), started on first use and stopped after an idle
// spell, behind the queue. A child process, not a worker thread: under Bun,
// `worker.terminate()` does not stop a thread busy inside WASM (it kept a
// core and its memory after a timed-out query), while SIGKILL stops a
// process at once and gives its memory back. Every query has a hard
// deadline: past it the process is killed (PGlite ignores
// `statement_timeout`, F3), and the next call starts a new one. Starting
// (spawning, loading PGlite's WASM, building the base template) has its own
// deadline, and a job's clock starts only once the process said it is ready,
// so a slow cold start is never a timed-out query or a refused dataset. A process
// whose WASM memory or resident size passed its cap, or that failed a job,
// is replaced too. Every stop is awaited inside a queue turn, so two engine
// processes never overlap.
import { type ChildProcess, fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
	type EngineBudget,
	EngineUnavailable,
	type SqlEngine,
	type SqlRun,
	type SqlStatement,
} from "@exporter/study";
import { EngineQueue, type QueueOptions } from "./queue.ts";
import type {
	QueryOutcome,
	WorkerJob,
	WorkerMessage,
	WorkerReady,
} from "./sql-worker.ts";

export type SqlEngineOptions = {
	/**
	 * The most the engine process may take to start, from the spawn to its
	 * "ready" (PGlite's WASM loaded, Postgres initialised, the base template
	 * built). Past it the process is killed and the job is refused as
	 * `EngineUnavailable`. A job's own deadlines start after it.
	 */
	startMs: number;
	/** The most one query may take, from its start to its rows (the engine started). */
	deadlineMs: number;
	/** The most a dataset may take to load (study.putDataset's load test), the engine started. */
	loadMs: number;
	/** The most a run may take to build its dataset's template before its first query, the engine started. */
	setupMs: number;
	/** How long an unused worker lives. */
	idleMs: number;
	/** The WASM memory above which the engine process is replaced after its job. */
	heapMaxBytes: number;
	/**
	 * The engine process's resident size above which it is replaced after
	 * its job. The JS heap limit (`--max-old-space-size`) holds on Node only,
	 * and WASM memory is outside it anyway, so this, heapMaxBytes and the
	 * worker's own caps on what it sends are the real bounds.
	 */
	rssMaxBytes: number;
	/** The engine's file (for tests). */
	workerUrl: URL;
	queue: Partial<QueueOptions>;
};

export const SQL_ENGINE_DEFAULTS: SqlEngineOptions = {
	startMs: 30_000,
	deadlineMs: 4_000,
	loadMs: 3_000,
	setupMs: 8_000,
	idleMs: 2 * 60_000,
	heapMaxBytes: 512 * 1024 * 1024,
	rssMaxBytes: 1_280 * 1024 * 1024,
	workerUrl: new URL("./sql-worker.ts", import.meta.url),
	queue: {},
};

type Pending = {
	worker: ChildProcess;
	onMessage: (message: WorkerMessage) => void;
	fail: (error: Error) => void;
};

export type ClosableSqlEngine = SqlEngine & {
	/** Stops the worker; the next call starts a new one. */
	close(): Promise<void>;
	/** Whether a worker is running now (for tests). */
	readonly alive: boolean;
	/** Engine processes not yet exited, a stopping one included (for tests). */
	readonly workers: number;
};

export function createSqlEngine(
	options: Partial<SqlEngineOptions> = {},
): ClosableSqlEngine {
	const settings = { ...SQL_ENGINE_DEFAULTS, ...options };
	const queue = new EngineQueue(settings.queue);
	/** The engine process, once it said it is ready. */
	let worker: ChildProcess | null = null;
	let pending: Pending | null = null;
	let idle: ReturnType<typeof setTimeout> | null = null;
	let nextId = 1;
	const live = new Set<ChildProcess>();

	function spawn(): ChildProcess {
		// No environment at all, no inherited flags, no output; the heap
		// limit holds on Node only (see rssMaxBytes).
		const started = fork(fileURLToPath(settings.workerUrl), [], {
			env: {},
			execArgv: process.versions.bun ? [] : ["--max-old-space-size=256"],
			stdio: ["ignore", "ignore", "ignore", "ipc"],
			serialization: "json",
		});
		live.add(started);
		started.on("message", (message: WorkerMessage | WorkerReady) => {
			if (message.type !== "ready") pending?.onMessage(message);
		});
		started.on("error", (error: Error) => {
			if (worker === started) worker = null;
			if (pending?.worker === started) pending.fail(error);
		});
		started.on("exit", () => {
			live.delete(started);
			if (worker === started) worker = null;
			if (pending?.worker === started)
				pending.fail(new Error("the exercise engine stopped"));
		});
		started.unref();
		// Node keeps a process alive for an open IPC channel; Bun's has no unref.
		(started.channel as { unref?: () => void } | undefined)?.unref?.();
		return started;
	}

	/**
	 * The ready engine process, started when there is none. Called inside a
	 * queue turn, so the jobs behind wait in the queue, by its own rules.
	 * A process that is not ready within `startMs`, or that stops first, is
	 * killed and the job refused as `EngineUnavailable`.
	 */
	async function ready(): Promise<ChildProcess> {
		if (worker) return worker;
		const started = spawn();
		await new Promise<void>((resolve, reject) => {
			const done = () => {
				clearTimeout(timer);
				started.off("message", onMessage);
				started.off("exit", onExit);
				started.off("error", onExit);
			};
			const onMessage = (message: { type?: string }) => {
				if (message?.type !== "ready") return;
				done();
				resolve();
			};
			const onExit = () => {
				done();
				reject(
					new EngineUnavailable(
						"engine_unavailable: the SQL exercise engine stopped while starting; try again shortly",
					),
				);
			};
			const timer = setTimeout(() => {
				done();
				const refusal = new EngineUnavailable(
					`engine_unavailable: the SQL exercise engine did not start within ${settings.startMs} ms (the machine may be busy); try again shortly`,
				);
				// Rejected only once the process is gone, inside the queue turn.
				end(started).then(
					() => reject(refusal),
					() => reject(refusal),
				);
			}, settings.startMs);
			started.on("message", onMessage);
			started.once("exit", onExit);
			started.once("error", onExit);
		});
		worker = started;
		return started;
	}

	async function stop(): Promise<void> {
		const current = worker;
		worker = null;
		if (current) await end(current);
	}

	/** Kills an engine process and waits until it has exited. */
	async function end(target: ChildProcess): Promise<void> {
		if (target.exitCode === null && target.signalCode === null) {
			const exited = new Promise((resolve) => target.once("exit", resolve));
			target.kill("SIGKILL");
			await exited;
		}
		live.delete(target);
	}

	/**
	 * After every job, inside its queue turn: replaces the engine process
	 * when it failed or its WASM memory or resident size passed its cap;
	 * then arms the idle stop, which takes a queue turn too.
	 */
	async function rest(
		memory: { heapBytes: number; rssBytes: number } | null,
	): Promise<void> {
		if (
			memory === null ||
			memory.heapBytes > settings.heapMaxBytes ||
			memory.rssBytes > settings.rssMaxBytes
		)
			await stop();
		if (idle) clearTimeout(idle);
		if (!worker) return;
		idle = setTimeout(() => {
			queue.schedule(stop).catch(() => {
				// The queue is full, so the engine is in use: its next job re-arms this.
			});
		}, settings.idleMs);
		idle.unref?.();
	}

	/**
	 * Sends one job and collects its messages until `finished` says so. The
	 * deadline starts once the engine is ready, restarts on each message
	 * with the time `budget` gives for what comes next, and when it passes,
	 * the worker is terminated.
	 */
	async function send<T>(
		job: WorkerJob,
		budget: (message: WorkerMessage | null) => number,
		collect: (message: WorkerMessage) => T | undefined,
		timedOut: () => T,
	): Promise<T> {
		if (idle) clearTimeout(idle);
		const target = await ready();
		return new Promise<T>((resolve, reject) => {
			let timer: ReturnType<typeof setTimeout>;
			const arm = (message: WorkerMessage | null) => {
				clearTimeout(timer);
				timer = setTimeout(() => {
					pending = null;
					if (worker === target) worker = null;
					// Resolved only once the process is gone, inside the queue turn.
					end(target).then(
						() => resolve(timedOut()),
						() => resolve(timedOut()),
					);
				}, budget(message));
			};
			pending = {
				worker: target,
				onMessage: (message) => {
					if (message.id !== job.id) return;
					if (message.type === "failed") {
						clearTimeout(timer);
						pending = null;
						reject(new Error(message.error));
						return;
					}
					const done = collect(message);
					if (done !== undefined) {
						clearTimeout(timer);
						pending = null;
						resolve(done);
					} else arm(message);
				},
				fail: (error) => {
					clearTimeout(timer);
					pending = null;
					reject(error);
				},
			};
			arm(null);
			target.send(job);
		});
	}

	async function load(
		plan: SqlStatement[],
		budget: EngineBudget = "none",
	): Promise<string | null> {
		return queue.schedule(
			async () => {
				let memory: { heapBytes: number; rssBytes: number } | null = null;
				let error: string | null | { timeout: true };
				try {
					error = await send<string | null | { timeout: true }>(
						{ id: nextId++, type: "load", plan },
						() => settings.loadMs,
						(message) => {
							if (message.type !== "loaded") return undefined;
							memory = message;
							return message.error;
						},
						() => ({ timeout: true }),
					);
				} catch (failure) {
					await rest(null);
					throw failure;
				}
				await rest(memory);
				if (error !== null && typeof error === "object")
					return `the dataset took longer than ${settings.loadMs} ms to load`;
				return error;
			},
			{ budget, evaluations: 1 },
		);
	}

	async function run(input: {
		dataset: string;
		plan: SqlStatement[];
		queries: string[];
		budget: EngineBudget;
	}): Promise<SqlRun[]> {
		if (input.queries.length === 0) return [];
		return queue.schedule(
			async () => {
				const outcomes: (SqlRun | undefined)[] = input.queries.map(
					() => undefined,
				);
				let current = -1;
				let memory: { heapBytes: number; rssBytes: number } | null = null;
				const timeout = (index: number): SqlRun => ({
					ok: false,
					code: "query_timeout",
					message:
						index === current
							? `the query ran longer than ${settings.deadlineMs} ms and was stopped`
							: current < 0
								? `the dataset took longer than ${settings.setupMs} ms to prepare`
								: "not run: an earlier query was stopped",
				});
				try {
					await send<true>(
						{
							id: nextId++,
							type: "run",
							dataset: input.dataset,
							plan: input.plan,
							queries: input.queries,
						},
						(message) =>
							message?.type === "started"
								? settings.deadlineMs
								: settings.setupMs,
						(message) => {
							if (message.type === "started") current = message.index;
							if (message.type === "outcome")
								outcomes[message.index] = fromWorker(message.outcome);
							if (message.type === "done") {
								memory = message;
								return true;
							}
							return undefined;
						},
						() => true,
					);
				} catch (error) {
					await rest(null);
					// Not started: no query ran, so there is no outcome to give.
					if (error instanceof EngineUnavailable) throw error;
					const message = error instanceof Error ? error.message : "failed";
					return input.queries.map(
						(_, i) =>
							outcomes[i] ?? {
								ok: false,
								code: "query_failed",
								message: `the exercise engine failed: ${message}`,
							},
					);
				}
				await rest(memory);
				return input.queries.map((_, i) => outcomes[i] ?? timeout(i));
			},
			{ budget: input.budget, evaluations: input.queries.length },
		);
	}

	return {
		load,
		run,
		close: async () => {
			if (idle) clearTimeout(idle);
			await stop();
			// A process still starting is not `worker` yet.
			await Promise.all([...live].map(end));
		},
		get alive() {
			return worker !== null;
		},
		get workers() {
			return live.size;
		},
	};
}

function fromWorker(outcome: QueryOutcome): SqlRun {
	if (!outcome.ok) return outcome;
	const { columns, rows, truncated, ms } = outcome;
	return { ok: true, result: { columns, rows, truncated }, ms };
}
