// The activities of the feed-sync workflow. See "Feed sync" in
// docs/designs/exporter-v1.md. They run in the worker's Node process and do
// the I/O: the database, and the feed plugin's requests (which go through
// the feed helper in `@exporter/sources`, never anywhere else). What they
// return crosses Temporal, so it is plain JSON and never holds posting
// records.

import { postings, type StorePlugin, storeRecords } from "@exporter/postings";
import {
	finishRun,
	plugins as pluginsTable,
	type RunCounts,
	type RunStatus,
	runs,
} from "@exporter/runs";
import { postingsToLink, searches, writeLinks } from "@exporter/searches";
import type { FeedPlugin, Plugin, PluginContext } from "@exporter/sources";
import { ApplicationFailure } from "@temporalio/common";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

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
	/** `FEED_MAX_AGE_DAYS`, the age window of every feed (config.ts). */
	feedMaxAgeDays: number;
	/**
	 * `FEED_FIRST_SYNC_DAYS`, the window of a plugin's first sync, when it has
	 * no `ok` sync yet (config.ts). Default: `feedMaxAgeDays`.
	 */
	feedFirstSyncDays?: number;
	/** Replaces the network in tests; passed to the plugin as `ctx.fetch`. */
	fetch?: PluginContext["fetch"];
	/** Replaces the pause between a feed's pages in tests. */
	sleep?: PluginContext["sleep"];
	/** The clock. Default: the real one. */
	now?: () => Date;
};

/** What the workflow needs to drive one sync. */
export type LoadedFeedSync = {
	runId: number;
	status: RunStatus;
	plugin: string;
	/**
	 * Ask the feed for postings since then (ISO time): the start of the last
	 * `ok` sync of this plugin minus one day, and never further back than the
	 * age window (`FEED_MAX_AGE_DAYS`). With no `ok` sync yet, the first-sync
	 * window (`FEED_FIRST_SYNC_DAYS`).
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
			const oldest = now().getTime() - deps.feedMaxAgeDays * DAY_MS;
			const firstDays = deps.feedFirstSyncDays ?? deps.feedMaxAgeDays;
			const loaded: LoadedFeedSync = {
				runId,
				status: run.status,
				plugin: run.plugin,
				since: new Date(now().getTime() - firstDays * DAY_MS).toISOString(),
			};
			if (run.status !== "running") return loaded;

			const plugin = feedPlugin(run.plugin);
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

			const [last] = await db
				.select({ startedAt: runs.startedAt })
				.from(runs)
				.where(
					and(
						eq(runs.plugin, run.plugin),
						eq(runs.kind, "feed_sync"),
						eq(runs.status, "ok"),
					),
				)
				.orderBy(desc(runs.startedAt))
				.limit(1);
			if (last) {
				const overlap = last.startedAt.getTime() - DAY_MS;
				loaded.since = new Date(Math.max(overlap, oldest)).toISOString();
			}
			return loaded;
		},

		/**
		 * Runs the plugin's `sync` (at most its `maxRequests` requests) and
		 * stores the records as they arrive. A feed error stops the sync but
		 * keeps what was stored; it comes back in `error`. A database error
		 * throws. Returns counts and posting IDs, never records.
		 */
		async syncFeed(input: {
			runId: number;
			plugin: string;
			since: string;
		}): Promise<FeedSyncCounts> {
			const plugin = feedPlugin(input.plugin);
			const ctx: PluginContext = {
				env: env(),
				...(deps.fetch ? { fetch: deps.fetch } : {}),
				...(deps.sleep ? { sleep: deps.sleep } : {}),
				now,
			};
			let error: string | null = null;
			async function* records() {
				try {
					yield* plugin.sync(new Date(input.since), plugin.maxRequests, ctx);
				} catch (e) {
					error = describe(e);
				}
			}
			const result = await storeRecords(db, {
				plugin,
				runId: input.runId,
				records: records(),
			});
			return {
				fetched: result.fetched,
				invalid: result.invalid,
				stored: result.stored,
				newPostings: result.newPostings,
				postingIds: result.postingIds,
				error,
			};
		},

		/**
		 * Links the sync's postings to every enabled search that covers the
		 * plugin's source (its `sources` name it, or are empty) and that they
		 * pass (rules 1, 2 and 4 of "Linking postings to searches"). Safe to
		 * repeat.
		 * Returns how many (search, posting) pairs pass.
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
			// A search covers its own sources; an empty list means all.
			const enabled = (
				await db.select().from(searches).where(eq(searches.enabled, true))
			).filter(
				(search) =>
					search.sources.length === 0 ||
					(source !== undefined && search.sources.includes(source)),
			);
			if (enabled.length === 0) return { linked: 0, newLinks: 0 };
			const rows = await db
				.select({
					id: postings.id,
					title: postings.title,
					workplace: postings.workplace,
					postedAt: postings.postedAt,
				})
				.from(postings)
				.where(inArray(postings.id, input.postingIds));
			const candidates = rows.map((row) => ({ ...row, fromFeed: true }));
			const at = now();
			let linked = 0;
			let newLinks = 0;
			for (const search of enabled) {
				const matched = postingsToLink(search, candidates, at);
				linked += matched.length;
				newLinks += await writeLinks(db, {
					searchId: search.id,
					postingIds: matched.map((p) => p.id),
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
							? { lastSuccessAt: sql`now()` }
							: { lastError: input.error ?? input.status },
					)
					.where(inArray(pluginsTable.name, plugin));
			}
			return finished;
		},
	};
}

export type FeedSyncActivities = ReturnType<typeof createFeedSyncActivities>;
