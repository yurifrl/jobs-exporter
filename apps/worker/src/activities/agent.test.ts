// The parts of the agent activities that need neither a database nor Temporal:
// the model's tool list made from the contract, and the conversation as the
// AI SDK takes it.

import { contract, listProcedures } from "@exporter/contract";
import { describe, expect, it } from "vitest";
import { anthropicModels, operationSchema, toModelMessages } from "./agent.ts";

describe("the tools an agent may be given", () => {
	const operations = listProcedures(contract).filter(
		({ name, procedure }) =>
			!name.startsWith("agents.") &&
			procedure["~orpc"].meta.attendedOnly !== true,
	);

	it("has a JSON Schema object for the input of every operation an agent may call", () => {
		expect(operations.length).toBeGreaterThan(40);
		for (const { name } of operations) {
			const schema = operationSchema(name) as Record<string, unknown>;
			expect(schema.type, name).toBe("object");
			expect(schema.$schema, name).toBeUndefined();
		}
	});

	it("shows the fields of an operation's input", () => {
		const schema = operationSchema("submissions.setFields") as {
			properties: Record<string, unknown>;
			required: string[];
		};
		expect(Object.keys(schema.properties)).toEqual(
			expect.arrayContaining(["id", "fields"]),
		);
		expect(schema.required).toEqual(expect.arrayContaining(["id", "fields"]));
	});
});

describe("the conversation as the AI SDK takes it", () => {
	it("turns the three kinds of message", () => {
		expect(
			toModelMessages([
				{ role: "user", text: "submissionId: 5" },
				{
					role: "assistant",
					text: "",
					calls: [{ id: "c1", name: "submissions_get", input: { id: 5 } }],
				},
				{
					role: "tool",
					results: [
						{ id: "c1", name: "submissions_get", text: "{}", ok: true },
						{ id: "c2", name: "profile_list", text: "boom", ok: false },
					],
				},
			]),
		).toEqual([
			{ role: "user", content: "submissionId: 5" },
			{
				role: "assistant",
				// No empty text part: the model's API refuses one.
				content: [
					{
						type: "tool-call",
						toolCallId: "c1",
						toolName: "submissions_get",
						input: { id: 5 },
					},
				],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "c1",
						toolName: "submissions_get",
						output: { type: "text", value: "{}" },
					},
					{
						type: "tool-result",
						toolCallId: "c2",
						toolName: "profile_list",
						output: { type: "error-text", value: "boom" },
					},
				],
			},
		]);
	});
});

describe("the model of the worker", () => {
	it("names the variable that is missing", () => {
		expect(() =>
			anthropicModels({ anthropicApiKey: null, chatModel: "m" })("default"),
		).toThrow("ANTHROPIC_API_KEY");
		expect(() =>
			anthropicModels({ anthropicApiKey: "k", chatModel: null })("default"),
		).toThrow("CHAT_MODEL");
	});

	it("does not need CHAT_MODEL when the file names a model", () => {
		const model = anthropicModels({ anthropicApiKey: "k", chatModel: null })(
			"claude-test",
		);
		expect(model).toMatchObject({ modelId: "claude-test" });
	});
});
