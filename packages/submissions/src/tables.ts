// The submission tables and the lists of allowed values. See "Tables" in
// docs/designs/submission-manager-sm1.md.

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

/** Where an application stands with the company (S31). */
export const STAGES = [
	"saved",
	"applied",
	"screening",
	"interviewing",
	"offer",
	"rejected",
	"withdrawn",
] as const;
export type Stage = (typeof STAGES)[number];

/** What a form field asks for (S28). */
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

/** One allowed value in SM1 (S36). */
export const APPLY_ACTIONS = ["not_started"] as const;
export type ApplyAction = (typeof APPLY_ACTIONS)[number];

/** Who wrote a value, or set a stage. */
export const ORIGINS = ["yuri", "ai"] as const;
export type Origin = (typeof ORIGINS)[number];

export const MONEY_PERIODS = ["hour", "month", "year"] as const;
export type MoneyPeriod = (typeof MONEY_PERIODS)[number];

/** Which part of a value a `submission_field_values` row holds. */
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

/** One job application. */
export const submissions = pgTable(
	"submissions",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		/**
		 * Refers to `postings.id` in `@exporter/postings`; null for a job with
		 * no stored posting (S24). A plain integer: the key is in the store's
		 * migrations.
		 */
		postingId: integer("posting_id"),
		/** Refers to `companies.id` in `@exporter/companies`; same reason. */
		companyId: integer("company_id"),
		/** Own copy, trimmed. */
		title: text("title").notNull(),
		/** Own copy, as written on the posting or by Yuri. */
		companyName: text("company_name").notNull(),
		/** Where the employer's form is. */
		formUrl: text("form_url"),
		applyAction: text("apply_action")
			.$type<ApplyAction>()
			.notNull()
			.default("not_started"),
		/** The CV as plain text (S30). */
		cvText: text("cv_text"),
		/**
		 * Refers to `cv_revisions.id` in `@exporter/cv`: the frozen revision
		 * attached to this submission. A plain integer, the key is in the
		 * store's migrations.
		 */
		cvRevisionId: integer("cv_revision_id"),
		note: text("note"),
		/** Never changed. */
		createdAt: at("created_at").notNull().defaultNow(),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("submissions_posting_id_idx").on(t.postingId),
		index("submissions_company_id_idx").on(t.companyId),
		check("submissions_form_url_check", sql`${t.formUrl} ~* '^https?://'`),
		check(
			"submissions_apply_action_check",
			sql`${t.applyAction} in (${quoted(APPLY_ACTIONS)})`,
		),
	],
);

/**
 * One row each time a submission enters a stage (S16). The current stage is
 * the row with the newest `entered_at`, then the highest `id`.
 */
export const submissionStages = pgTable(
	"submission_stages",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		submissionId: integer("submission_id")
			.notNull()
			.references(() => submissions.id, { onDelete: "cascade" }),
		stage: text("stage").$type<Stage>().notNull(),
		enteredAt: at("entered_at").notNull().defaultNow(),
		/** Free text for how the stage ended ("passed", "no reply"). */
		outcome: text("outcome"),
		note: text("note"),
		/**
		 * Refers to `company_people.id` in `@exporter/companies`; a plain
		 * integer, the key is in the store's migrations.
		 */
		personId: integer("person_id"),
		setBy: text("set_by").$type<Origin>().notNull(),
	},
	(t) => [
		index("submission_stages_submission_id_entered_at_idx").on(
			t.submissionId,
			t.enteredAt,
		),
		check(
			"submission_stages_stage_check",
			sql`${t.stage} in (${quoted(STAGES)})`,
		),
		check(
			"submission_stages_set_by_check",
			sql`${t.setBy} in (${quoted(ORIGINS)})`,
		),
	],
);

/** One question on the employer's form (S37). Its type never changes. */
export const submissionFields = pgTable(
	"submission_fields",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		submissionId: integer("submission_id")
			.notNull()
			.references(() => submissions.id, { onDelete: "cascade" }),
		/** The question as the form words it, trimmed, not blank. Not unique. */
		label: text("label").notNull(),
		type: text("type").$type<FieldType>().notNull(),
		required: boolean("required").notNull().default(false),
		/** Order on the page. Not unique; ties are ordered by `id`. */
		position: integer("position").notNull(),
		/** The form's own help text. */
		hint: text("hint"),
		/** Who wrote the current value; null while the field has no value. */
		valueOrigin: text("value_origin").$type<Origin>(),
		/** For example "from the CV"; null while the field has no value. */
		originNote: text("origin_note"),
		/**
		 * The key of the profile entry the value was copied from (S17). A plain
		 * text, not a foreign key: deleting or renaming an entry leaves it.
		 */
		profileKey: text("profile_key"),
		updatedAt: at("updated_at").notNull().defaultNow(),
	},
	(t) => [
		index("submission_fields_submission_id_position_idx").on(
			t.submissionId,
			t.position,
		),
		check(
			"submission_fields_type_check",
			sql`${t.type} in (${quoted(FIELD_TYPES)})`,
		),
		check(
			"submission_fields_value_origin_check",
			sql`${t.valueOrigin} is null or ${t.valueOrigin} in (${quoted(ORIGINS)})`,
		),
	],
);

/** The choices a `choice` or `multi_choice` field offers. */
export const submissionFieldOptions = pgTable(
	"submission_field_options",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		fieldId: integer("field_id")
			.notNull()
			.references(() => submissionFields.id, { onDelete: "cascade" }),
		/** Trimmed, not blank. */
		label: text("label").notNull(),
		/** The option's place in the list: 0, 1, 2, ... */
		position: integer("position").notNull(),
	},
	(t) => [
		index("submission_field_options_field_id_idx").on(t.fieldId, t.position),
		unique("submission_field_options_field_id_label_unique").on(
			t.fieldId,
			t.label,
		),
	],
);

/**
 * The value of a field, one plain value per row (S37). A field with no value
 * has no rows. `values.ts` maps a value to rows and back.
 */
export const submissionFieldValues = pgTable(
	"submission_field_values",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		fieldId: integer("field_id")
			.notNull()
			.references(() => submissionFields.id, { onDelete: "cascade" }),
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
		unique("submission_field_values_field_id_part_position_unique").on(
			t.fieldId,
			t.part,
			t.position,
		),
		check(
			"submission_field_values_part_check",
			sql`${t.part} in (${quoted(VALUE_PARTS)})`,
		),
		check(
			"submission_field_values_one_value_check",
			sql`num_nonnulls(${t.valueText}, ${t.valueNumber}, ${t.valueDate}, ${t.valueBoolean}) = 1`,
		),
	],
);
