// The text form of a submission. See "The text form" in
// docs/designs/submission-manager-sm1.md.

import type { FieldType } from "./tables.ts";
import type { FieldValue } from "./values.ts";

/** What `renderText` reads. `getSubmission` returns this shape. */
export type TextSubmission = {
	title: string;
	companyName: string;
	formUrl: string | null;
	cvText: string | null;
	fields: readonly {
		id: number;
		label: string;
		type: FieldType;
		required: boolean;
		position: number;
		value: FieldValue | null;
	}[];
};

function valueText(type: FieldType, value: FieldValue | null): string {
	if (value === null) return "(empty)";
	switch (type) {
		case "text":
		case "long_text":
		case "link":
		case "choice":
			return value.text ?? "(empty)";
		case "multi_choice":
			return value.choices?.join("\n") ?? "(empty)";
		case "yes_no":
			return value.yesNo === undefined ? "(empty)" : value.yesNo ? "Yes" : "No";
		case "date":
			return value.date ?? "(empty)";
		case "money":
			if (
				value.amount === undefined ||
				value.currency === undefined ||
				value.period === undefined
			) {
				return "(empty)";
			}
			return `${value.amount} ${value.currency.toUpperCase()} per ${value.period}`;
		case "file":
			if (value.fileName === undefined) return "(empty)";
			return value.fileLocation === undefined
				? value.fileName
				: `${value.fileName} (${value.fileLocation})`;
	}
}

/**
 * The submission as plain text: title and company, the form link, each field
 * with its value in order, then the CV text. No trailing newline. Hints and
 * the note are left out.
 */
export function renderText(submission: TextSubmission): string {
	const header = [`${submission.title} at ${submission.companyName}`];
	if (submission.formUrl !== null && submission.formUrl !== "") {
		header.push(`Form: ${submission.formUrl}`);
	}

	const fields = [...submission.fields]
		.sort((a, b) => a.position - b.position || a.id - b.id)
		.map(
			(field) =>
				`${field.label}${field.required ? " (required)" : ""}\n${valueText(field.type, field.value)}`,
		);

	const blocks = [header.join("\n"), ...fields];
	if (submission.cvText !== null && submission.cvText.trim() !== "") {
		blocks.push(`CV\n${submission.cvText}`);
	}
	return blocks.join("\n\n");
}
