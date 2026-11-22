import {
	boolean,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
} from "drizzle-orm/pg-core";

export type Remote = "only" | "any";

/** A saved search. The source of truth for search schedules. */
export const searches = pgTable("searches", {
	id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
	title: text("title").notNull(),
	/**
	 * Hints for providers that take a location; never used to drop a posting.
	 * Empty means anywhere ("Worldwide").
	 */
	locations: text("locations").array().notNull().default([]),
	remote: text("remote").$type<Remote>().notNull(),
	/** Which sources a scheduled run covers; empty means all. */
	sources: text("sources").array().notNull().default([]),
	/** A cron expression; null means not scheduled. */
	schedule: text("schedule"),
	/** No column default: the default comes from the environment. */
	maxAgeDays: integer("max_age_days").notNull(),
	/** No column default: the default comes from the environment. */
	recordCap: integer("record_cap").notNull(),
	enabled: boolean("enabled").notNull().default(true),
	createdAt: timestamp("created_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
});

/** Which postings a search found, and the run that first linked each. */
export const searchPostings = pgTable(
	"search_postings",
	{
		searchId: integer("search_id")
			.notNull()
			.references(() => searches.id, { onDelete: "cascade" }),
		/**
		 * Refers to `postings.id` in `@exporter/postings`. A plain integer with
		 * no foreign key, because packages never import each other; the key can
		 * be added in the store's migrations.
		 */
		postingId: integer("posting_id").notNull(),
		/**
		 * Refers to `runs.id` in `@exporter/runs`; a plain integer for the same
		 * reason. Never changed once the link exists.
		 */
		firstRunId: integer("first_run_id").notNull(),
	},
	(table) => [primaryKey({ columns: [table.searchId, table.postingId] })],
);
