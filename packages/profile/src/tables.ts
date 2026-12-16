// The profile tables and their lists of allowed values. See "Tables" in
// docs/designs/submission-manager-sm2.md.
//
// The field types and origins repeat the lists in `@exporter/submissions`,
// because packages never import each other;
// `apps/api/src/profile-lists.test.ts` keeps them equal.

import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	date,
	index,
	integer,
	numeric,
	pgTable,
	text,
	timestamp,
	unique,
} from "drizzle-orm/pg-core";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** What an entry holds (the same nine as a form field). */
export const FIELD_TYPES = [
	"text",
	"long_text",
	"choice",
	"multi_choice",
	"yes_no",
	"date",
	"link",
	"file",
	"money",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** Who wrote an entry's value. */
export const ORIGINS = ["user", "ai"] as const;
export type Origin = (typeof ORIGINS)[number];

export const MONEY_PERIODS = ["hour", "month", "year"] as const;
export type MoneyPeriod = (typeof MONEY_PERIODS)[number];

/** Which part of a value a `profile_entry_values` row holds. */
export const VALUE_PARTS = [
	"value",
	"amount",
	"currency",
	"period",
	"name",
	"location",
] as const;
export type ValuePart = (typeof VALUE_PARTS)[number];

/** `'a', 'b'` for a check constraint. */
const quoted = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

/**
 * One fact or answer of the user's: "Full name", "Notice period", "Why do you
 * want to work in SRE?". The key puts it in a section (`identity.full_name`).
 */
export const profileEntries = pgTable(
	"profile_entries",

	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/** `section.name`, more parts nest further. */
		key: text("key").notNull().unique(),
		/** Trimmed, not blank. For an answer, the question. */
		label: text("label").notNull(),
		/** Never changes. */
		type: text("type").$type<FieldType>().notNull(),
		/** Order inside the section. Not unique; ties are ordered by `id`. */
		position: integer("position").notNull(),
		/** Who wrote the current value, or created the entry without one. */
		origin: text("origin").$type<Origin>().notNull(),
		/** Where the value came from, for example "typed on the Acme form". */
		originNote: text("origin_note"),
		/**
		 * Refers to `submissions.id` in `@exporter/submissions`: the submission
		 * it was saved from. A plain integer, the key is in the store's
		 * migrations.
		 */
		sourceSubmissionId: integer("source_submission_id"),
		/** Null until the user reviews it; only reviewed entries fill fields. */
		reviewedAt: at("reviewed_at"),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},

	(t) => [
		check(
			"profile_entries_key_check",
			sql`${t.key} ~ '^[a-z0-9_]+([.][a-z0-9_]+)+$'`,
		),
		check(
			"profile_entries_type_check",
			sql`${t.type} in (${quoted(FIELD_TYPES)})`,
		),
		check(
			"profile_entries_origin_check",
			sql`${t.origin} in (${quoted(ORIGINS)})`,
		),
	],
);

/**
 * The value of an entry, one plain value per row, as for a field of a
 * submission. An entry with no value has no rows. `values.ts` maps a value to
 * rows and back.
 */
export const profileEntryValues = pgTable(
	"profile_entry_values",

	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		entryId: integer("entry_id")
			.notNull()
			.references(() => profileEntries.id, { onDelete: "cascade" }),
		part: text("part").$type<ValuePart>().notNull(),
		/** Order, for multiple choice. 0 otherwise. */
		position: integer("position").notNull().default(0),
		valueText: text("value_text"),
		/** At most 12 digits before the point and 2 after. */
		valueNumber: numeric("value_number", {
			precision: 14,
			scale: 2,
			mode: "number",
		}),
		/** `YYYY-MM-DD`, with no time zone shift. */
		valueDate: date("value_date", { mode: "string" }),
		valueBoolean: boolean("value_boolean"),
	},

	(t) => [
		unique("profile_entry_values_entry_id_part_position_unique").on(
			t.entryId,
			t.part,
			t.position,
		),
		check(
			"profile_entry_values_part_check",
			sql`${t.part} in (${quoted(VALUE_PARTS)})`,
		),
		check(
			"profile_entry_values_one_value_check",
			sql`num_nonnulls(${t.valueText}, ${t.valueNumber}, ${t.valueDate}, ${t.valueBoolean}) = 1`,
		),
	],
);

/**
 * The competencies a story can show (ST6), fixed: the common behavioural
 * rubrics. Technical depth is practised with checks and drills instead.
 */
export const COMPETENCIES = [
	"ownership",
	"leadership",
	"conflict",
	"failure",
	"ambiguity",
	"influence",
	"delivery",
	"mentoring",
	"prioritization",
	"customer-focus",
] as const;
export type Competency = (typeof COMPETENCIES)[number];

/**
 * A STAR story of the user's (ST6): the story bank. Under the reviewed rule of
 * the entries, stricter for AI callers: they write only unreviewed drafts. A
 * draft is never shown as theirs until they review it. `cv_item_id` refers to
 * `cv_items.id` (on delete set null), the key in the store's hand-written
 * migration.
 */
export const profileStories = pgTable(
	"profile_stories",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		title: text("title").notNull(),
		situation: text("situation").notNull(),
		task: text("task").notNull(),
		action: text("action").notNull(),
		result: text("result").notNull(),
		/** 1 to 4, distinct, from `COMPETENCIES`. */
		competencies: text("competencies").array().$type<Competency[]>().notNull(),
		cvItemId: integer("cv_item_id"),
		origin: text("origin").$type<Origin>().notNull(),
		/** Where an AI draft's words came from; required for `ai`. */
		originNote: text("origin_note"),
		/** Null until the user reviews it; only reviewed stories are used. */
		reviewedAt: at("reviewed_at"),
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("profile_stories_cv_item_id_idx").on(t.cvItemId),
		check(
			"profile_stories_title_check",
			sql`char_length(${t.title}) between 1 and 120`,
		),
		check(
			"profile_stories_situation_check",
			sql`char_length(${t.situation}) between 1 and 800`,
		),
		check(
			"profile_stories_task_check",
			sql`char_length(${t.task}) between 1 and 500`,
		),
		check(
			"profile_stories_action_check",
			sql`char_length(${t.action}) between 1 and 1500`,
		),
		check(
			"profile_stories_result_check",
			sql`char_length(${t.result}) between 1 and 800`,
		),
		check(
			"profile_stories_competencies_check",
			sql`cardinality(${t.competencies}) between 1 and 4 and ${t.competencies} <@ array[${quoted(COMPETENCIES)}]::text[]`,
		),
		check(
			"profile_stories_origin_check",
			sql`${t.origin} in (${quoted(ORIGINS)})`,
		),
		check(
			"profile_stories_origin_note_check",
			sql`char_length(${t.originNote}) between 1 and 300 and (${t.origin} = 'user' or ${t.originNote} is not null)`,
		),
	],
);

/**
 * One row per AI story draft created, so the daily cap counts creations, not
 * the drafts still there: an AI caller deleting its drafts, or the user editing
 * one into theirs, frees nothing that day. Rows from before the day start are
 * purged by the next AI draft.
 */
export const profileStoryDrafts = pgTable(
	"profile_story_drafts",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		createdAt: at("created_at").notNull().defaultNow(),
	},
	(t) => [index("profile_story_drafts_created_at_idx").on(t.createdAt)],
);
