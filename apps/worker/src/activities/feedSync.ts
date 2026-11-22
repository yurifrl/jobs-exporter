// The activities of the feed-sync workflow. See "Feed sync" in
// docs/designs/exporter-v1.md. They run in the worker's Node process and do
// the I/O: the database, and the feed plugin's requests (which go through
// the feed helper in `@exporter/sources`, never anywhere else). What they
// return crosses Temporal, so it is plain JSON and never holds posting
// records.

import { filters, postingsToLink, writeLinks } from "@exporter/filters";
import {
	rawPostings,
	readTtlDays,
	type StorePlugin,
	type StoreResult,
	storeRecords,
} from "@exporter/postings";
import {
	finishRun,
	plugins as pluginsTable,
	type RunCounts,
	type RunStatus,
	runs,
	sources,
} from "@exporter/runs";
import type { FeedPlugin, Plugin, PluginContext } from "@exporter/sources";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as z from "zod";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Who may start a plugin that does not declare it bills no more than the cap
 * (see "Plugins" in the design): a person at the page or the CLI, never the
 * schedule, the chat or MCP.
 */
const ATTENDED = new Set<string>(["page", "cli"]);
/** `enforcesRecordLimit` values that may run unattended: capped, or not billed. */
const MAY_RUN_UNATTENDED = new Set<string>(["yes", "free"]);

export type FeedSyncDeps = {
	/** One read-write connection per worker. */
	db: PostgresJsDatabase;
	/** The loaded plugins; tests pass a fake one. */
	plugins: readonly Plugin[];
	/** Where plugins read their variables. Default: `process.env`. */
	env?: Readonly<Record<string, string | undefined>>;
	/** Replaces the network in tests; passed to the plugin as `ctx.fetch`. */
	fetch?: PluginContext["fetch"];
	/** Replaces the pause between a feed's pages in tests. */
	sleep?: PluginContext["sleep"];
	/** The clock. Default: the real one. */
	now?: () => Date;
	/**
	 * The running activity's heartbeat, its last heartbeat's details and its
	 * cancellation. Default: Temporal's activity context, or none outside an
	 * activity. Tests pass a fake one.
	 */
	activity?: () => ActivityHandle | null;
};

/** The part of Temporal's activity `Context` the sync uses. */
export type ActivityHandle = {
	/** The details of the last heartbeat of an earlier attempt, if any. */
	heartbeatDetails: unknown;
	heartbeat(details: FeedSyncProgress): void;
	cancellationSignal: AbortSignal;
};

/**
 * A sync's progress, sent with each heartbeat. A retried attempt (after a
 * worker restart or a lost worker) resumes from it: the feed from `cursor`,
 * and the counts from `atCursor` plus the live posting counts.
 */
export type FeedSyncProgress = {
	/** The feed's last checkpoint (`PluginContext.checkpoint`), or null. */
	cursor: unknown;
	/** Records read, invalid and stored before `cursor`. */
	atCursor: { fetched: number; invalid: number; stored: number };
	/** Postings and origins created so far, and the postings seen, each once. */
	newPostings: number;
	newOrigins: number;
	postingIds: number[];
};

/** How often the sync heartbeats while a feed is quiet (a slow board, a 429 wait). */
const HEARTBEAT_EVERY_MS = 20_000;
/** The least time between two heartbeats sent as records arrive. */
const BEAT_MIN_MS = 2_000;

function temporalActivity(): ActivityHandle | null {
	try {
		const context = Context.current();
		return {
			heartbeatDetails: context.info.heartbeatDetails,
			heartbeat: (details) => context.heartbeat(details),
			cancellationSignal: context.cancellationSignal,
		};
	} catch {
		return null; // Not inside an activity (a direct call in tests).
	}
}

/** The counts a resumed attempt starts from. */
export function resumeCounts(progress: FeedSyncProgress | null): {
	cursor: unknown;
	start: StoreResult;
} {
	if (progress === null) {
		return {
			cursor: undefined,
			start: {
				fetched: 0,
				invalid: 0,
				stored: 0,
				newPostings: 0,
				newOrigins: 0,
				postingIds: [],
			},
		};
	}
	// Without a cursor the feed reads everything again, so it counts again
	// what it reads; only what it created before is kept, since a second
	// store of it creates nothing.
	const read =
		progress.cursor == null
			? { fetched: 0, invalid: 0, stored: 0 }
			: progress.atCursor;
	return {
		cursor: progress.cursor ?? undefined,
		start: {
			...read,
			newPostings: progress.newPostings,
			newOrigins: progress.newOrigins,
			postingIds: progress.postingIds,
		},
	};
}

function readProgress(details: unknown): FeedSyncProgress | null {
	if (typeof details !== "object" || details === null) return null;
	const p = details as Partial<FeedSyncProgress>;
	const count = (n: unknown) =>
		typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
	if (
		!p.atCursor ||
		!count(p.atCursor.fetched) ||
		!count(p.atCursor.invalid) ||
		!count(p.atCursor.stored) ||
		!count(p.newPostings) ||
		!count(p.newOrigins) ||
		!Array.isArray(p.postingIds) ||
		!p.postingIds.every(count)
	) {
		return null;
	}
	return p as FeedSyncProgress;
}

/** A `sleep` that ends early, throwing, when the activity is cancelled. */
function abortableSleep(signal: AbortSignal) {
	return (ms: number) =>
		new Promise<void>((resolve, reject) => {
			if (signal.aborted) return reject(signal.reason);
			const timer = setTimeout(() => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			}, ms);
			function onAbort() {
				clearTimeout(timer);
				reject(signal.reason);
			}
			signal.addEventListener("abort", onAbort, { once: true });
		});
}

/** What the workflow needs to drive one sync. */
export type LoadedFeedSync = {
	runId: number;
	status: RunStatus;
	plugin: string;
	/**
	 * The window start the feed is asked for (ISO time): now minus the
	 * retention TTL (`raw_retention`, D72). A feed that reads its whole list
	 * ignores it; one that pages newest first stops there, so every job
	 * younger than the TTL is seen again on every sync and its `last_seen_at`
	 * moves.
	 */
	since: string;
};

export type FeedSyncCounts = {
	fetched: number;
	invalid: number;
	stored: number;
	newPostings: number;
	/** The postings the records mapped to, each once. IDs only. */
	postingIds: number[];
	/**
	 * Set when the feed failed part way (a network or board error). The
	 * records read before it are stored and counted; the sync ends `failed`.
	 */
	error: string | null;
};

export type FeedSyncFinish = {
	runId: number;
	status: "ok" | "failed";
	counts: RunCounts;
	error: string | null;
};

/** A failure retrying cannot fix. */
function fatal(message: string): ApplicationFailure {
	return ApplicationFailure.nonRetryable(message, "FeedSyncError");
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function createFeedSyncActivities(deps: FeedSyncDeps) {
	const { db } = deps;
	const now = () => (deps.now ? deps.now() : new Date());
	const env = () => deps.env ?? process.env;

	function feedPlugin(name: string): FeedPlugin & StorePlugin {
		const plugin = deps.plugins.find((p) => p.name === name);
		if (!plugin) throw fatal(`no plugin named ${name} is loaded`);
		if (plugin.kind !== "feed") throw fatal(`${name} is not a feed plugin`);
		return plugin;
	}

	/** Whether the plugin's source is on, and its settings. */
	async function sourceState(plugin: FeedPlugin) {
		const [row] = await db
			.select({ enabled: sources.enabled, settings: sources.settings })
			.from(sources)
			.where(eq(sources.name, plugin.source));
		return row ?? { enabled: false, settings: {} };
	}

	return {
		/**
		 * Reads the run and works out `since`. Fails without retrying when the
		 * run is missing or not a feed sync, the plugin is not loaded or not a
		 * feed, a variable it declares in `requiredEnv` is unset, or the plugin
		 * may not run unattended and the run was not started from the page or
		 * the CLI. In each case nothing has been sent.
		 */
		async loadFeedSync(runId: number): Promise<LoadedFeedSync> {
			const [run] = await db.select().from(runs).where(eq(runs.id, runId));
			if (!run) throw fatal(`run ${runId} does not exist`);
			if (run.kind !== "feed_sync") {
				throw fatal(`run ${runId} is not a feed sync`);
			}
			const ttlDays = await readTtlDays(db);
			const loaded: LoadedFeedSync = {
				runId,
				status: run.status,
				plugin: run.plugin,
				since: new Date(now().getTime() - ttlDays * DAY_MS).toISOString(),
			};
			if (run.status !== "running") return loaded;

			const plugin = feedPlugin(run.plugin);
			// Nothing is sent for a source that is off, or with settings the
			// plugin does not accept.
			const source = await sourceState(plugin);
			if (!source.enabled) {
				throw fatal(`the source ${plugin.source} is off. Nothing was sent.`);
			}
			const settings = (plugin.settingsFields ?? z.strictObject({})).safeParse(
				source.settings,
			);
			if (!settings.success) {
				throw fatal(
					`invalid settings for ${plugin.name}: ${settings.error.issues
						.map(
							(issue) => `${issue.path.join(".") || "value"}: ${issue.message}`,
						)
						.join("; ")}. Nothing was sent.`,
				);
			}
			const missing = plugin.requiredEnv.filter((name) => !env()[name]?.trim());
			if (missing.length > 0) {
				throw fatal(
					`Missing required environment variable: ${missing.join(", ")}. Nothing was sent.`,
				);
			}
			if (
				!MAY_RUN_UNATTENDED.has(plugin.enforcesRecordLimit) &&
				!ATTENDED.has(run.startedBy)
			) {
				throw fatal(
					`${plugin.name} declares enforcesRecordLimit "${plugin.enforcesRecordLimit}", so it runs only from the page or the CLI, not from ${run.startedBy}. Nothing was sent.`,
				);
			}

			return loaded;
		},

		/**
		 * Runs the plugin's `sync` (at most its `maxRequests` requests) and
		 * stores the records as they arrive. A feed error stops the sync but
		 * keeps what was stored; it comes back in `error`. A database error
		 * throws. Returns counts and posting IDs, never records.
		 *
		 * Heartbeats its progress (`FeedSyncProgress`). A retried attempt
		 * resumes from the last heartbeat: the feed from its last checkpoint,
		 * the counts from where they were. Records stored again are safe:
		 * `storeRecords` upserts by key and adds nothing for a repeat. On a
		 * worker shutdown it stops at the next record, checkpoint or pause
		 * and fails the attempt, so Temporal retries it on the next worker.
		 */
		async syncFeed(input: {
			runId: number;
			plugin: string;
			since: string;
		}): Promise<FeedSyncCounts> {
			const plugin = feedPlugin(input.plugin);
			const activity = (deps.activity ?? temporalActivity)();
			const signal = activity?.cancellationSignal;
			const resumed = resumeCounts(readProgress(activity?.heartbeatDetails));
			let soFar: Readonly<StoreResult> = resumed.start;
			const progress: Pick<FeedSyncProgress, "cursor" | "atCursor"> = {
				cursor: resumed.cursor ?? null,
				atCursor: {
					fetched: soFar.fetched,
					invalid: soFar.invalid,
					stored: soFar.stored,
				},
			};
			// At most one heartbeat every BEAT_MIN_MS from records (Temporal
			// throttles too, but each call is encoded), always at a checkpoint.
			let lastBeat = 0;
			const beat = (force = false) => {
				if (!activity) return;
				const at = Date.now();
				if (!force && at - lastBeat < BEAT_MIN_MS) return;
				lastBeat = at;
				activity.heartbeat({
					cursor: progress.cursor,
					atCursor: { ...progress.atCursor },
					newPostings: soFar.newPostings,
					newOrigins: soFar.newOrigins,
					postingIds: [...soFar.postingIds],
				});
			};
			const stopIfCancelled = () => {
				if (!signal?.aborted) return;
				// The last progress, flushed before the attempt fails.
				beat(true);
				throw signal.reason;
			};

			const ctx: PluginContext = {
				env: env(),
				settings: (await sourceState(plugin)).settings,
				...(deps.fetch ? { fetch: deps.fetch } : {}),
				...(deps.sleep
					? { sleep: deps.sleep }
					: signal
						? { sleep: abortableSleep(signal) }
						: {}),
				now,
				checkpoint: (cursor) => {
					stopIfCancelled();
					progress.cursor = cursor;
					progress.atCursor = {
						fetched: soFar.fetched,
						invalid: soFar.invalid,
						stored: soFar.stored,
					};
					beat(true);
				},
				...(resumed.cursor !== undefined ? { resumeFrom: resumed.cursor } : {}),
			};
			let error: string | null = null;
			async function* records() {
				try {
					yield* plugin.sync(new Date(input.since), plugin.maxRequests, ctx);
				} catch (e) {
					// A cancellation is not a feed error: it ends the attempt.
					if (signal?.aborted) {
						beat(true);
						throw e;
					}
					error = describe(e);
				}
			}
			const quiet = activity
				? setInterval(() => beat(true), HEARTBEAT_EVERY_MS)
				: null;
			try {
				const result = await storeRecords(db, {
					plugin,
					runId: input.runId,
					records: records(),
					start: resumed.start,
					onRecord: (counts) => {
						soFar = counts;
						beat();
						stopIfCancelled();
					},
				});
				return {
					fetched: result.fetched,
					invalid: result.invalid,
					stored: result.stored,
					newPostings: result.newPostings,
					postingIds: result.postingIds,
					error,
				};
			} finally {
				if (quiet) clearInterval(quiet);
			}
		},

		/**
		 * Links the sync's postings, when the plugin's source is on, to every
		 * enabled filter that covers the source (a global filter, or the
		 * source's own accept-everything filter) and that they pass (workplace
		 * and title, "Linking postings to filters"). Safe to repeat; a pair the
		 * filter has dismissed is not linked.
		 * Returns how many (filter, posting) pairs pass.
		 */
		async linkFeedSync(input: {
			runId: number;
			postingIds: number[];
		}): Promise<{ linked: number; newLinks: number }> {
			if (input.postingIds.length === 0) return { linked: 0, newLinks: 0 };
			const [run] = await db
				.select({ plugin: runs.plugin })
				.from(runs)
				.where(eq(runs.id, input.runId));
			const source = deps.plugins.find((p) => p.name === run?.plugin)?.source;
			if (source === undefined) return { linked: 0, newLinks: 0 };
			if (!(await sourceState(feedPlugin(run?.plugin as string))).enabled) {
				return { linked: 0, newLinks: 0 };
			}
			const enabled = (
				await db.select().from(filters).where(eq(filters.enabled, true))
			).filter((filter) => filter.source === null || filter.source === source);
			if (enabled.length === 0) return { linked: 0, newLinks: 0 };
			const rows = await db
				.select({
					id: rawPostings.id,
					title: rawPostings.title,
					workplace: rawPostings.workplace,
				})
				.from(rawPostings)
				.where(
					and(
						inArray(rawPostings.id, input.postingIds),
						isNull(rawPostings.expiredAt),
					),
				);
			const candidates = rows.map((row) => ({ ...row, fromFeed: true }));
			let linked = 0;
			let newLinks = 0;
			for (const filter of enabled) {
				const matched = postingsToLink(filter, candidates);
				linked += matched.length;
				newLinks += await writeLinks(db, {
					filterId: filter.id,
					postings: matched,
					runId: input.runId,
				});
			}
			return { linked, newLinks };
		},

		/**
		 * Finishes the run (only while it is `running`) with nothing billed in
		 * records, and notes the outcome on its plugin's row, read from the run
		 * so a sync that failed to load still shows its error. Safe to repeat.
		 */
		async finishFeedSync(input: FeedSyncFinish): Promise<boolean> {
			const finished = await finishRun(db, input.runId, {
				status: input.status,
				recordsBilled: 0,
				capHit: false,
				counts: input.counts,
				error: input.error,
			});
			if (finished) {
				const plugin = db
					.select({ name: runs.plugin })
					.from(runs)
					.where(eq(runs.id, input.runId));
				await db
					.update(pluginsTable)
					.set(
						input.status === "ok"
							? // A success clears an earlier error, so the plugins table
								// does not keep showing a failure that has passed.
								{ lastSuccessAt: sql`now()`, lastError: null }
							: { lastError: input.error ?? input.status },
					)
					.where(inArray(pluginsTable.name, plugin));
			}
			return finished;
		},
	};
}

export type FeedSyncActivities = ReturnType<typeof createFeedSyncActivities>;
