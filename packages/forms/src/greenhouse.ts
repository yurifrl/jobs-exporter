// The `greenhouse` reader: Greenhouse publishes a job's questions without a
// key (https://developers.greenhouse.io/job-board.html, "Retrieve a Job"
// with `?questions=true`). No browser, no AI.
//
//   GET https://boards-api.greenhouse.io/v1/boards/{board}/jobs/{id}?questions=true
//   { questions: [{ label, required, description?, fields: [{ name, type,
//       values: [{ label, value }] }] }],
//     location_questions: [same], compliance: [{ type, description,
//       questions: [same] }],
//     demographic_questions: { header, description, questions: [{ id, label,
//       required, type, answer_options: [{ id, label, free_form }] }] } }
//   field types: input_text, textarea, input_file, input_hidden,
//   multi_value_single_select, multi_value_multi_select. An unknown board or
//   job answers 404.

import { parse } from "node-html-parser";
import {
	type FieldType,
	type FormRead,
	FormReadError,
	type FormReader,
	isYesNo,
	type ProposedField,
} from "./reader.ts";

const HOSTS = new Set(["boards.greenhouse.io", "job-boards.greenhouse.io"]);
const API = "https://boards-api.greenhouse.io/v1/boards";
const SELF_IDENTIFICATION = "Optional self-identification.";

function text(value: unknown): string | null {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function record(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function records(value: unknown): Record<string, unknown>[] {
	return Array.isArray(value)
		? value.flatMap((item) => {
				const found = record(item);
				return found === null ? [] : [found];
			})
		: [];
}

/** The board and job a Greenhouse link names, or null. */
export function parseLink(url: URL): { board: string; id: string } | null {
	if (!HOSTS.has(url.hostname.toLowerCase())) return null;
	const parts = url.pathname.split("/").filter((part) => part !== "");
	const digits = /^\d+$/;
	if (parts[0] === "embed" && parts[1] === "job_app") {
		const board = url.searchParams.get("for");
		const id = url.searchParams.get("token");
		return board && id && digits.test(id) ? { board, id } : null;
	}
	const board = parts[0];
	if (board === undefined || board === "embed") return null;
	const jobIndex = parts.indexOf("jobs");
	const fromPath = jobIndex === -1 ? undefined : parts[jobIndex + 1];
	const id = fromPath ?? url.searchParams.get("gh_jid") ?? "";
	return digits.test(id) ? { board, id } : null;
}

/** Tags removed and entities decoded. */
function plain(html: unknown): string | null {
	const value = text(html);
	if (value === null) return null;
	const stripped = parse(value).textContent.replace(/\s+/g, " ").trim();
	return stripped === "" ? null : stripped;
}

function hintOf(description: unknown, selfIdentification: boolean) {
	const parts = [plain(description)];
	if (selfIdentification) parts.push(SELF_IDENTIFICATION);
	const hint = parts.filter((part) => part !== null).join(" ");
	return hint === "" ? null : hint;
}

function choiceType(options: string[], multiple: boolean): FieldType {
	if (multiple) return "multi_choice";
	return isYesNo(options) ? "yes_no" : "choice";
}

/**
 * One question of `questions`, `location_questions` or a compliance list.
 * Null when it has nothing to fill in (only hidden fields). `unknown` counts
 * a field of a type this reader does not know.
 */
function fromQuestion(
	question: Record<string, unknown>,
	selfIdentification: boolean,
	skipped: { unknown: number },
): ProposedField | null {
	const label = text(question.label);
	if (label === null) return null;
	const fields = records(question.fields).filter(
		(field) => field.type !== "input_hidden",
	);
	const first = fields[0];
	if (first === undefined) return null;
	const base = {
		label,
		required: question.required === true,
		hint: hintOf(question.description, selfIdentification),
	};
	// "Attach or paste" (a file field and a textarea) is one file field.
	if (fields.some((field) => field.type === "input_file")) {
		return { ...base, type: "file", options: [] };
	}
	const options = records(first.values).flatMap((value) => {
		const name = text(value.label);
		return name === null ? [] : [name];
	});
	switch (first.type) {
		case "input_text":
			return { ...base, type: "text", options: [] };
		case "textarea":
			return { ...base, type: "long_text", options: [] };
		case "multi_value_single_select":
			return { ...base, type: choiceType(options, false), options };
		case "multi_value_multi_select":
			return { ...base, type: "multi_choice", options };
		default:
			skipped.unknown += 1;
			return null;
	}
}

function fromDemographic(question: Record<string, unknown>) {
	const label = text(question.label);
	if (label === null) return null;
	const options = records(question.answer_options).flatMap((option) => {
		const name = text(option.label);
		return name === null ? [] : [name];
	});
	const multiple = question.type === "multi_value_multi_select";
	return {
		label,
		required: question.required === true,
		hint: hintOf(question.description, true),
		type: choiceType(options, multiple),
		options,
	} satisfies ProposedField;
}

/** Maps the answer's questions to proposed fields. Pure. */
export function fieldsOf(job: Record<string, unknown>): {
	fields: ProposedField[];
	skipped: number;
} {
	const skipped = { unknown: 0 };
	const found: (ProposedField | null)[] = [
		...records(job.questions).map((q) => fromQuestion(q, false, skipped)),
		...records(job.location_questions).map((q) =>
			fromQuestion(q, false, skipped),
		),
		...records(job.compliance).flatMap((section) =>
			records(section.questions).map((q) => fromQuestion(q, true, skipped)),
		),
		...records(record(job.demographic_questions)?.questions).map(
			fromDemographic,
		),
	];
	return {
		fields: found.filter((field) => field !== null),
		skipped: skipped.unknown,
	};
}

export const greenhouseReader: FormReader = {
	name: "greenhouse",
	matches: (url) => parseLink(url) !== null,
	async read(url, { http }): Promise<FormRead> {
		const link = parseLink(url);
		if (link === null) {
			throw new FormReadError("failed", "not a Greenhouse job link");
		}
		const api = `${API}/${encodeURIComponent(link.board)}/jobs/${encodeURIComponent(link.id)}?questions=true`;
		const response = await http(api, {
			headers: { accept: "application/json" },
		});
		if (response.status === 404) {
			await response.body?.cancel();
			return {
				reader: "greenhouse",
				mode: "api",
				fields: [],
				note: "This job is no longer published on Greenhouse.",
			};
		}
		if (!response.ok) {
			await response.body?.cancel();
			throw new FormReadError(
				"failed",
				`Greenhouse answered HTTP ${response.status}`,
			);
		}
		let job: Record<string, unknown> | null;
		try {
			job = record(await response.json());
		} catch {
			job = null;
		}
		if (job === null) {
			throw new FormReadError("failed", "Greenhouse did not answer with JSON");
		}
		const { fields, skipped } = fieldsOf(job);
		const notes = [];
		if (fields.length === 0)
			notes.push("Greenhouse lists no questions for this job.");
		if (skipped > 0) {
			notes.push(`${skipped} question(s) of an unknown type were skipped.`);
		}
		return {
			reader: "greenhouse",
			mode: "api",
			fields,
			note: notes.length === 0 ? null : notes.join(" "),
		};
	},
};
