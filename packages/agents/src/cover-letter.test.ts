// The cover letter's place in the agent graph, against the real files in
// `agents/` at the repository root: the field-filler hands a cover-letter field
// to the cover-letter agent and is never offered the operation that stores a
// letter. The operation names come from the files' own tools, because this
// package does not import the contract; that every tool is a real operation,
// and what the instructions say, is `apps/api/src/agents-files.test.ts`.
//
// What is not covered here: a run with a model. The field-filler's model
// choosing `agent_cover-letter` end to end is
// `apps/worker/src/workflows/agentRun.test.ts`, which needs Postgres and
// Temporal (skipped without `TEST_DATABASE_URL`), and no test calls a model.

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
	type AgentDefinition,
	type KnownOperations,
	readAgents,
} from "./definition.ts";
import { agentToolName, operationToolName, resolveTool } from "./loop.ts";

const DIR = fileURLToPath(new URL("../../../agents", import.meta.url));

/** Every tool the files declare, as the operations that exist. */
async function declaredOperations(): Promise<KnownOperations> {
	const known = new Map<string, { attendedOnly: boolean }>();
	for (const file of await readdir(DIR)) {
		if (!file.endsWith(".yaml")) continue;
		const raw = parse(await readFile(path.join(DIR, file), "utf8")) as {
			tools?: unknown;
		};
		for (const tool of Array.isArray(raw.tools) ? raw.tools : []) {
			if (typeof tool === "string") known.set(tool, { attendedOnly: false });
		}
	}
	return known;
}

const agents = await readAgents(DIR, await declaredOperations());
const byName = new Map<string, AgentDefinition>(
	agents.map((agent) => [agent.name, agent]),
);

function agent(name: string): AgentDefinition {
	const found = byName.get(name);
	if (found === undefined) throw new Error(`agents/${name}.yaml is missing`);
	return found;
}

/** The instructions on one line, so a phrase may wrap in the file. */
const flat = (name: string) => agent(name).instructions.replace(/\s+/g, " ");

describe("the cover letter in the agent files", () => {
	it("loads both files, valid", () => {
		for (const name of ["cover-letter", "field-filler"]) {
			expect(byName.get(name)?.error, name).toBeNull();
			expect(byName.get(name)?.valid, name).toBe(true);
		}
	});

	it("turns the field-filler's call to agent_cover-letter into that agent's run", () => {
		expect(
			resolveTool(agentToolName("cover-letter"), agent("field-filler")),
		).toEqual({ kind: "agent", agent: "cover-letter" });
	});

	it("leaves the field-filler without the operation that stores a letter", () => {
		expect(
			resolveTool(
				operationToolName("submissions.setCoverLetter"),
				agent("field-filler"),
			),
		).toBeUndefined();
	});

	it("gives the cover-letter agent its operations and no agent to call", () => {
		const writer = agent("cover-letter");
		expect(writer.agents).toEqual([]);
		for (const operation of [
			"submissions.get",
			"postings.get",
			"profile.list",
			"submissions.setCoverLetter",
		]) {
			expect(
				resolveTool(operationToolName(operation), writer),
				operation,
			).toEqual({ kind: "operation", operation });
		}
	});

	it("tells the field-filler to leave a cover-letter field empty and not to send it to the answer-writer", () => {
		const text = flat("field-filler");
		expect(text).toContain("agent_cover-letter");
		expect(text).toContain("is never sent to the answer-writer");
		expect(text).toContain("Leave the field empty");
		expect(text).toContain("already has a cover letter");
	});
});
