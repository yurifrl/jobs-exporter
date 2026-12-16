import { describe, expect, it } from "vitest";
import { renderText, type TextSubmission } from "./text.ts";

type Field = TextSubmission["fields"][number];

const field = (overrides: Partial<Field> & Pick<Field, "label">): Field => ({
	id: 1,
	type: "text",
	required: false,
	position: 0,
	value: null,
	...overrides,
});

const EXAMPLE_FIELDS: Field[] = [
	field({
		id: 1,
		position: 0,
		label: "Full name",
		type: "text",
		required: true,
		value: { text: "Alex Example" },
	}),
	field({
		id: 2,
		position: 1,
		label: "Why do you want this role?",
		type: "long_text",
		required: true,
		value: {
			text: "I run Kubernetes platforms for a living.\nI want to work on reliability at your scale.",
		},
	}),
	field({
		id: 3,
		position: 2,
		label: "Where do you live?",
		type: "choice",
		value: { text: "Brazil" },
	}),
	field({
		id: 4,
		position: 3,
		label: "Which clouds have you used?",
		type: "multi_choice",
		value: { choices: ["AWS", "GCP"] },
	}),
	field({
		id: 5,
		position: 4,
		label: "Do you need visa sponsorship?",
		type: "yes_no",
		required: true,
		value: { yesNo: false },
	}),
	field({
		id: 6,
		position: 5,
		label: "Earliest start date",
		type: "date",
		value: { date: "2026-12-14" },
	}),
	field({
		id: 7,
		position: 6,
		label: "Portfolio or GitHub link",
		type: "link",
		value: null,
	}),
	field({
		id: 8,
		position: 7,
		label: "Resume",
		type: "file",
		value: {
			fileName: "resume.pdf",
			fileLocation: "/Users/alex/Documents/resume.pdf",
		},
	}),
	field({
		id: 9,
		position: 8,
		label: "Expected salary",
		type: "money",
		required: true,
		value: { amount: 150000, currency: "USD", period: "year" },
	}),
];

const EXAMPLE: TextSubmission = {
	title: "Staff Site Reliability Engineer",
	companyName: "Acme Inc.",
	formUrl: "https://boards.example.com/acme/jobs/4821/apply",
	cvText: "Alex Example\nPlatform engineer, 12 years",
	coverLetter: null,
	fields: EXAMPLE_FIELDS,
};

const EXAMPLE_TEXT = `Staff Site Reliability Engineer at Acme Inc.
Form: https://boards.example.com/acme/jobs/4821/apply

Full name (required)
Alex Example

Why do you want this role? (required)
I run Kubernetes platforms for a living.
I want to work on reliability at your scale.

Where do you live?
Brazil

Which clouds have you used?
AWS
GCP

Do you need visa sponsorship? (required)
No

Earliest start date
2026-12-14

Portfolio or GitHub link
(empty)

Resume
resume.pdf (/Users/alex/Documents/resume.pdf)

Expected salary (required)
150000 USD per year

CV
Alex Example
Platform engineer, 12 years`;

describe("renderText", () => {
	it("renders the example exactly", () => {
		expect(renderText(EXAMPLE)).toBe(EXAMPLE_TEXT);
	});

	it("leaves out the Form line without a form link", () => {
		const text = renderText({ ...EXAMPLE, formUrl: null });
		expect(text).not.toContain("Form:");
		expect(text.split("\n").slice(0, 3)).toEqual([
			"Staff Site Reliability Engineer at Acme Inc.",
			"",
			"Full name (required)",
		]);
	});

	it.each([null, "  "])(
		"leaves out the CV section for CV text %j, and the blank line before it",
		(cvText) => {
			const text = renderText({ ...EXAMPLE, cvText });
			expect(text).not.toContain("CV");
			expect(text.endsWith("150000 USD per year")).toBe(true);
		},
	);

	it("prints the heading and the CV section when there are no fields", () => {
		expect(renderText({ ...EXAMPLE, formUrl: null, fields: [] })).toBe(
			"Staff Site Reliability Engineer at Acme Inc.\n\nCV\nAlex Example\nPlatform engineer, 12 years",
		);
	});

	it("prints money by the hour with a decimal amount", () => {
		const text = renderText({
			...EXAMPLE,
			cvText: null,
			fields: [
				field({
					label: "Rate",
					type: "money",
					value: { amount: 150000.5, currency: "USD", period: "hour" },
				}),
			],
		});
		expect(text).toContain("150000.5 USD per hour");
	});

	it("prints yes and no", () => {
		const text = renderText({
			...EXAMPLE,
			cvText: null,
			fields: [
				field({ id: 1, label: "A", type: "yes_no", value: { yesNo: true } }),
				field({
					id: 2,
					position: 1,
					label: "B",
					type: "yes_no",
					value: { yesNo: false },
				}),
			],
		});
		expect(text).toContain("A\nYes");
		expect(text).toContain("B\nNo");
	});

	it("prints a file with no location as its name only", () => {
		const text = renderText({
			...EXAMPLE,
			cvText: null,
			fields: [
				field({ label: "Resume", type: "file", value: { fileName: "cv.pdf" } }),
			],
		});
		expect(text.endsWith("Resume\ncv.pdf")).toBe(true);
	});

	it("does not print a hint", () => {
		const withHint = {
			...field({ label: "Name", value: { text: "Alex" } }),
			hint: "As on your passport",
		};
		const text = renderText({ ...EXAMPLE, cvText: null, fields: [withHint] });
		expect(text).not.toContain("passport");
	});

	it("orders fields by position, then ID", () => {
		const text = renderText({
			...EXAMPLE,
			cvText: null,
			fields: [
				field({ id: 3, position: 1, label: "C", value: { text: "c" } }),
				field({ id: 2, position: 1, label: "B", value: { text: "b" } }),
				field({ id: 1, position: 2, label: "A", value: { text: "a" } }),
			],
		});
		expect(text.indexOf("B\n")).toBeLessThan(text.indexOf("C\n"));
		expect(text.indexOf("C\n")).toBeLessThan(text.indexOf("A\n"));
	});

	it("prints the letter under COVER LETTER, after the CV", () => {
		const text = renderText({
			...EXAMPLE,
			coverLetter: "Dear Acme,\nI applied.",
		});
		expect(
			text.endsWith(
				"CV\nAlex Example\nPlatform engineer, 12 years\n\nCOVER LETTER\nDear Acme,\nI applied.",
			),
		).toBe(true);
	});

	it("points an empty cover-letter field at the letter below", () => {
		const text = renderText({
			...EXAMPLE,
			cvText: null,
			coverLetter: "Dear Acme,",
			fields: [field({ label: "Carta de apresentação", type: "long_text" })],
		});
		expect(text).toContain("Carta de apresentação\n(the cover letter, below)");
		expect(text.endsWith("COVER LETTER\nDear Acme,")).toBe(true);
	});

	it("leaves the field empty when there is no letter to point at", () => {
		const text = renderText({
			...EXAMPLE,
			cvText: null,
			coverLetter: null,
			fields: [field({ label: "Cover letter", type: "long_text" })],
		});
		expect(text).toContain("Cover letter\n(empty)");
		expect(text).not.toContain("(the cover letter, below)");
		expect(text).not.toContain("COVER LETTER");
	});

	it("keeps a cover-letter field that has its own value", () => {
		const text = renderText({
			...EXAMPLE,
			cvText: null,
			coverLetter: "Dear Acme,",
			fields: [
				field({
					label: "Cover letter",
					type: "long_text",
					value: { text: "Alex's own words." },
				}),
			],
		});
		expect(text).toContain("Cover letter\nAlex's own words.");
	});
});
