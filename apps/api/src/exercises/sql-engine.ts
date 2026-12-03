// The SQL exercise engine's host side (ST5, §3): one worker thread running
// PGlite (sql-worker.ts), started on first use and stopped after an idle
// spell, behind the queue. Every query has a hard deadline: past it the
// worker is terminated, which stops it even inside a query that never yields
// (PGlite ignores `statement_timeout`, F3), and the next call starts a new
// one. A worker whose WASM memory grew past the cap is replaced too.
import { Worker } from "node:worker_threads";
import type { SqlEngine, SqlRun, SqlStatement } from "@exporter/study";
import { EngineQueue, type QueueOptions } from "./queue.ts";
import type { QueryOutcome, WorkerJob, WorkerMessage } from "./sql-worker.ts";

export type SqlEngineOptions = {
	/** The most one query may take, from its start to its rows. */
	deadlineMs: number;
	/** The most a dataset may take to load (study.putDataset's load test). */
	loadMs: number;
	/** The most a run may take to build its dataset's template before its first query. */
	setupMs: number;
	/** How long an unused worker lives. */
	idleMs: number;
	/** The WASM memory above which the worker is replaced after its job. */
	heapMaxBytes: number;
	queue: Partial<QueueOptions>;
};

export const SQL_ENGINE_DEFAULTS: SqlEngineOptions = {
	deadlineMs: 4_000,
	loadMs: 3_000,
	setupMs: 8_000,
	idleMs: 10 * 60_000,
	heapMaxBytes: 512 * 1024 * 1024,
	queue: {},
};

const WORKER_URL = new URL("./sql-worker.ts", import.meta.url);

type Pending = {
	worker: Worker;
	onMessage: (message: WorkerMessage) => void;
	fail: (error: Error) => void;
};

export type ClosableSqlEngine = SqlEngine & {
	/** Stops the worker; the next call starts a new one. */
	close(): Promise<void>;
	/** Whether a worker is running now (for tests). */
	readonly alive: boolean;
};

export function createSqlEngine(
	options: Partial<SqlEngineOptions> = {},
): ClosableSqlEngine {
	const settings = { ...SQL_ENGINE_DEFAULTS, ...options };
	const queue = new EngineQueue(settings.queue);
	let worker: Worker | null = null;
	let pending: Pending | null = null;
	let idle: ReturnType<typeof setTimeout> | null = null;
	let nextId = 1;

	function spawn(): Worker {
		const started = new Worker(WORKER_URL, {
			resourceLimits: { maxOldGenerationSizeMb: 256 },
			env: {},
		});
		started.on("message", (message: WorkerMessage) =>
			pending?.onMessage(message),
		);
		started.on("error", (error: Error) => {
			if (worker === started) worker = null;
			if (pending?.worker === started) pending.fail(error);
		});
		started.on("exit", () => {
			if (worker === started) worker = null;
			if (pending?.worker === started)
				pending.fail(new Error("the exercise engine stopped"));
		});
		started.unref();
		return started;
	}

	async function stop(): Promise<void> {
		const current = worker;
		worker = null;
		if (current) await current.terminate();
	}

	function rest(heapBytes: number): void {
		if (heapBytes > settings.heapMaxBytes) void stop();
		if (idle) clearTimeout(idle);
		idle = setTimeout(() => void stop(), settings.idleMs);
		idle.unref?.();
	}

	/**
	 * Sends one job and collects its messages until `finished` says so. The
	 * deadline restarts on each message with the time `budget` gives for
	 * what comes next; when it passes, the worker is terminated.
	 */
	function send<T>(
		job: WorkerJob,
		budget: (message: WorkerMessage | null) => number,
		collect: (message: WorkerMessage) => T | undefined,
		timedOut: () => T,
	): Promise<T> {
		if (idle) clearTimeout(idle);
		worker ??= spawn();
		const target = worker;
		return new Promise<T>((resolve, reject) => {
			let timer: ReturnType<typeof setTimeout>;
			const arm = (message: WorkerMessage | null) => {
				clearTimeout(timer);
				timer = setTimeout(() => {
					pending = null;
					if (worker === target) worker = null;
					void target.terminate();
					resolve(timedOut());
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
			target.postMessage(job);
		});
	}

	async function load(plan: SqlStatement[]): Promise<string | null> {
		return queue.schedule(async () => {
			let heapBytes = 0;
			const error = await send<string | null | { timeout: true }>(
				{ id: nextId++, type: "load", plan },
				() => settings.loadMs,
				(message) => {
					if (message.type !== "loaded") return undefined;
					heapBytes = message.heapBytes;
					return message.error;
				},
				() => ({ timeout: true }),
			);
			rest(heapBytes);
			if (error !== null && typeof error === "object")
				return `the dataset took longer than ${settings.loadMs} ms to load`;
			return error;
		});
	}

	async function run(input: {
		dataset: string;
		plan: SqlStatement[];
		queries: string[];
		limited: boolean;
	}): Promise<SqlRun[]> {
		if (input.queries.length === 0) return [];
		return queue.schedule(
			async () => {
				const outcomes: (SqlRun | undefined)[] = input.queries.map(
					() => undefined,
				);
				let current = -1;
				let heapBytes = 0;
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
								heapBytes = message.heapBytes;
								return true;
							}
							return undefined;
						},
						() => true,
					);
				} catch (error) {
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
				rest(heapBytes);
				return input.queries.map((_, i) => outcomes[i] ?? timeout(i));
			},
			input.limited ? input.queries.length : 0,
		);
	}

	return {
		load,
		run,
		close: async () => {
			if (idle) clearTimeout(idle);
			await stop();
		},
		get alive() {
			return worker !== null;
		},
	};
}

function fromWorker(outcome: QueryOutcome): SqlRun {
	if (!outcome.ok) return outcome;
	const { columns, rows, truncated, ms } = outcome;
	return { ok: true, result: { columns, rows, truncated }, ms };
}
