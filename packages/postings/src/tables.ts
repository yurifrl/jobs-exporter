// The `raw_postings`, `posting_origins` and `jobs` tables and the `postings`
// view (D72). See "Data model" in docs/designs/exporter-v1.md.

import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	integer,
	jsonb,
	pgTable,
	pgView,
	text,
	timestamp,
	unique,
} from "drizzle-orm/pg-core";
import type { RemoteScope } from "./readers/eligibility.ts";
import type { DatePrecision, Workplace } from "./shape.ts";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** A job is the group of postings that share it. */
export const jobs = pgTable("jobs", {
	id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
	createdAt: at("created_at").notNull().defaultNow(),
});

/** The columns of `raw_postings`, and of the `postings` view over it. */
function postingColumns() {
	return {
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		source: text("source").notNull(),
		sourcePostingId: text("source_posting_id").notNull(),
		jobId: integer("job_id")
			.notNull()
			.references(() => jobs.id),
		url: text("url").notNull(),
		applyUrl: text("apply_url"),
		title: text("title").notNull(),
		company: text("company").notNull(),
		locationText: text("location_text"),
		workplace: text("workplace").$type<Workplace>().notNull(),
		postedAt: at("posted_at"),
		postedPrecision: text("posted_precision").$type<DatePrecision>(),
		payMin: integer("pay_min"),
		payMax: integer("pay_max"),
		payCurrency: text("pay_currency"),
		payText: text("pay_text"),
		description: text("description").notNull(),
		firstSeenAt: at("first_seen_at").notNull(),
		lastSeenAt: at("last_seen_at").notNull(),
		// Derived when stored (derive.ts, D64 proposed).
		remoteScope: text("remote_scope")
			.$type<RemoteScope>()
			.notNull()
			.default("unknown"),
		/** The middle of the yearly pay in USD (readers/usd.ts); null when unknown. */
		payYearlyUsd: integer("pay_yearly_usd"),
		/** Kept by hand: never expired (`retention.ts`). */
		keep: boolean("keep").notNull().default(false),
		/**
		 * Set when the row expired (`expirePostings`): its description, origins
		 * and filter links are gone, the row itself is kept. Null for a live
		 * row. The `postings` view leaves expired rows out.
		 */
		expiredAt: at("expired_at"),
	};
}

/**
 * One row per posting on one source, whatever fetched it (D72). Only fetching
 * and matching read this table; people and the AI read the `postings` view.
 */
export const rawPostings = pgTable("raw_postings", postingColumns(), (t) => [
	unique("raw_postings_source_posting_unique").on(t.source, t.sourcePostingId),
	check(
		"raw_postings_workplace_check",
		sql`${t.workplace} in ('remote', 'hybrid', 'onsite', 'unknown')`,
	),
	check(
		"raw_postings_posted_precision_check",
		sql`${t.postedPrecision} in ('exact', 'day', 'relative')`,
	),
	check(
		"raw_postings_remote_scope_check",
		sql`${t.remoteScope} in ('worldwide', 'americas', 'latam', 'brazil-ok', 'us-only', 'eu-only', 'other', 'unknown')`,
	),
]);

/**
 * The `postings` view (D72), declared for typed queries only: it is created
 * by `POSTINGS_VIEW_SQL` in `@exporter/store` (the migration and the test
 * databases), not by drizzle-kit. Every `raw_postings` row that at least one
 * enabled filter links to, one row per posting, with the IDs of those
 * filters in `filter_ids`. People and the AI read this; fetching and
 * matching read `raw_postings`.
 */
export const postings = pgView("postings", {
	...postingColumns(),
	/** The enabled filters that link the posting, ascending. */
	filterIds: integer("filter_ids").array().notNull(),
}).existing();

/**
 * The retention setting (D72): one row, `id` 1. A raw row not seen for
 * `ttl_days` days is expired by the sweep (`retention.ts`). Seeded with 7 by
 * the migration; `readTtlDays` falls back to the default when the row is
 * missing, so a database made without the migration still works.
 */
export const rawRetention = pgTable(
	"raw_retention",
	{
		id: integer("id").primaryKey().default(1),
		ttlDays: integer("ttl_days").notNull().default(7),
	},
	(t) => [
		check("raw_retention_single_row_check", sql`${t.id} = 1`),
		check("raw_retention_ttl_days_check", sql`${t.ttlDays} between 1 and 365`),
	],
);

/**
 * One row per distinct payload received. A record with no usable ID is kept
 * with a null `source_posting_id` and `posting_id`. Nulls count as equal in
 * the unique key, so the same unusable record twice is still one row.
 */
export const postingOrigins = pgTable(
	"posting_origins",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		plugin: text("plugin").notNull(),
		sourcePostingId: text("source_posting_id"),
		/** Over the payload without the fields the plugin lists as volatile. */
		contentHash: text("content_hash").notNull(),
		postingId: integer("posting_id").references(() => rawPostings.id),
		/** The run that first received it. `runs` belongs to `@exporter/runs`, so there is no foreign key. */
		runId: integer("run_id").notNull(),
		payload: jsonb("payload").notNull(),
		fetchedAt: at("fetched_at").notNull(),
	},
	(t) => [
		unique("posting_origins_payload_unique")
			.on(t.plugin, t.sourcePostingId, t.contentHash)
			.nullsNotDistinct(),
	],
);
