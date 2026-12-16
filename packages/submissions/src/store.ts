// Database functions for submissions, their fields and their stages. See
// "Tables" and "Operations" in docs/designs/submission-manager-sm1.md.
//
// A missing row gives `null` or `false`, never an error the router must
// translate. A bad field input throws `FieldInputError`; a bad stage date
// throws `StageDateError`. Functions that write take the clock; none reads it.
// Nothing here reads another package's tables: the router joins them.

import { and, asc, count, desc, eq, inArray } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type {
	PostgresJsDatabase,
	PostgresJsQueryResultHKT,
} from "drizzle-orm/postgres-js";
import {
	FIELD_TYPES,
	type FieldType,
	type Origin,
	type Stage,
	submissionFieldOptions,
	submissionFields,
	submissionFieldValues,
	submissionStages,
	submissions,
} from "./tables.ts";
import {
	checkAgainstOptions,
	FieldInputError,
	type FieldValue,
	fromRows,
	toRows,
	type ValueRow,
} from "./values.ts";

/** A connection or a transaction handle. */
type Db = PgDatabase<PostgresJsQueryResultHKT>;

/**
 * A value of the submission changed: what an AI asked the user to review (state
 * `awaiting_approval`, SM4) is not what is there now, so the state is left.
 */
async function leaveApproval(db: Db, submissionId: number) {
	await db
		.update(submissions)
		.set({ applyAction: "not_started" })
		.where(
			and(
				eq(submissions.id, submissionId),
				eq(submissions.applyAction, "awaiting_approval"),
			),
		);
}

/** A stage date is not allowed: not a date, or after today. */
export class StageDateError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "StageDateError";
	}
}

export type StoredField = {
	id: number;
	label: string;
	type: FieldType;
	required: boolean;
	position: number;
	hint: string | null;
	/** Option labels in order; empty for types without options. */
	options: string[];
	value: FieldValue | null;
	valueOrigin: Origin | null;
	originNote: string | null;
	/** The key of the profile entry the value was copied from (S17). */
	profileKey: string | null;
	updatedAt: Date;
};

export type StoredStage = {
	id: number;
	stage: Stage;
	enteredAt: Date;
	outcome: string | null;
	note: string | null;
	personId: number | null;
	setBy: Origin;
};

export type StoredSubmission = typeof submissions.$inferSelect & {
	/** By position, then ID. */
	fields: StoredField[];
	/** Oldest first: by `enteredAt`, then ID. Never empty. */
	stages: StoredStage[];
	/** The stage of the newest row. */
	currentStage: Stage;
	/** When the current stage was entered. */
	stageEnteredAt: Date;
};

export type SubmissionSummary = Pick<
	typeof submissions.$inferSelect,
	| "id"
	| "postingId"
	| "companyId"
	| "title"
	| "companyName"
	| "formUrl"
	| "createdAt"
	| "updatedAt"
> & {
	currentStage: Stage;
	stageEnteredAt: Date;
};

export type CreateSubmissionInput = {
	postingId?: number | null;
	companyId?: number | null;
	title: string;
	companyName: string;
	formUrl?: string | null;
	cvText?: string | null;
	note?: string | null;
	/** Who sets the first stage row. */
	setBy: Origin;
};

/** Creates a submission and its `saved` stage row. Returns the ID. */
export async function createSubmission(
	db: PostgresJsDatabase,
	input: CreateSubmissionInput,
	now: Date,
): Promise<number> {
	return db.transaction(async (tx) => {
		const [created] = await tx
			.insert(submissions)
			.values({
				postingId: input.postingId ?? null,
				companyId: input.companyId ?? null,
				title: input.title.trim(),
				companyName: input.companyName.trim(),
				formUrl: input.formUrl ?? null,
				cvText: input.cvText ?? null,
				note: input.note ?? null,
				createdAt: now,
				updatedAt: now,
			})
			.returning({ id: submissions.id });
		if (!created) throw new Error("The submission was not stored.");
		await tx.insert(submissionStages).values({
			submissionId: created.id,
			stage: "saved",
			enteredAt: now,
			setBy: input.setBy,
		});
		return created.id;
	});
}

/** The fields of a submission, in order, with options and values. */
async function loadFields(
	db: Db,
	submissionId: number,
): Promise<StoredField[]> {
	const fieldRows = await db
		.select()
		.from(submissionFields)
		.where(eq(submissionFields.submissionId, submissionId))
		.orderBy(asc(submissionFields.position), asc(submissionFields.id));
	if (fieldRows.length === 0) return [];
	const ids = fieldRows.map((field) => field.id);

	const optionRows = await db
		.select()
		.from(submissionFieldOptions)
		.where(inArray(submissionFieldOptions.fieldId, ids))
		.orderBy(
			asc(submissionFieldOptions.fieldId),
			asc(submissionFieldOptions.position),
			asc(submissionFieldOptions.id),
		);
	const valueRows = await db
		.select()
		.from(submissionFieldValues)
		.where(inArray(submissionFieldValues.fieldId, ids))
		.orderBy(
			asc(submissionFieldValues.fieldId),
			asc(submissionFieldValues.part),
			asc(submissionFieldValues.position),
		);

	return fieldRows.map((field) => ({
		id: field.id,
		label: field.label,
		type: field.type,
		required: field.required,
		position: field.position,
		hint: field.hint,
		options: optionRows
			.filter((o) => o.fieldId === field.id)
			.map((o) => o.label),
		value: fromRows(
			field.type,
			valueRows.filter((v) => v.fieldId === field.id),
		),
		valueOrigin: field.valueOrigin,
		originNote: field.originNote,
		profileKey: field.profileKey,
		updatedAt: field.updatedAt,
	}));
}

/** The submission with its fields and stages, or `null` when missing. */
export async function getSubmission(
	db: Db,
	id: number,
): Promise<StoredSubmission | null> {
	const [row] = await db
		.select()
		.from(submissions)
		.where(eq(submissions.id, id));
	if (!row) return null;
	const fields = await loadFields(db, id);
	const stages = await db
		.select({
			id: submissionStages.id,
			stage: submissionStages.stage,
			enteredAt: submissionStages.enteredAt,
			outcome: submissionStages.outcome,
			note: submissionStages.note,
			personId: submissionStages.personId,
			setBy: submissionStages.setBy,
		})
		.from(submissionStages)
		.where(eq(submissionStages.submissionId, id))
		.orderBy(asc(submissionStages.enteredAt), asc(submissionStages.id));
	const current = stages[stages.length - 1];
	if (!current) throw new Error(`Submission ${id} has no stage row.`);
	return {
		...row,
		fields,
		stages,
		currentStage: current.stage,
		stageEnteredAt: current.enteredAt,
	};
}

/** The newest stage row of each submission: newest `entered_at`, then `id`. */
function currentStages(db: Db) {
	return db
		.selectDistinctOn([submissionStages.submissionId], {
			submissionId: submissionStages.submissionId,
			stage: submissionStages.stage,
			enteredAt: submissionStages.enteredAt,
		})
		.from(submissionStages)
		.orderBy(
			submissionStages.submissionId,
			desc(submissionStages.enteredAt),
			desc(submissionStages.id),
		)
		.as("current_stage");
}

export type ListSubmissionsQuery = {
	/** Keeps submissions whose current stage is this one. */
	stage?: Stage;
	companyId?: number;
	postingId?: number;
	page: number;
	limit: number;
};

/**
 * Submission summaries, the newest current stage first, ties by ID, highest
 * first. `total` counts every match, not only the page.
 */
export async function listSubmissions(
	db: Db,
	query: ListSubmissionsQuery,
): Promise<{ submissions: SubmissionSummary[]; total: number }> {
	const current = currentStages(db);
	const where = and(
		query.stage === undefined ? undefined : eq(current.stage, query.stage),
		query.companyId === undefined
			? undefined
			: eq(submissions.companyId, query.companyId),
		query.postingId === undefined
			? undefined
			: eq(submissions.postingId, query.postingId),
	);
	const rows = await db
		.select({
			id: submissions.id,
			postingId: submissions.postingId,
			companyId: submissions.companyId,
			title: submissions.title,
			companyName: submissions.companyName,
			formUrl: submissions.formUrl,
			currentStage: current.stage,
			stageEnteredAt: current.enteredAt,
			createdAt: submissions.createdAt,
			updatedAt: submissions.updatedAt,
		})
		.from(submissions)
		.innerJoin(current, eq(current.submissionId, submissions.id))
		.where(where)
		.orderBy(desc(current.enteredAt), desc(submissions.id))
		.limit(query.limit)
		.offset((query.page - 1) * query.limit);
	const [counted] = await db
		.select({ n: count() })
		.from(submissions)
		.innerJoin(current, eq(current.submissionId, submissions.id))
		.where(where);
	return { submissions: rows, total: counted?.n ?? 0 };
}

/** The first `cap` submissions of a company, as `listSubmissions` orders them. */
export async function listCompanySubmissions(
	db: Db,
	companyId: number,
	cap: number,
): Promise<{ submissions: SubmissionSummary[]; total: number }> {
	return listSubmissions(db, { companyId, page: 1, limit: cap });
}

/** An omitted key leaves the value; `null` clears it where allowed. */
export type SubmissionChanges = {
	title?: string;
	companyName?: string;
	formUrl?: string | null;
	companyId?: number | null;
	/** The stored posting (`raw_postings.id`); the router checks it exists. */
	postingId?: number | null;
	cvText?: string | null;
	/** The `@exporter/cv` revision attached; the router sets it, with `cvText`. */
	cvRevisionId?: number | null;
	/** The letter (S62). Set, it is trimmed and its time moves; null clears both. */
	coverLetter?: string | null;
	note?: string | null;
};

/**
 * Changes a submission's own columns. Returns the row, or `null` when it is
 * missing. Writes nothing, `updated_at` included, when no value differs.
 */
export async function updateSubmission(
	db: Db,
	id: number,
	changes: SubmissionChanges,
	now: Date,
): Promise<typeof submissions.$inferSelect | null> {
	const [current] = await db
		.select()
		.from(submissions)
		.where(eq(submissions.id, id));
	if (!current) return null;

	const set: Partial<typeof submissions.$inferInsert> = {};
	for (const key of ["title", "companyName"] as const) {
		const value = changes[key]?.trim();
		if (value !== undefined && value !== current[key]) set[key] = value;
	}
	for (const key of [
		"formUrl",
		"companyId",
		"postingId",
		"cvText",
		"cvRevisionId",
		"note",
	] as const) {
		const value = changes[key];
		if (value !== undefined && value !== current[key]) {
			Object.assign(set, { [key]: value });
		}
	}
	// The letter and its time move together, so the check constraint holds.
	if (changes.coverLetter !== undefined) {
		const text = changes.coverLetter?.trim() ?? null;
		if (text !== current.coverLetter) {
			set.coverLetter = text;
			set.coverLetterUpdatedAt = text === null ? null : now;
		}
	}
	if (Object.keys(set).length === 0) return current;

	const [updated] = await db
		.update(submissions)
		.set({ ...set, updatedAt: now })
		.where(eq(submissions.id, id))
		.returning();
	// The link, the CV and the letter are part of what the user reviews.
	if ("formUrl" in set || "cvRevisionId" in set || "coverLetter" in set) {
		await leaveApproval(db, id);
	}
	return updated ?? current;
}

/** Deletes a submission; fields, options, values and stages go by cascade. */
export async function deleteSubmission(db: Db, id: number): Promise<boolean> {
	const deleted = await db
		.delete(submissions)
		.where(eq(submissions.id, id))
		.returning({ id: submissions.id });
	return deleted.length > 0;
}

/** One item of `setFields`. See the rules of `submissions.setFields`. */
export type FieldItem = {
	id?: number;
	label?: string;
	type?: FieldType;
	required?: boolean;
	position?: number;
	hint?: string | null;
	options?: string[];
	value?: FieldValue | null;
	originNote?: string | null;
	/**
	 * The key of the profile entry the value was copied from. A new value
	 * without it clears the link; a cleared value clears it too.
	 */
	profileKey?: string | null;
	overwrite?: boolean;
};

export type SkippedField = { id: number; label: string; reason: string };

export type SetFieldsInput = {
	submissionId: number;
	items: readonly FieldItem[];
	/** Who wrote the values this call changes. */
	origin: Origin;
	/** True for the callers `mcp` and `chat`: keep values the user typed. */
	protectUserValues: boolean;
	now: Date;
};

const SKIP_REASON =
	"The user typed this value; send overwrite: true on the field to replace it.";

const lower = (text: string) => text.trim().toLowerCase();

const rowsKey = (rows: readonly ValueRow[]) =>
	JSON.stringify(
		rows
			.map((r) => [
				r.part,
				r.position,
				r.valueText,
				r.valueNumber,
				r.valueDate,
				r.valueBoolean,
			])
			.sort(),
	);

/** Runs `check`, and names the field in what it throws. */
function named<T>(name: string, check: () => T): T {
	try {
		return check();
	} catch (error) {
		if (error instanceof FieldInputError) {
			throw new FieldInputError(`${name}: ${error.message}`);
		}
		throw error;
	}
}

type Planned = {
	item: FieldItem;
	/** `Field "Label"` or `Item 3`. */
	name: string;
	/** The stored field this item changes; null when it creates one. */
	target: StoredField | null;
};

/** Rules 2 to 4: which stored field each item changes, or creates. */
function plan(existing: readonly StoredField[], items: readonly FieldItem[]) {
	const byId = new Map(existing.map((field) => [field.id, field]));
	const seenIds = new Set<number>();
	const seenLabels = new Set<string>();

	return items.map((item, index): Planned => {
		const label = item.label?.trim();
		const name = label ? `Field "${label}"` : `Item ${index + 1}`;
		if (item.label !== undefined && label === "") {
			throw new FieldInputError(`${name}: the label must not be blank.`);
		}

		let target: StoredField | null = null;
		if (item.id !== undefined) {
			target = byId.get(item.id) ?? null;
			if (!target) {
				throw new FieldInputError(
					`${name}: field ${item.id} is not a field of this submission.`,
				);
			}
		} else {
			if (label === undefined) {
				throw new FieldInputError(
					`${name}: a label is required to find or create a field.`,
				);
			}
			const key = lower(label);
			if (seenLabels.has(key)) {
				throw new FieldInputError(
					`${name}: two items without an id have the same label.`,
				);
			}
			seenLabels.add(key);
			const matches = existing.filter((field) => lower(field.label) === key);
			if (matches.length > 1) {
				throw new FieldInputError(
					`${name}: more than one field has this label; send an id.`,
				);
			}
			target = matches[0] ?? null;
		}
		if (target) {
			if (seenIds.has(target.id)) {
				throw new FieldInputError(
					`${name}: the same field appears twice in one call.`,
				);
			}
			seenIds.add(target.id);
		}
		return { item, name, target };
	});
}

/** Rule 6: the trimmed options of an item, checked. */
function checkOptions(name: string, type: FieldType, options: string[]) {
	if (type !== "choice" && type !== "multi_choice") {
		throw new FieldInputError(
			`${name}: options only belong to a choice or multi_choice field.`,
		);
	}
	const trimmed = options.map((option) => option.trim());
	if (trimmed.some((option) => option === "")) {
		throw new FieldInputError(`${name}: an option must not be blank.`);
	}
	if (new Set(trimmed).size !== trimmed.length) {
		throw new FieldInputError(`${name}: an option is repeated.`);
	}
	return trimmed;
}

async function replaceOptions(db: Db, fieldId: number, options: string[]) {
	await db
		.delete(submissionFieldOptions)
		.where(eq(submissionFieldOptions.fieldId, fieldId));
	if (options.length === 0) return;
	await db
		.insert(submissionFieldOptions)
		.values(options.map((label, position) => ({ fieldId, label, position })));
}

async function replaceValue(db: Db, fieldId: number, rows: ValueRow[]) {
	await db
		.delete(submissionFieldValues)
		.where(eq(submissionFieldValues.fieldId, fieldId));
	if (rows.length === 0) return;
	await db
		.insert(submissionFieldValues)
		.values(rows.map((row) => ({ fieldId, ...row })));
}

/**
 * The rules 1 to 11 of `submissions.setFields`, in one transaction: adds and
 * updates fields, never removes one. Returns the submission's whole field
 * list and the values skipped, or `null` when the submission is missing.
 * Throws `FieldInputError` for any item problem; nothing is written then.
 */
export async function setFields(
	db: PostgresJsDatabase,
	input: SetFieldsInput,
): Promise<{ fields: StoredField[]; skipped: SkippedField[] } | null> {
	const { submissionId, origin, now } = input;

	return db.transaction(async (tx) => {
		const [locked] = await tx
			.select({ id: submissions.id })
			.from(submissions)
			.where(eq(submissions.id, submissionId))
			.for("update");
		if (!locked) return null;

		const existing = await loadFields(tx, submissionId);
		const planned = plan(existing, input.items);
		const skipped: SkippedField[] = [];
		let lastPosition = existing.reduce(
			(most, field) => Math.max(most, field.position),
			-1,
		);
		let changed = false;

		for (const { item, name, target } of planned) {
			const hasValue = item.value !== undefined;

			if (!target) {
				const label = item.label?.trim();
				if (label === undefined || item.type === undefined) {
					throw new FieldInputError(
						`${name}: a label and a type are required to create a field.`,
					);
				}
				if (!FIELD_TYPES.includes(item.type)) {
					throw new FieldInputError(`${name}: unknown type "${item.type}".`);
				}
				const options = item.options
					? checkOptions(name, item.type, item.options)
					: [];
				const { type, value } = item;
				const rows =
					value == null
						? []
						: named(name, () => {
								const stored = toRows(type, value);
								checkAgainstOptions(type, value, options);
								return stored;
							});
				if (item.hint != null && item.hint.trim() === "") {
					throw new FieldInputError(`${name}: the hint must not be blank.`);
				}
				const position = item.position ?? lastPosition + 1;
				lastPosition = Math.max(lastPosition, position);

				const [created] = await tx
					.insert(submissionFields)
					.values({
						submissionId,
						label,
						type: item.type,
						required: item.required ?? false,
						position,
						hint: item.hint ?? null,
						valueOrigin: rows.length > 0 ? origin : null,
						originNote: rows.length > 0 ? (item.originNote ?? null) : null,
						profileKey: item.profileKey ?? null,
						updatedAt: now,
					})
					.returning({ id: submissionFields.id });
				if (!created) throw new Error("The field was not stored.");
				await replaceOptions(tx, created.id, options);
				await replaceValue(tx, created.id, rows);
				changed = true;
				continue;
			}

			// An existing field.
			if (item.type !== undefined && item.type !== target.type) {
				throw new FieldInputError(`${name}: a field's type cannot change.`);
			}
			if (item.hint != null && item.hint.trim() === "") {
				throw new FieldInputError(`${name}: the hint must not be blank.`);
			}
			const set: Partial<typeof submissionFields.$inferInsert> = {};
			// Found by label: the stored spelling stays. Found by id: it is renamed.
			if (item.id !== undefined && item.label !== undefined) {
				const label = item.label.trim();
				if (label !== target.label) set.label = label;
			}
			if (item.required !== undefined && item.required !== target.required) {
				set.required = item.required;
			}
			if (item.position !== undefined && item.position !== target.position) {
				set.position = item.position;
			}
			if (item.hint !== undefined && item.hint !== target.hint) {
				set.hint = item.hint;
			}
			if (item.position !== undefined) {
				lastPosition = Math.max(lastPosition, item.position);
			}

			let fieldChanged = false;
			let options = target.options;
			if (item.options !== undefined) {
				const next = checkOptions(name, target.type, item.options);
				if (JSON.stringify(next) !== JSON.stringify(target.options)) {
					await replaceOptions(tx, target.id, next);
					options = next;
					fieldChanged = true;
				}
			}

			const label = set.label ?? target.label;
			const skip =
				input.protectUserValues &&
				target.valueOrigin === "user" &&
				hasValue &&
				item.overwrite !== true;
			if (skip) {
				skipped.push({ id: target.id, label, reason: SKIP_REASON });
			} else if (item.value === null) {
				if (target.value !== null) {
					await replaceValue(tx, target.id, []);
					set.valueOrigin = null;
					set.originNote = null;
					set.profileKey = item.profileKey ?? null;
					fieldChanged = true;
				}
			} else if (item.value !== undefined) {
				const value = item.value;
				const rows = named(name, () => {
					const stored = toRows(target.type, value);
					checkAgainstOptions(target.type, value, options);
					return stored;
				});
				const same =
					target.value !== null &&
					rowsKey(rows) === rowsKey(toRows(target.type, target.value));
				if (!same) {
					await replaceValue(tx, target.id, rows);
					set.valueOrigin = origin;
					set.originNote = item.originNote ?? null;
					set.profileKey = item.profileKey ?? null;
					fieldChanged = true;
				} else if (
					item.originNote !== undefined &&
					item.originNote !== target.originNote
				) {
					set.originNote = item.originNote;
				}
			} else if (
				item.originNote !== undefined &&
				target.value !== null &&
				item.originNote !== target.originNote
			) {
				set.originNote = item.originNote;
			}

			// A link given without a new value: record or clear it.
			if (
				!skip &&
				set.profileKey === undefined &&
				item.profileKey !== undefined &&
				item.profileKey !== target.profileKey
			) {
				set.profileKey = item.profileKey;
			}

			if (fieldChanged || Object.keys(set).length > 0) {
				await tx
					.update(submissionFields)
					.set({ ...set, updatedAt: now })
					.where(eq(submissionFields.id, target.id));
				changed = true;
			}
		}

		if (changed) {
			await tx
				.update(submissions)
				.set({ updatedAt: now })
				.where(eq(submissions.id, submissionId));
			await leaveApproval(tx, submissionId);
		}
		return { fields: await loadFields(tx, submissionId), skipped };
	});
}

/** Removes a field of the submission. The others keep their positions. */
export async function deleteField(
	db: PostgresJsDatabase,
	submissionId: number,
	fieldId: number,
	now: Date,
): Promise<boolean> {
	return db.transaction(async (tx) => {
		const deleted = await tx
			.delete(submissionFields)
			.where(
				and(
					eq(submissionFields.id, fieldId),
					eq(submissionFields.submissionId, submissionId),
				),
			)
			.returning({ id: submissionFields.id });
		if (deleted.length === 0) return false;
		await tx
			.update(submissions)
			.set({ updatedAt: now })
			.where(eq(submissions.id, submissionId));
		await leaveApproval(tx, submissionId);
		return true;
	});
}

/** Today's date, `YYYY-MM-DD`, in the time zone. */
function todayIn(timeZone: string, now: Date): string {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(now);
	const part = (type: string) =>
		parts.find((p) => p.type === type)?.value ?? "";
	return `${part("year")}-${part("month")}-${part("day")}`;
}

export type AddStageInput = {
	submissionId: number;
	stage: Stage;
	/** `YYYY-MM-DD`. Without it the stage is entered now. */
	date?: string;
	outcome?: string | null;
	note?: string | null;
	personId?: number | null;
	setBy: Origin;
	now: Date;
	/** The app's time zone, which decides what "today" is. */
	timeZone: string;
};

/**
 * Adds a stage row. A date after today throws `StageDateError`; today's date
 * stores `now`; an earlier date stores 12:00 UTC of that day, so it is history
 * unless the submission has no newer row. `null` when the submission is
 * missing.
 */
export async function addStage(
	db: PostgresJsDatabase,
	input: AddStageInput,
): Promise<StoredStage | null> {
	let enteredAt = input.now;
	if (input.date !== undefined) {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
			throw new StageDateError(`"${input.date}" is not a date (YYYY-MM-DD).`);
		}
		const today = todayIn(input.timeZone, input.now);
		if (input.date > today) {
			throw new StageDateError(
				`The date ${input.date} is after today (${today}).`,
			);
		}
		if (input.date < today) {
			enteredAt = new Date(`${input.date}T12:00:00Z`);
			if (Number.isNaN(enteredAt.getTime())) {
				throw new StageDateError(`"${input.date}" is not a real date.`);
			}
		}
	}

	return db.transaction(async (tx) => {
		const [locked] = await tx
			.select({ id: submissions.id })
			.from(submissions)
			.where(eq(submissions.id, input.submissionId))
			.for("update");
		if (!locked) return null;
		const [created] = await tx
			.insert(submissionStages)
			.values({
				submissionId: input.submissionId,
				stage: input.stage,
				enteredAt,
				outcome: input.outcome ?? null,
				note: input.note ?? null,
				personId: input.personId ?? null,
				setBy: input.setBy,
			})
			.returning({
				id: submissionStages.id,
				stage: submissionStages.stage,
				enteredAt: submissionStages.enteredAt,
				outcome: submissionStages.outcome,
				note: submissionStages.note,
				personId: submissionStages.personId,
				setBy: submissionStages.setBy,
			});
		if (!created) throw new Error("The stage was not stored.");
		await tx
			.update(submissions)
			.set({ updatedAt: input.now })
			.where(eq(submissions.id, input.submissionId));
		return created;
	});
}

/**
 * Removes a stage row. `"last"` when it is the submission's only row (kept),
 * `"missing"` when the submission, or a stage row of it with that ID, does
 * not exist.
 */
export async function deleteStage(
	db: PostgresJsDatabase,
	submissionId: number,
	stageId: number,
	now: Date,
): Promise<"deleted" | "missing" | "last"> {
	return db.transaction(async (tx) => {
		const [locked] = await tx
			.select({ id: submissions.id })
			.from(submissions)
			.where(eq(submissions.id, submissionId))
			.for("update");
		if (!locked) return "missing";
		const rows = await tx
			.select({ id: submissionStages.id })
			.from(submissionStages)
			.where(eq(submissionStages.submissionId, submissionId));
		if (!rows.some((row) => row.id === stageId)) return "missing";
		if (rows.length === 1) return "last";
		await tx.delete(submissionStages).where(eq(submissionStages.id, stageId));
		await tx
			.update(submissions)
			.set({ updatedAt: now })
			.where(eq(submissions.id, submissionId));
		return "deleted";
	});
}

/** Clears `company_id` where it names this company. Returns the rows changed. */
export async function clearCompany(db: Db, companyId: number): Promise<number> {
	const cleared = await db
		.update(submissions)
		.set({ companyId: null })
		.where(eq(submissions.companyId, companyId))
		.returning({ id: submissions.id });
	return cleared.length;
}

/** Clears `person_id` on stage rows that name any of these people. */
export async function clearPeople(
	db: Db,
	personIds: readonly number[],
): Promise<number> {
	if (personIds.length === 0) return 0;
	const cleared = await db
		.update(submissionStages)
		.set({ personId: null })
		.where(inArray(submissionStages.personId, [...personIds]))
		.returning({ id: submissionStages.id });
	return cleared.length;
}
