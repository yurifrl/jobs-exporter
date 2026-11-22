import { sql } from "drizzle-orm";
import {
	boolean,
	integer,
	jsonb,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
} from "drizzle-orm/pg-core";

/** `remote` drops postings labelled on-site or hybrid; `any` drops nothing. */
export type FilterWorkplace = "remote" | "any";

/**
 * A filter (D72). The source of truth for filter schedules. A global filter
 * (`source` null) applies to every source that is on; one with `source` set
 * exists only on that source (the "accept everything" filter of a full-list
 * source, which has an empty title).
 */
export const filters = pgTable("filters", {
	id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
	/**
	 * Every word of it must appear in a posting's title. Empty only for the
	 * accept-everything filter of one source: a global filter has a title.
	 */
	title: text("title").notNull(),
	/** When `title` last changed (set on create); a fetch never reads runs older than it. */
	titleChangedAt: timestamp("title_changed_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
	/** Null for a global filter; else the one source the filter exists on. */
	source: text("source"),
	workplace: text("workplace").$type<FilterWorkplace>().notNull(),
	/** A cron expression; null means not scheduled. */
	schedule: text("schedule"),
	/** What to ask a paid provider for. No column default: it comes from the environment. */
	maxAgeDays: integer("max_age_days").notNull(),
	/** No column default: the default comes from the environment. */
	cap: integer("cap").notNull(),
	enabled: boolean("enabled").notNull().default(true),
	createdAt: timestamp("created_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
});

/**
 * Which postings a filter found, and the run that first linked each. `loose`:
 * a search plugin returned the posting for the filter although its title does
 * not match the filter's.
 */
export const filterPostings = pgTable(
	"filter_postings",
	{
		filterId: integer("filter_id")
			.notNull()
			.references(() => filters.id, { onDelete: "cascade" }),
		/**
		 * Refers to `raw_postings.id` in `@exporter/postings`. A plain integer with
		 * no foreign key, because packages never import each other; the key can
		 * be added in the store's migrations.
		 */
		postingId: integer("posting_id").notNull(),
		/**
		 * Refers to `runs.id` in `@exporter/runs`; a plain integer for the same
		 * reason. Never changed once the link exists.
		 */
		firstRunId: integer("first_run_id").notNull(),
		loose: boolean("loose").notNull().default(false),
	},
	(table) => [primaryKey({ columns: [table.filterId, table.postingId] })],
);

/**
 * A posting removed from a filter by hand (`filters.removePostings`). Linking
 * skips these pairs, so a removed posting stays removed.
 */
export const filterDismissals = pgTable(
	"filter_dismissals",
	{
		filterId: integer("filter_id")
			.notNull()
			.references(() => filters.id, { onDelete: "cascade" }),
		/**
		 * Refers to `raw_postings.id` in `@exporter/postings`; a plain integer,
		 * the key is in the store's migrations.
		 */
		postingId: integer("posting_id").notNull(),
		dismissedAt: timestamp("dismissed_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(table) => [primaryKey({ columns: [table.filterId, table.postingId] })],
);

/**
 * What differs on one source for one global filter, or for every one of them
 * (`filterId` null: the source-wide row, at most one per source): the values
 * of the plugin's `customFields` and the cap. See `resolveFetches` for how
 * the rows turn into fetches.
 */
export const filterSourceSets = pgTable(
	"filter_source_sets",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/** The plugins' `source`, for example `linkedin`. */
		source: text("source").notNull(),
		/** Null: applies to every global filter on the source. */
		filterId: integer("filter_id").references(() => filters.id, {
			onDelete: "cascade",
		}),
		/** Values of the plugin's `customFields`; `{}` takes its defaults. */
		custom: jsonb("custom")
			.$type<Record<string, unknown>>()
			.notNull()
			.default({}),
		/**
		 * The most records one fetch may bill; null takes the next level up. No
		 * upper limit here, and only for a source that bills per record.
		 */
		cap: integer("cap"),
		/** When `custom` last changed; a fetch never reads runs older than it. */
		changedAt: timestamp("changed_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(table) => [
		uniqueIndex("filter_source_sets_source_wide_idx")
			.on(table.source)
			.where(sql`${table.filterId} is null`),
	],
);
