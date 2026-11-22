// The activities of the search-run workflow. See "A search run" in
// docs/designs/exporter-v1.md. They run in the worker's Node process, so they
// do the I/O: the database and the plugin's provider calls. What they return
// crosses Temporal, so it is plain JSON and never holds posting records.

import { postings, type StorePlugin, storeRecords } from "@exporter/postings";
import {
	finishRun,
	plugins as pluginsTable,
	type RecordLimit,
	type RunOutcome,
	type RunStatus,
	runs,
	setProviderRunId,
	unattendedRefusal,
} from "@exporter/runs";
import { postingsToLink, searches, writeLinks } from "@exporter/searches";
import type {
	Plugin,
	PluginContext,
	PollResult,
	SearchInput,
	SearchPlugin,
} from "@exporter/sources";
import { ApplicationFailure } from "@temporalio/common";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

const DAY_MS = 24 * 60 * 60 * 1000;

export type SearchRunDeps = {
	/** One read-write connection per worker. */
	db: PostgresJsDatabase;
	/** The loaded plugins; tests pass a fake one. */
	plugins: readonly Plugin[];
	/** Where plugins read their secrets. Default: `process.env`. */
	env?: Readonly<Record<string, string | undefined>>;
};

/** What the workflow needs to drive one run. */
export type LoadedRun = {
	runId: number;
	status: RunStatus;
	plugin: string;
	recordCap: number;
	/**
	 * What the plugin declares. When not `yes`, a provider-side failure
	 * counts the cap: the provider may bill records it did not deliver.
	 */
	enforcesRecordLimit: RecordLimit;
	/** Set when an earlier attempt of the workflow already triggered. */
	providerRunId: string | null;
	searchId: number;
	search: SearchInput;
	/**
	 * Ask the provider for postings since then (ISO time): the start of the
	 * last `ok` run of this search and plugin, minus one day (D40). Null asks
	 * for the search's whole maximum age; the plugin never goes further back.
	 */
	since: string | null;
};

export type StoreCounts = {
	fetched: number;
	invalid: number;
	stored: number;
	newPostings: number;
	newOrigins: number;
	/** The postings the records mapped to, each once. IDs only. */
	postingIds: number[];
};

export type LinkCounts = {
	/** Postings of the run that pass the search's rules. */
	linked: number;
	/** Links that did not exist before. */
	newLinks: number;
};

export type FinishInput = { runId: number; plugin: string } & FinishOutcome;

export type FinishOutcome =
	| {
			status: "ok" | "failed";
			recordsBilled: number;
			capHit: boolean;
			counts: NonNullable<RunOutcome["counts"]>;
			error: string | null;
			providerRunId: string | null;
	  }
	| {
			status: "unknown";
			counts?: NonNullable<RunOutcome["counts"]>;
			error: string | null;
	  };

/** A failure retrying cannot fix. */
function fatal(message: string): ApplicationFailure {
	return ApplicationFailure.nonRetryable(message, "SearchRunError");
}

/**
 * The `ApplicationFailure` type of a trigger the provider certainly did not
 * accept: no request was sent, or the provider refused it with a 4xx. The
 * workflow ends such a run `failed` with nothing billed.
 */
export const TRIGGER_NOT_ACCEPTED = "TriggerNotAccepted";

function notAccepted(message: string): ApplicationFailure {
	return ApplicationFailure.nonRetryable(message, TRIGGER_NOT_ACCEPTED);
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * The HTTP status a plugin error carries (a provider error such as
 * `BrightDataError` has `status`; 0 means no answer), or undefined.
 */
function httpStatus(error: unknown): number | undefined {
	const status = (error as { status?: unknown } | null)?.status;
	return typeof status === "number" ? status : undefined;
}

export function createSearchRunActivities(deps: SearchRunDeps) {
	const { db } = deps;
	const ctx = (): PluginContext => ({ env: deps.env ?? process.env });

	function searchPlugin(name: string): SearchPlugin & StorePlugin {
		const plugin = deps.plugins.find((p) => p.name === name);
		if (!plugin) throw fatal(`no plugin named ${name} is loaded`);
		if (plugin.kind !== "search") {
			throw fatal(`${name} is not a search plugin`);
		}
		return plugin as SearchPlugin & StorePlugin;
	}

	return {
		/**
		 * Reads the run and its search. Fails without retrying when the run or
		 * search is missing, the plugin is not loaded, or a variable the plugin
		 * needs is unset: then nothing was sent to the provider.
		 */
		async loadRun(runId: number): Promise<LoadedRun> {
			const [run] = await db.select().from(runs).where(eq(runs.id, runId));
			if (!run) throw fatal(`run ${runId} does not exist`);
			if (run.searchId === null) {
				throw fatal(`run ${runId} has no search`);
			}
			const [search] = await db
				.select()
				.from(searches)
				.where(eq(searches.id, run.searchId));
			if (!search) throw fatal(`search ${run.searchId} does not exist`);

			const loaded: LoadedRun = {
				runId,
				status: run.status,
				plugin: run.plugin,
				recordCap: run.recordCap,
				enforcesRecordLimit: "unknown",
				providerRunId: run.providerRunId,
				searchId: search.id,
				search: {
					identifier: search.identifier,
					title: search.title,
					...(search.location ? { location: search.location } : {}),
					remote: search.remote,
					maxAgeDays: search.maxAgeDays,
				},
				since: null,
			};
			if (run.status !== "running") return loaded;

			const plugin = searchPlugin(run.plugin);
			loaded.enforcesRecordLimit = plugin.enforcesRecordLimit;
			// The API refuses these before admission; this is the second check.
			const [row] = await db
				.select({ capExceededRunId: pluginsTable.capExceededRunId })
				.from(pluginsTable)
				.where(eq(pluginsTable.name, plugin.name));
			const refusal = unattendedRefusal(
				{
					name: plugin.name,
					enforcesRecordLimit: plugin.enforcesRecordLimit,
					capExceededRunId: row?.capExceededRunId ?? null,
				},
				run.startedBy,
			);
			if (refusal !== undefined) throw fatal(`${refusal}. Nothing was sent.`);
			const env = ctx().env;
			const missing = plugin.requiredEnv.filter((name) => !env[name]?.trim());
			if (missing.length > 0) {
				throw fatal(
					`Missing required environment variable: ${missing.join(", ")}`,
				);
			}

			const [last] = await db
				.select({ startedAt: runs.startedAt })
				.from(runs)
				.where(
					and(
						eq(runs.searchId, search.id),
						eq(runs.plugin, run.plugin),
						eq(runs.status, "ok"),
					),
				)
				.orderBy(desc(runs.startedAt))
				.limit(1);
			if (last) {
				loaded.since = new Date(
					last.startedAt.getTime() - DAY_MS,
				).toISOString();
			}
			return loaded;
		},

		/** Starts the provider run. The workflow calls it once, never again. */
		async trigger(input: {
			plugin: string;
			search: SearchInput;
			cap: number;
			since: string | null;
		}): Promise<string> {
			const plugin = searchPlugin(input.plugin);
			const since = input.since === null ? null : new Date(input.since);
			// `describeTrigger` checks the inputs the way `trigger` does, and
			// sends nothing.
			try {
				plugin.describeTrigger(input.search, input.cap, since, ctx());
			} catch (error) {
				throw notAccepted(`not sent: ${errorText(error)}`);
			}
			try {
				return await plugin.trigger(input.search, input.cap, since, ctx());
			} catch (error) {
				if (error instanceof Error && error.name === "AccessRefusedError") {
					throw notAccepted(`not sent: ${error.message}`);
				}
				const status = httpStatus(error);
				if (status !== undefined && status >= 400 && status < 500) {
					throw notAccepted(`refused by the provider: ${errorText(error)}`);
				}
				// No answer, a 5xx, or an answer without an ID: the provider may
				// have started a billed run.
				throw error;
			}
		},

		async saveProviderRunId(input: {
			runId: number;
			providerRunId: string;
		}): Promise<void> {
			await setProviderRunId(db, input.runId, input.providerRunId);
		},

		async poll(input: {
			plugin: string;
			providerRunId: string;
		}): Promise<PollResult> {
			return searchPlugin(input.plugin).poll(input.providerRunId, ctx());
		},

		/**
		 * Downloads the records through the plugin and stores them (origins,
		 * postings, jobs) as they arrive. Safe to repeat: the same records again
		 * add no rows. Returns counts and posting IDs, never records.
		 */
		async downloadAndStore(input: {
			runId: number;
			plugin: string;
			providerRunId: string;
		}): Promise<StoreCounts> {
			const plugin = searchPlugin(input.plugin);
			const result = await storeRecords(db, {
				plugin,
				runId: input.runId,
				records: plugin.download(input.providerRunId, ctx()),
			});
			return {
				fetched: result.fetched,
				invalid: result.invalid,
				stored: result.stored,
				newPostings: result.newPostings,
				newOrigins: result.newOrigins,
				postingIds: result.postingIds,
			};
		},

		/** Links the run's postings that pass the search's rules. Safe to repeat. */
		async link(input: {
			runId: number;
			searchId: number;
			postingIds: number[];
		}): Promise<LinkCounts> {
			const [search] = await db
				.select()
				.from(searches)
				.where(eq(searches.id, input.searchId));
			if (!search) throw fatal(`search ${input.searchId} does not exist`);
			if (input.postingIds.length === 0) return { linked: 0, newLinks: 0 };

			const rows = await db
				.select({
					id: postings.id,
					title: postings.title,
					workplace: postings.workplace,
					postedAt: postings.postedAt,
				})
				.from(postings)
				.where(inArray(postings.id, input.postingIds));
			const linked = postingsToLink(
				search,
				rows.map((row) => ({ ...row, fromFeed: false })),
				new Date(),
			);
			const newLinks = await writeLinks(db, {
				searchId: input.searchId,
				postingIds: linked.map((p) => p.id),
				runId: input.runId,
			});
			return { linked: linked.length, newLinks };
		},

		/**
		 * Finishes the run (only while it is `running`) and notes the outcome
		 * on the plugin's row. Safe to repeat.
		 */
		async finish(input: FinishInput): Promise<boolean> {
			const outcome: RunOutcome =
				input.status === "unknown"
					? { status: "unknown", counts: input.counts, error: input.error }
					: {
							status: input.status,
							recordsBilled: input.recordsBilled,
							capHit: input.capHit,
							counts: input.counts,
							error: input.error,
							providerRunId: input.providerRunId,
						};
			const finished = await finishRun(db, input.runId, outcome);
			if (finished) {
				await db
					.update(pluginsTable)
					.set(
						input.status === "ok"
							? // A success clears an earlier error, so the plugins table
								// does not keep showing a failure that has passed.
								{ lastSuccessAt: sql`now()`, lastError: null }
							: { lastError: input.error ?? input.status },
					)
					.where(eq(pluginsTable.name, input.plugin));
			}
			return finished;
		},
	};
}

export type SearchRunActivities = ReturnType<typeof createSearchRunActivities>;
