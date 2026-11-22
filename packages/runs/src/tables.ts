import {
	boolean,
	integer,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";

/** A run's status. `unknown`: the trigger's outcome is not known. */
export type RunStatus = "running" | "ok" | "failed" | "refused" | "unknown";
export type RunKind = "search" | "feed_sync" | "local_link";
export type StartedBy = "page" | "cli" | "chat" | "mcp" | "schedule";
/**
 * Whether a plugin's provider bills no more than the cap: `yes`, `no` or
 * `unknown`, or `free` when nothing is billed at all (a free public feed;
 * proposed, PLAN.md after D57), as the plugin declares it
 * (`enforcesRecordLimit` in `@exporter/sources`).
 */
export type RecordLimit = "yes" | "no" | "unknown" | "free";

/**
 * One row per run of a plugin. While a run is `running` (or ends `unknown`)
 * it counts against the monthly ceiling at `record_cap`; once finished it
 * counts at `records_billed`.
 */
export const runs = pgTable("runs", {
	/** Also the workflow ID for on-demand runs. */
	id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
	/**
	 * Null for a feed sync. Refers to `searches.id` in `@exporter/searches`;
	 * a plain integer here, because packages never import each other. The
	 * foreign key can be added in the store's migrations.
	 */
	searchId: integer("search_id"),
	/** For example `linkedin.brightdata`. */
	plugin: text("plugin").notNull(),
	kind: text("kind").$type<RunKind>().notNull(),
	startedBy: text("started_by").$type<StartedBy>().notNull(),
	status: text("status").$type<RunStatus>().notNull(),
	providerRunId: text("provider_run_id"),
	/** The cap held while the run is unfinished. */
	recordCap: integer("record_cap").notNull(),
	/** Null until the run finishes. */
	recordsBilled: integer("records_billed"),
	capHit: boolean("cap_hit").notNull().default(false),
	/**
	 * The provider returned more records than the cap: it does not enforce
	 * the limit, and the run billed past what admission held.
	 */
	capExceeded: boolean("cap_exceeded").notNull().default(false),
	fetched: integer("fetched").notNull().default(0),
	invalid: integer("invalid").notNull().default(0),
	stored: integer("stored").notNull().default(0),
	linked: integer("linked").notNull().default(0),
	newPostings: integer("new_postings").notNull().default(0),
	error: text("error"),
	startedAt: timestamp("started_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
	finishedAt: timestamp("finished_at", { withTimezone: true }),
});

/** The plugins the worker loaded, and what happened on their last runs. */
export const plugins = pgTable("plugins", {
	/** `source.provider`, for example `linkedin.brightdata`. */
	name: text("name").primaryKey(),
	source: text("source").notNull(),
	provider: text("provider").notNull(),
	kind: text("kind").$type<"search" | "feed">().notNull(),
	/** Set when the plugin failed to load. */
	loadError: text("load_error"),
	lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
	lastError: text("last_error"),
	/**
	 * What the plugin declares, written by the worker at start. A plugin
	 * that failed to load has not declared it: `unknown`.
	 */
	enforcesRecordLimit: text("enforces_record_limit")
		.$type<RecordLimit>()
		.notNull()
		.default("unknown"),
	/**
	 * The first run whose provider returned more records than the cap. Set,
	 * the plugin runs only when attended, whatever it declares. The worker
	 * never clears it; clearing it is a manual decision.
	 */
	capExceededRunId: integer("cap_exceeded_run_id"),
});
