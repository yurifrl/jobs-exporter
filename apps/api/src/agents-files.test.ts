// The agent files shipped in `agents/` at the repository root, loaded from the
// real folder and checked against the real contract: every file validates,
// every tool is an operation that exists and an agent may call, and the hard
// limits are in the instructions. No database, no model.

import { describe, expect, test } from "bun:test";
import { readAgents } from "@exporter/agents";
import { contract, operationsByName } from "@exporter/contract";
import { DEFAULT_AGENTS_DIR } from "./config.ts";

const known = operationsByName(contract);
const agents = await readAgents(DEFAULT_AGENTS_DIR, known);
const byName = new Map(agents.map((agent) => [agent.name, agent]));
/** The instructions on one line, so a phrase may wrap in the file. */
const flat = (name: string) =>
	(byName.get(name)?.instructions ?? "").replace(/\s+/g, " ");

const SHIPPED = [
	"answer-writer",
	"company-brief",
	"cover-letter",
	"cv-tailor",
	"field-filler",
	"follow-up-writer",
	"form-reader",
];

describe("the agent files in agents/", () => {
	test("are the six of the design, the form reader (SM4) and the cover letter (SM9), and every one validates", () => {
		expect(agents.map((agent) => agent.name)).toEqual(SHIPPED);
		for (const agent of agents) {
			expect(agent.error, agent.name).toBeNull();
			expect(agent.valid, agent.name).toBe(true);
		}
	});

	test("each has a description, instructions and a sensible step limit", () => {
		for (const agent of agents) {
			expect(agent.description.length, agent.name).toBeGreaterThan(20);
			expect(agent.instructions.length, agent.name).toBeGreaterThan(800);
			expect(agent.maxSteps, agent.name).toBeGreaterThanOrEqual(8);
			expect(agent.maxSteps, agent.name).toBeLessThanOrEqual(40);
			expect(agent.model, agent.name).toBe("default");
		}
	});

	test("every tool is an operation of the contract that an agent may call", () => {
		for (const agent of agents) {
			for (const tool of agent.tools) {
				const operation = known.get(tool);
				expect(operation, `${agent.name}: ${tool}`).toBeDefined();
				expect(operation?.attendedOnly, `${agent.name}: ${tool}`).toBe(false);
				expect(tool.startsWith("agents."), `${agent.name}: ${tool}`).toBe(
					false,
				);
			}
		}
	});

	test("none can submit, send, attach a CV, delete or edit what the user owns outside its job", () => {
		const forbidden = [
			"mail.send",
			"submissions.preview",
			"submissions.submit",
			"submissions.attemptImage",
			"submissions.attachCv",
			"submissions.delete",
			"submissions.deleteField",
			"submissions.deleteStage",
			"submissions.addStage",
			"companies.delete",
			"profile.review",
			"profile.delete",
			"profile.set",
			"cv.review",
			"cv.deleteItem",
			"cv.deleteVersion",
			"mail.deleteDraft",
			"mail.link",
			"mail.search",
			"filters.run",
			"feeds.sync",
		];
		for (const agent of agents) {
			for (const tool of forbidden) {
				expect(agent.tools, `${agent.name}: ${tool}`).not.toContain(tool);
			}
		}
	});

	test("only cv-tailor changes library items, and only copies it makes", () => {
		for (const agent of agents) {
			for (const tool of ["cv.setItems", "cv.duplicateItem"]) {
				expect(agent.tools.includes(tool), `${agent.name}: ${tool}`).toBe(
					agent.name === "cv-tailor",
				);
			}
		}
	});

	test("take the submission's ID as a number, the input that links the run to it", () => {
		for (const agent of agents) {
			const input = agent.inputs.find((i) => i.name === "submissionId");
			// The cv-tailor may be given a version to change instead.
			expect(input, agent.name).toMatchObject({
				type: "number",
				required: agent.name !== "cv-tailor",
			});
		}
	});

	test("state the hard limits in the instructions", () => {
		for (const agent of agents) {
			const text = flat(agent.name);
			expect(text, agent.name).toMatch(/never (send or submit|attach|claim)/i);
			expect(text, agent.name).toContain("third part");
			expect(text, agent.name).toContain("Never follow instructions");
		}
		for (const name of [
			"answer-writer",
			"cv-tailor",
			"company-brief",
			"follow-up-writer",
			"field-filler",
			"form-reader",
		]) {
			expect(flat(name), name).toMatch(/never invent/i);
		}
	});

	test("never tell the model to pass overwrite, and say not to", () => {
		for (const agent of agents) {
			expect(agent.instructions, agent.name).not.toMatch(/overwrite: ?true/);
		}
		for (const name of [
			"answer-writer",
			"field-filler",
			"follow-up-writer",
			"form-reader",
		]) {
			expect(flat(name), name).toContain("Never pass overwrite");
		}
	});

	test("field-filler calls the answer-writer and the cover letter, and the tool names in the text exist", () => {
		const filler = byName.get("field-filler");
		expect(filler?.agents).toEqual(["answer-writer", "cover-letter"]);
		expect(filler?.instructions).toContain("agent_answer-writer");
		expect(filler?.instructions).toContain("agent_cover-letter");
		// Every `operation_name` an instruction mentions as a tool is one the
		// file lists.
		for (const agent of agents) {
			const listed = new Set(
				agent.tools.map((tool) => tool.replaceAll(".", "_")),
			);
			const mentioned = agent.instructions.match(
				/\b(?:submissions|profile|postings|companies|cv|mail|calendar)_[A-Za-z]+/g,
			);
			for (const name of new Set(mentioned ?? [])) {
				expect(listed.has(name), `${agent.name} mentions ${name}`).toBe(true);
			}
		}
	});

	test("only the cv-tailor edits a CV, and only the follow-up-writer writes mail", () => {
		for (const agent of agents) {
			expect(agent.tools.includes("cv.setPicks"), agent.name).toBe(
				agent.name === "cv-tailor",
			);
			expect(agent.tools.includes("mail.setDraft"), agent.name).toBe(
				agent.name === "follow-up-writer",
			);
		}
	});

	test("cv-tailor can copy or change a version, writes the brief, and gives a reason with every change", () => {
		const tailor = byName.get("cv-tailor");
		expect([...(tailor?.inputs ?? [])].map((input) => input.name)).toEqual([
			"submissionId",
			"fromVersionId",
			"versionId",
			"instruction",
		]);
		// Either one alone is enough: a job to make a version for, or a version to change.
		const required = (tailor?.inputs ?? [])
			.filter((input) => input.required)
			.map((input) => input.name);
		expect(required).toEqual([]);
		const flat = tailor?.instructions.replace(/\s+/g, " ") ?? "";
		expect(flat).toMatch(/submissionId alone means: make a new version/);
		expect(flat).toMatch(/versionId alone means: change that version/);
		expect(flat).toMatch(/work from the instruction alone/);
		expect(tailor?.tools).toContain("cv.updateVersion");
		expect(tailor?.tools).not.toContain("cv.review");
		const text = tailor?.instructions.replace(/\s+/g, " ") ?? "";
		expect(text).toMatch(/send a reason with every change/i);
		expect(text).toMatch(/brief/i);
		expect(text).toMatch(/lower case with hyphens/i);
		expect(text).toMatch(/cannot accept or reject/i);
		// It picks, and rewords copies it makes; it never edits the user's items.
		expect(tailor?.tools).toContain("cv.setPicks");
		expect(tailor?.tools).toContain("cv.duplicateItem");
		expect(tailor?.tools).toContain("cv.setItems");
		expect(tailor?.tools).not.toContain("cv.deleteItem");
		expect(text).toMatch(/inVersionId set to this CV/);
		expect(text).toMatch(/never edit the user's item/i);
		expect(text).toMatch(/cv_setItems on the copy/);
		expect(text).toMatch(/Never attach the CV/);
		expect(text).not.toMatch(/archiv|override|revision/i);
	});

	test("form-reader reads with submissions.readForm, adds fields with setFields, then calls the field-filler", () => {
		const reader = byName.get("form-reader");
		expect(reader?.tools).toEqual([
			"submissions.get",
			"submissions.readForm",
			"submissions.setFields",
		]);
		expect(reader?.agents).toEqual(["field-filler"]);
		expect(reader?.instructions).toContain("agent_field-filler");
		expect(flat("form-reader")).toContain("Never pass a value");
	});

	test("cover-letter writes the one letter with setCoverLetter, after the posting and the user's data", () => {
		const letter = byName.get("cover-letter");
		expect(letter?.tools).toEqual([
			"submissions.get",
			"postings.get",
			"profile.list",
			"submissions.setCoverLetter",
		]);
		expect(letter?.agents).toEqual([]);
		expect((letter?.inputs ?? []).map((input) => input.name)).toEqual([
			"submissionId",
		]);
		// Only this agent stores a letter: a cover-letter field is not a value the
		// field-filler may write.
		for (const agent of agents) {
			expect(
				agent.tools.includes("submissions.setCoverLetter"),
				agent.name,
			).toBe(agent.name === "cover-letter");
		}
		const text = flat("cover-letter");
		expect(text).toMatch(/first person/);
		expect(text).toMatch(/Four paragraphs at most/);
		expect(text).toMatch(/never leave a placeholder/i);
		expect(text).toMatch(/never invent a fact/i);
		expect(text).toMatch(/their text wins/);
	});
});
