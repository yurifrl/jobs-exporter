import { describe, expect, it } from "vitest";
import {
	agentToolName,
	clip,
	compact,
	cutResult,
	DEFAULT_MAX_TOKENS,
	decide,
	depthRefusal,
	firstMessage,
	inputText,
	MAX_CALLS_PER_STEP,
	MAX_CHILD_RUNS,
	MAX_DEPTH,
	MAX_RESULT_CHARS,
	MAX_RUNNING_RUNS,
	type Message,
	operationToolName,
	resolveTool,
	STEP_TEXT_LIMIT,
	splitCalls,
	TOO_MANY_CALLS,
	tokenCeilingError,
} from "./loop.ts";

const call = (name: string, id = "c1") => ({ id, name, input: {} });

describe("the first message", () => {
	it("lists the inputs as name: value lines", () => {
		expect(
			firstMessage([
				{ name: "submissionId", value: "12" },
				{ name: "question", value: "Why us?" },
			]),
		).toEqual({ role: "user", text: "submissionId: 12\nquestion: Why us?" });
	});

	it("is never empty", () => {
		expect(firstMessage([])).toEqual({ role: "user", text: "(no inputs)" });
	});
});

describe("tool names", () => {
	it("turns an operation into a tool name and back, among the allowed ones", () => {
		expect(operationToolName("submissions.setFields")).toBe(
			"submissions_setFields",
		);
		expect(agentToolName("answer-writer")).toBe("agent_answer-writer");
		const allowed = {
			tools: ["submissions.get", "profile.list"],
			agents: ["answer-writer"],
		};
		expect(resolveTool("submissions_get", allowed)).toEqual({
			kind: "operation",
			operation: "submissions.get",
		});
		expect(resolveTool("agent_answer-writer", allowed)).toEqual({
			kind: "agent",
			agent: "answer-writer",
		});
	});

	it("does not know a tool the file does not list", () => {
		const allowed = { tools: ["submissions.get"], agents: [] };
		expect(resolveTool("submissions_delete", allowed)).toBeUndefined();
		expect(resolveTool("agent_cv-tailor", allowed)).toBeUndefined();
		expect(resolveTool("submissions.get", allowed)).toBeUndefined();
	});
});

describe("deciding after a model call", () => {
	it("takes a reply without tool calls as the answer", () => {
		expect(decide({ text: " Done. ", calls: [] }, 1, 12)).toEqual({
			kind: "answer",
			answer: "Done.",
		});
	});

	it("stops a reply with neither text nor tool calls", () => {
		expect(decide({ text: " ", calls: [] }, 1, 12)).toEqual({
			kind: "stop",
			error: "the model ended without an answer",
			answer: null,
		});
	});

	it("runs the tool calls while steps remain", () => {
		const calls = [call("submissions_get")];
		expect(decide({ text: "Looking.", calls }, 11, 12)).toEqual({
			kind: "calls",
			calls,
		});
	});

	it("stops at maxSteps when the model still wants tools, keeping its text", () => {
		expect(
			decide({ text: "Almost.", calls: [call("submissions_get")] }, 12, 12),
		).toEqual({
			kind: "stop",
			error: "reached maxSteps (12) without a final answer",
			answer: "Almost.",
		});
	});

	it("accepts a final answer on the last step", () => {
		expect(decide({ text: "Fine.", calls: [] }, 12, 12)).toEqual({
			kind: "answer",
			answer: "Fine.",
		});
	});
});

describe("the caps on fan-out and cost", () => {
	it("has the numbers the design states", () => {
		expect(MAX_CALLS_PER_STEP).toBe(8);
		expect(MAX_CHILD_RUNS).toBe(10);
		expect(MAX_RUNNING_RUNS).toBe(3);
		expect(DEFAULT_MAX_TOKENS).toBe(400_000);
	});

	it("runs the first 8 calls of a reply and sets the rest aside, in order", () => {
		const many = Array.from({ length: 11 }, (_, i) => call("t", `c${i}`));
		const { run, skipped } = splitCalls(many);
		expect(run.map((c) => c.id)).toEqual(many.slice(0, 8).map((c) => c.id));
		expect(skipped.map((c) => c.id)).toEqual(many.slice(8).map((c) => c.id));
		expect(TOO_MANY_CALLS).toContain("too many tool calls in one step");
	});

	it("runs every call up to the cap", () => {
		const exactly = Array.from({ length: 8 }, (_, i) => call("t", `c${i}`));
		expect(splitCalls(exactly)).toEqual({ run: exactly, skipped: [] });
		expect(splitCalls([])).toEqual({ run: [], skipped: [] });
	});

	it("names the setting when a run has used more tokens than the ceiling", () => {
		expect(tokenCeilingError(400_000, 400_000)).toBeUndefined();
		expect(tokenCeilingError(10, 400_000)).toBeUndefined();
		const error = tokenCeilingError(400_001, 400_000);
		expect(error).toContain("AGENT_MAX_TOKENS");
		expect(error).toContain("400000");
		expect(error).toContain("400001");
	});
});

describe("depth", () => {
	it("lets agents call agents down to the limit and no further", () => {
		for (let depth = 0; depth < MAX_DEPTH; depth++) {
			expect(depthRefusal(depth)).toBeUndefined();
		}
		expect(depthRefusal(MAX_DEPTH)).toContain("3 levels");
	});
});

describe("text limits", () => {
	it("cuts a long tool result with a note", () => {
		const long = "x".repeat(MAX_RESULT_CHARS + 500);
		const cut = cutResult(long);
		expect(cut.startsWith("x".repeat(MAX_RESULT_CHARS))).toBe(true);
		expect(cut).toContain(`has ${long.length} characters`);
		expect(cutResult("short")).toBe("short");
		expect(cutResult("y".repeat(MAX_RESULT_CHARS))).toHaveLength(
			MAX_RESULT_CHARS,
		);
	});

	it("clips the text of a step row to 2000 characters", () => {
		expect(clip("a".repeat(5000))).toHaveLength(STEP_TEXT_LIMIT);
		expect(clip("a".repeat(2000))).toHaveLength(2000);
		expect(inputText({ id: 1 })).toBe('{"id":1}');
		expect(inputText(undefined)).toBe("");
		expect(inputText({ text: "b".repeat(5000) })).toHaveLength(STEP_TEXT_LIMIT);
	});
});

describe("compacting the conversation", () => {
	const tool = (text: string): Message => ({
		role: "tool",
		results: [{ id: "c", name: "t", text, ok: true }],
	});
	const history: Message[] = [
		{ role: "user", text: "go" },
		{ role: "assistant", text: "", calls: [call("t")] },
		tool("a".repeat(1000)),
		{ role: "assistant", text: "", calls: [call("t")] },
		tool("b".repeat(1000)),
	];

	it("leaves a short conversation alone", () => {
		expect(compact(history, 10_000)).toEqual(history);
	});

	it("replaces the oldest results first and keeps the newest", () => {
		const out = compact(history, 1200);
		const [, , first, , last] = out;
		expect(first).toMatchObject({
			results: [{ text: expect.stringContaining("left out") }],
		});
		expect(last).toEqual(history[4]);
		// The input is not changed.
		expect(history[2]).toMatchObject({
			results: [{ text: "a".repeat(1000) }],
		});
	});

	it("never touches the newest tool message, even over the limit", () => {
		const out = compact(history, 10);
		expect(out[4]).toEqual(history[4]);
	});
});
