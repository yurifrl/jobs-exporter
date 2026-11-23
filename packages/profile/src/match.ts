// Which entry fits which field, and how an entry's value is copied into a
// field. Pure: no database. See "Matching is by key or exact label" and
// `submissions.setFields` in docs/designs/submission-manager-sm2.md.

import type { FieldType } from "./tables.ts";
import { type FieldValue, valueText } from "./values.ts";

/**
 * A label as the matcher compares it: lower case, trimmed, runs of spaces
 * collapsed, trailing `*`, `:` and `?` removed.
 */
export function normaliseLabel(label: string): string {
	return label
		.toLowerCase()
		.replace(/\s+/g, " ")
		.replace(/[\s*:?]+$/, "")
		.trim();
}

/** What copying needs to know about a field. */
export type CopyTarget = { type: FieldType; options: readonly string[] };

/** What copying needs to know about an entry. */
export type CopySource = { type: FieldType; value: FieldValue | null };

export type Copy =
	| { ok: true; value: FieldValue }
	| { ok: false; reason: string };

/**
 * The value an entry gives a field, or why it cannot. The same type copies as
 * is; a choice or multiple choice must name the field's options, ignoring
 * case (a field with no options takes any text, as `setFields` does), and
 * takes the option's own spelling. A text or long text field takes the text
 * form of an entry of another type. Any other pair is a mismatch.
 */
export function copyValue(field: CopyTarget, entry: CopySource): Copy {
	if (entry.value === null) return { ok: false, reason: "entry has no value" };
	if (field.type === entry.type) {
		if (field.type !== "choice" && field.type !== "multi_choice") {
			return { ok: true, value: entry.value };
		}
		const texts =
			field.type === "choice"
				? [entry.value.text ?? ""]
				: (entry.value.choices ?? []);
		const matched: string[] = [];
		for (const text of texts) {
			if (field.options.length === 0) {
				matched.push(text);
				continue;
			}
			const option = field.options.find(
				(o) => o.toLowerCase() === text.trim().toLowerCase(),
			);
			if (option === undefined) {
				return { ok: false, reason: "no matching option" };
			}
			matched.push(option);
		}
		return {
			ok: true,
			value:
				field.type === "choice"
					? { text: matched[0] ?? "" }
					: { choices: matched },
		};
	}
	if (field.type === "text" || field.type === "long_text") {
		const text = valueText(entry.type, entry.value);
		return text === null
			? { ok: false, reason: "entry has no value" }
			: { ok: true, value: { text } };
	}
	return { ok: false, reason: "type mismatch" };
}

/** What `suggestFor` reads of a field. */
export type MatchField = {
	id: number;
	label: string;
	type: FieldType;
	options: readonly string[];
	value: FieldValue | null;
	/** The key of the entry the field was filled from, or named. */
	profileKey: string | null;
};

/** What `suggestFor` reads of an entry. */
export type MatchEntry = {
	id: number;
	key: string;
	label: string;
	type: FieldType;
	position: number;
	value: FieldValue | null;
	reviewedAt: Date | null;
};

export type Match<E extends MatchEntry> = {
	fieldId: number;
	entry: E;
	matchedBy: "key" | "label";
};

/**
 * One entry at most for each field with no value. Only reviewed entries with
 * a value that can be copied into the field count. A key match (the field's
 * `profileKey` is the entry's key) wins over a label match; among label
 * matches the lowest position wins, then the lowest ID.
 */
export function suggestFor<E extends MatchEntry>(
	fields: readonly MatchField[],
	entries: readonly E[],
): Match<E>[] {
	const usable = entries.filter(
		(entry) => entry.reviewedAt !== null && entry.value !== null,
	);
	const byLabel = [...usable].sort(
		(a, b) => a.position - b.position || a.id - b.id,
	);
	const matches: Match<E>[] = [];
	for (const field of fields) {
		if (field.value !== null) continue;
		const fits = (entry: E) => copyValue(field, entry).ok;

		const byKey = usable.find(
			(entry) => entry.key === field.profileKey && fits(entry),
		);
		if (byKey) {
			matches.push({ fieldId: field.id, entry: byKey, matchedBy: "key" });
			continue;
		}
		const label = normaliseLabel(field.label);
		if (label === "") continue;
		const byName = byLabel.find(
			(entry) => normaliseLabel(entry.label) === label && fits(entry),
		);
		if (byName) {
			matches.push({ fieldId: field.id, entry: byName, matchedBy: "label" });
		}
	}
	return matches;
}
