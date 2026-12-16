import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
} from "drizzle-orm/pg-core";

/** A run's status. `unknown`: the trigger's outcome is not known. */
export type RunStatus = "running" | "ok" | "failed" | "refused" | "unknown";
export type RunKind = "search" | "feed_sync" | "local_link";
export type StartedBy = "page" | "cli" | "chat" | "mcp" | "schedule" | "agent";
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
	 * Null for a feed sync. Refers to `filters.id` in `@exporter/filters`;
	 * a plain integer here, because packages never import each other. The
	 * foreign key can be added in the store's migrations.
	 */
	filterId: integer("filter_id"),
	/**
	 * The custom set a search run was made for (`filter_source_sets.id` in
	 * `@exporter/filters`); null when the filter had no set on the source.
	 * A plain integer with no foreign key, so deleting a set never deletes or
	 * breaks run history: the run keeps the number it was made for, and the
	 * `since` of one set never reads the runs of another.
	 */
	setId: integer("set_id"),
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
	/** Linked to the filter though the title rule failed (search runs only). */
	loose: integer("loose").notNull().default(0),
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
	/**
	 * What the plugin declares it accepts, as JSON Schema (`customFields`,
	 * `settingsFields` in `@exporter/sources`), written by the worker at
	 * start so the API, which does not load plugins, can serve and check
	 * them. Null: the plugin declares none.
	 */
	customFieldsSchema: jsonb("custom_fields_schema").$type<JsonSchema>(),
	settingsFieldsSchema: jsonb("settings_fields_schema").$type<JsonSchema>(),
});

/** A JSON Schema document, as `z.toJSONSchema` writes it. */
export type JsonSchema = Record<string, unknown>;

/**
 * One row per source of a loaded plugin (`linkedin`, `greenhouse`). A source
 * is off until the user turns it on: a disabled source is never fetched, never
 * scheduled and not linked to filters. The worker adds a row, off, for each
 * source it loads (`recordPlugins`).
 */
export const sources = pgTable("sources", {
	/** The plugins' `source`, for example `linkedin`. */
	name: text("name").primaryKey(),
	enabled: boolean("enabled").notNull(),
	/**
	 * The values of the plugin's `settingsFields` (Greenhouse: which
	 * companies' boards to read); `{}` for a source with none.
	 */
	settings: jsonb("settings")
		.$type<Record<string, unknown>>()
		.notNull()
		.default({}),
});

/**
 * The spending limit (D72): one row, `id` 1. `monthly_record_ceiling` is the
 * most provider records paid sources (LinkedIn, Wellfound) may bill in a
 * calendar month; null means no monthly limit. Edited on the Sources page
 * (`budget.update`). Seeded with null by the migration; `readCeiling` treats
 * a missing row as null, so a database made without the migration still works.
 */
export const runBudget = pgTable(
	"run_budget",
	{
		id: integer("id").primaryKey().default(1),
		monthlyRecordCeiling: integer("monthly_record_ceiling"),
	},
	(t) => [
		check("run_budget_single_row_check", sql`${t.id} = 1`),
		check("run_budget_ceiling_check", sql`${t.monthlyRecordCeiling} >= 0`),
	],
);
