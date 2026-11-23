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
export const ORIGINS = ["yuri", "ai"] as const;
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
 * One fact or answer of Yuri's: "Full name", "Notice period", "Why do you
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
		/** Null until Yuri reviews it; only reviewed entries fill fields. */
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
