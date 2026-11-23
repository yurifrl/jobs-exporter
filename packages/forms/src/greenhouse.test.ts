import { describe, expect, it } from "vitest";
import { greenhouseReader, parseLink } from "./greenhouse.ts";
import type { Http } from "./reader.ts";
import { FormReadError } from "./reader.ts";

// A hand-made answer in the documented shape (invented company).
const JOB = {
	id: 4012345,
	title: "Support Engineer",
	questions: [
		{
			required: true,
			label: "First Name",
			fields: [{ name: "first_name", type: "input_text", values: [] }],
		},
		{
			required: true,
			label: "Resume/CV",
			fields: [
				{ name: "resume", type: "input_file", values: [] },
				{ name: "resume_text", type: "textarea", values: [] },
			],
		},
		{
			required: false,
			label: "Cover Letter",
			description: "<p>Tell us <b>why</b> &amp; how.</p>",
			fields: [
				{ name: "cover_letter", type: "input_file", values: [] },
				{ name: "cover_letter_text", type: "textarea", values: [] },
			],
		},
		{
			required: true,
			label: "Why this role?",
			fields: [{ name: "question_1", type: "textarea", values: [] }],
		},
		{
			required: false,
			label: "Are you authorised to work in the EU?",
			fields: [
				{
					name: "question_2",
					type: "multi_value_single_select",
					values: [
						{ value: 1, label: "Yes" },
						{ value: 0, label: "No" },
					],
				},
			],
		},
		{
			required: true,
			label: "How did you hear about us?",
			fields: [
				{
					name: "question_3",
					type: "multi_value_single_select",
					values: [
						{ value: 11, label: "Friend" },
						{ value: 12, label: "Job board" },
						{ value: 13, label: "Other" },
					],
				},
			],
		},
		{
			required: false,
			label: "Tools you know",
			fields: [
				{
					name: "question_4",
					type: "multi_value_multi_select",
					values: [
						{ value: 21, label: "Zendesk" },
						{ value: 22, label: "Intercom" },
					],
				},
			],
		},
		{
			required: false,
			label: "Tracking",
			fields: [{ name: "tracking", type: "input_hidden", values: [] }],
		},
		{
			required: false,
			label: "Something new",
			fields: [{ name: "question_5", type: "input_telepathy", values: [] }],
		},
	],
	location_questions: [
		{
			label: "Location",
			required: true,
			fields: [{ name: "location", type: "input_text", values: [] }],
		},
		{
			label: "Latitude",
			required: true,
			fields: [{ name: "latitude", type: "input_hidden", values: [] }],
		},
	],
	compliance: [
		{
			type: "eeoc",
			description: "<p>Equal opportunity statement.</p>",
			questions: [
				{
					label: "Gender",
					required: false,
					description: null,
					fields: [
						{
							name: "gender",
							type: "multi_value_single_select",
							values: [
								{ value: 1, label: "Female" },
								{ value: 2, label: "Male" },
								{ value: 3, label: "Decline to self identify" },
							],
						},
					],
				},
			],
		},
	],
	demographic_questions: {
		header: "Diversity at Acme Widgets",
		description: "<p>Voluntary.</p>",
		questions: [
			{
				id: 1,
				label: "Favourite colour",
				required: false,
				type: "multi_value_multi_select",
				answer_options: [
					{ id: 100, label: "Red", free_form: false },
					{ id: 101, label: "Blue", free_form: false },
					{ id: 102, label: "Prefer to type my own", free_form: true },
				],
			},
		],
	},
};

function fake(response: () => Response) {
	const calls: { url: string; init: RequestInit | undefined }[] = [];
	const http: Http = async (input, init) => {
		calls.push({ url: String(input), init });
		return response();
	};
	return { calls, http };
}

const deps = (http: Http) => ({ http, firecrawl: null });

describe("parseLink", () => {
	it.each([
		[
			"https://boards.greenhouse.io/acmewidgets/jobs/4012345",
			"acmewidgets",
			"4012345",
		],
		[
			"https://job-boards.greenhouse.io/acmewidgets/jobs/4012345?gh_src=x",
			"acmewidgets",
			"4012345",
		],
		[
			"https://boards.greenhouse.io/embed/job_app?for=acmewidgets&token=4012345",
			"acmewidgets",
			"4012345",
		],
		[
			"https://job-boards.greenhouse.io/acmewidgets?gh_jid=4012345",
			"acmewidgets",
			"4012345",
		],
	])("reads %s", (link, board, id) => {
		expect(parseLink(new URL(link))).toEqual({ board, id });
	});

	it.each([
		// The board is not known from the path of a company's own page.
		"https://careers.acmewidgets.test/jobs?gh_jid=4012345",
		"https://boards.greenhouse.io/acmewidgets",
		"https://boards.greenhouse.io/acmewidgets/jobs/abc",
		"https://boards.greenhouse.io/embed/job_app?for=acmewidgets",
		"https://boards.greenhouse.io/",
		"https://example.test/acmewidgets/jobs/4012345",
		"https://boards.greenhouse.io.example.test/acmewidgets/jobs/4012345",
	])("falls through on %s", (link) => {
		expect(parseLink(new URL(link))).toBeNull();
		expect(greenhouseReader.matches(new URL(link))).toBe(false);
	});
});

describe("greenhouseReader", () => {
	it("calls the job API once and maps every question", async () => {
		const { calls, http } = fake(() => Response.json(JOB));
		const read = await greenhouseReader.read(
			new URL("https://boards.greenhouse.io/acmewidgets/jobs/4012345"),
			deps(http),
		);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url).toBe(
			"https://boards-api.greenhouse.io/v1/boards/acmewidgets/jobs/4012345?questions=true",
		);
		expect(read.reader).toBe("greenhouse");
		expect(read.mode).toBe("api");
		expect(read.fields).toEqual([
			{
				label: "First Name",
				type: "text",
				required: true,
				hint: null,
				options: [],
			},
			{
				label: "Resume/CV",
				type: "file",
				required: true,
				hint: null,
				options: [],
			},
			{
				label: "Cover Letter",
				type: "file",
				required: false,
				hint: "Tell us why & how.",
				options: [],
			},
			{
				label: "Why this role?",
				type: "long_text",
				required: true,
				hint: null,
				options: [],
			},
			{
				label: "Are you authorised to work in the EU?",
				type: "yes_no",
				required: false,
				hint: null,
				options: ["Yes", "No"],
			},
			{
				label: "How did you hear about us?",
				type: "choice",
				required: true,
				hint: null,
				options: ["Friend", "Job board", "Other"],
			},
			{
				label: "Tools you know",
				type: "multi_choice",
				required: false,
				hint: null,
				options: ["Zendesk", "Intercom"],
			},
			{
				label: "Location",
				type: "text",
				required: true,
				hint: null,
				options: [],
			},
			{
				label: "Gender",
				type: "choice",
				required: false,
				hint: "Optional self-identification.",
				options: ["Female", "Male", "Decline to self identify"],
			},
			{
				label: "Favourite colour",
				type: "multi_choice",
				required: false,
				hint: "Optional self-identification.",
				options: ["Red", "Blue", "Prefer to type my own"],
			},
		]);
		// The hidden question is skipped silently; the unknown type is counted.
		expect(read.note).toBe("1 question(s) of an unknown type were skipped.");
	});

	it("answers 404 with no fields and says why", async () => {
		const { http } = fake(() => new Response("{}", { status: 404 }));
		const read = await greenhouseReader.read(
			new URL("https://boards.greenhouse.io/acmewidgets/jobs/1"),
			deps(http),
		);
		expect(read.fields).toEqual([]);
		expect(read.note).toBe("This job is no longer published on Greenhouse.");
	});

	it("fails on another HTTP error", async () => {
		const { http } = fake(() => new Response("", { status: 503 }));
		await expect(
			greenhouseReader.read(
				new URL("https://boards.greenhouse.io/acmewidgets/jobs/1"),
				deps(http),
			),
		).rejects.toThrow(FormReadError);
	});

	it("fails on an answer that is not JSON", async () => {
		const { http } = fake(() => new Response("<html>"));
		await expect(
			greenhouseReader.read(
				new URL("https://boards.greenhouse.io/acmewidgets/jobs/1"),
				deps(http),
			),
		).rejects.toThrow("did not answer with JSON");
	});

	it("says so when the job lists no questions", async () => {
		const { http } = fake(() => Response.json({ id: 1, questions: [] }));
		const read = await greenhouseReader.read(
			new URL("https://boards.greenhouse.io/acmewidgets/jobs/1"),
			deps(http),
		);
		expect(read.fields).toEqual([]);
		expect(read.note).toBe("Greenhouse lists no questions for this job.");
	});
});
