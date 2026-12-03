import { describe, expect, test } from "bun:test";
import { actionMessage, writingRules } from "@exporter/blocks";
import { MockLanguageModelV4 } from "ai/test";
import { createApp } from "./app.ts";
import { allowedHosts } from "./origin.ts";
import { testDeps } from "./test-deps.ts";
import { RENDER_UI_TOOL, renderUiTool, uiInstructions } from "./ui.ts";

const BASE = "http://localhost:4400";
const HOST = { host: "localhost:4400" };
const pong = async () => ({ reply: "pong" as const, worker: "test" });

type MockOptions = NonNullable<
	ConstructorParameters<typeof MockLanguageModelV4>[0]
>;
type StreamResult = Awaited<
	ReturnType<Extract<MockOptions["doStream"], (...args: never[]) => unknown>>
>;
type StreamPart =
	StreamResult["stream"] extends ReadableStream<infer P> ? P : never;

const usage = {
	inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function streamOf(parts: StreamPart[]): StreamResult {
	return {
		stream: new ReadableStream<StreamPart>({
			start(controller) {
				for (const part of parts) controller.enqueue(part);
				controller.close();
			},
		}),
	};
}

/** A heading, a table whose row opens a posting, and a button. */
const answer = {
	root: "main",
	elements: {
		main: { type: "Stack", props: {}, children: ["title", "roles", "more"] },
		title: { type: "Heading", props: { text: "Top roles" } },
		roles: {
			type: "Table",
			props: {
				columns: ["Title", "Pay"],
				rows: [
					{
						cells: ["Staff SRE", "$210k"],
						action: { label: "Open", name: "open_posting", context: { id: 7 } },
					},
				],
			},
		},
		more: {
			type: "Button",
			props: { label: "Show more" },
			on: {
				press: {
					action: "send",
					params: { name: "show_more", context: { offset: 10 } },
				},
			},
		},
	},
};

/** A model that calls render_ui with `input` once, then answers "done". */
function drawingModel(input: unknown) {
	let turn = 0;
	return new MockLanguageModelV4({
		doStream: async () =>
			turn++ === 0
				? streamOf([
						{ type: "stream-start", warnings: [] },
						{
							type: "tool-call",
							toolCallId: "ui1",
							toolName: RENDER_UI_TOOL,
							input: JSON.stringify(input),
						},
						{
							type: "finish",
							finishReason: { unified: "tool-calls", raw: undefined },
							usage,
						},
					])
				: streamOf([
						{ type: "stream-start", warnings: [] },
						{ type: "text-start", id: "t" },
						{ type: "text-delta", id: "t", delta: "done" },
						{ type: "text-end", id: "t" },
						{
							type: "finish",
							finishReason: { unified: "stop", raw: undefined },
							usage,
						},
					]),
	});
}

async function chat(model: MockLanguageModelV4, messages: unknown[]) {
	const app = createApp({
		...testDeps(pong),
		allowedHosts: allowedHosts(4400),
		chatModel: () => model,
		chatLog: () => undefined,
	});
	const response = await app.fetch(
		new Request(`${BASE}/chat`, {
			method: "POST",
			headers: { ...HOST, "content-type": "application/json" },
			body: JSON.stringify({ messages }),
		}),
	);
	return response.text();
}

const hi = { id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] };

/** The tool result the model received on its second turn. */
function toolResultSent(model: MockLanguageModelV4) {
	const prompt = model.doStreamCalls[1]?.prompt ?? [];
	const tool = prompt.find((message) => message.role === "tool");
	const part = tool?.role === "tool" ? tool.content[0] : undefined;
	return part?.type === "tool-result" ? part.output : undefined;
}

describe("render_ui (L1: json-render)", () => {
	test("a valid document goes to the page unchanged; the model gets only a short note", async () => {
		const model = drawingModel(answer);
		const stream = await chat(model, [hi]);
		expect(toolResultSent(model)).toEqual({ type: "text", value: "drawn" });
		const available = stream
			.split("\n")
			.filter((line) => line.includes('"tool-output-available"'));
		expect(available).toHaveLength(1);
		const event = JSON.parse(available[0]?.replace(/^data: /, "") ?? "{}");
		expect(event.output).toEqual(answer);
	});

	test("an invalid document comes back to the model as a tool error naming what is wrong", async () => {
		const bad = structuredClone(answer);
		const elements: Record<string, unknown> = bad.elements;
		elements.title = { type: "Heading", props: { text: 42 } };
		elements.chart = { type: "Chart", props: {} };
		const model = drawingModel(bad);
		const stream = await chat(model, [hi]);
		const result = toolResultSent(model);
		expect(result?.type).toBe("error-text");
		const text = result?.type === "error-text" ? result.value : "";
		expect(text).toContain("/elements/title/props/text");
		expect(text).toContain("/elements/chart/type");
		expect(text).toContain("Fix these");
		expect(stream).toContain('"tool-output-error"');
	});

	test("a pressed button reaches the model as the next user message", async () => {
		const press = answer.elements.more.on.press.params;
		// The wire format is a literal on purpose: changing `actionMessage`
		// must break this test, not follow it.
		expect(actionMessage(press)).toBe('UI action "show_more": {"offset":10}');
		const model = drawingModel(answer);
		await chat(model, [
			hi,
			{
				id: "m2",
				role: "assistant",
				parts: [
					{
						type: `tool-${RENDER_UI_TOOL}`,
						toolCallId: "ui0",
						state: "output-available",
						input: answer,
						output: answer,
					},
				],
			},
			{
				id: "m3",
				role: "user",
				parts: [{ type: "text", text: 'UI action "show_more": {"offset":10}' }],
			},
		]);
		const prompt = model.doStreamCalls[0]?.prompt ?? [];
		expect(prompt.at(-1)).toEqual({
			role: "user",
			content: [{ type: "text", text: 'UI action "show_more": {"offset":10}' }],
		});
	});

	test("at most 20 errors go back to the model, then a count of the rest", async () => {
		const bad = structuredClone(answer);
		const elements: Record<string, unknown> = bad.elements;
		for (let i = 0; i < 30; i++)
			elements[`x${i}`] = { type: "Chart", props: {} };
		const model = drawingModel(bad);
		await chat(model, [hi]);
		const result = toolResultSent(model);
		const text = result?.type === "error-text" ? result.value : "";
		expect(text.split("\n").filter((l) => l.startsWith("/")).length).toBe(20);
		expect(text).toMatch(/and \d+ more/);
	});

	test("the instructions say a UI action is a button press, not permission to write", () => {
		const text = uiInstructions();
		expect(text).toContain("is the person pressing a button you drew");
		expect(text).toContain("not permission to change or delete anything");
		expect(text).toContain("wait for the person's typed confirmation");
		expect(text).not.toContain("links");
	});

	test("the instructions say when to draw, carry the package's writing rules, and name the action message", () => {
		const text = uiInstructions();
		expect(text).toContain(RENDER_UI_TOOL);
		expect(text).toContain("open_posting");
		expect(text).toContain('UI action "<name>": <context JSON>');
		expect(text).toContain(writingRules());
	});
});

describe("render_ui and StudyRef (L19)", () => {
	const withRef = {
		root: "root",
		elements: {
			root: { type: "Stack", props: {}, children: ["ref"] },
			ref: { type: "StudyRef", props: { topic: "k8s-networking", card: 3 } },
		},
	};
	const options = { toolCallId: "1", messages: [], context: {} };

	test("draws a reference the resolver confirms and passes it the props", async () => {
		const seen: unknown[] = [];
		const tool = renderUiTool(async (ref) => {
			seen.push(ref);
			return null;
		});
		expect(await tool.execute?.(withRef as never, options)).toBe(
			withRef as never,
		);
		expect(seen).toEqual([{ topic: "k8s-networking", card: 3 }]);
	});

	test("refuses a reference that does not resolve, or any reference without a resolver", async () => {
		const missing = renderUiTool(async () => "the topic has no live card 3");
		await expect(missing.execute?.(withRef, options)).rejects.toThrow(
			"/elements/ref/props: study_ref_unresolved: the topic has no live card 3",
		);
		await expect(renderUiTool().execute?.(withRef, options)).rejects.toThrow(
			"study_ref_unresolved",
		);
	});

	test("the instructions teach the StudyRef block", () => {
		expect(uiInstructions()).toContain("StudyRef");
	});
});
