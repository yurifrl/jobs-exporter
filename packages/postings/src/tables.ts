// The `postings`, `posting_origins` and `jobs` tables. See "Data model" in
// docs/designs/exporter-v1.md.

import { sql } from "drizzle-orm";
import {
	check,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	unique,
} from "drizzle-orm/pg-core";
import type {
	DegreeRequirement,
	RemoteScope,
} from "./readers/eligibility.ts";
import type { DatePrecision, Workplace } from "./shape.ts";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** A job is the group of postings that share it. */
export const jobs = pgTable("jobs", {
	id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
	createdAt: at("created_at").notNull().defaultNow(),
});

/** One row per posting on one source. */
export const postings = pgTable(
	"postings",
	{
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
		// Derived when stored (derive.ts, D60 proposed).
		remoteScope: text("remote_scope")
			.$type<RemoteScope>()
			.notNull()
			.default("unknown"),
		requiresDegree: text("requires_degree")
			.$type<DegreeRequirement>()
			.notNull()
			.default("unknown"),
		/** The middle of the yearly pay in USD (readers/usd.ts); null when unknown. */
		payYearlyUsd: integer("pay_yearly_usd"),
	},
	(t) => [
		unique("postings_source_posting_unique").on(t.source, t.sourcePostingId),
		check(
			"postings_workplace_check",
			sql`${t.workplace} in ('remote', 'hybrid', 'onsite', 'unknown')`,
		),
		check(
			"postings_posted_precision_check",
			sql`${t.postedPrecision} in ('exact', 'day', 'relative')`,
		),
		check(
			"postings_remote_scope_check",
			sql`${t.remoteScope} in ('worldwide', 'americas', 'latam', 'brazil-ok', 'us-only', 'eu-only', 'other', 'unknown')`,
		),
		check(
			"postings_requires_degree_check",
			sql`${t.requiresDegree} in ('yes', 'no', 'unknown')`,
		),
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
		postingId: integer("posting_id").references(() => postings.id),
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
