// The Claude Code parser on streams recorded from a real sandbox (smoke basic).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { facts } from "../../test/fixtures.ts";
import { claudeCode, createClaudeParser } from "./claude-code.ts";

function replay(fixture: string) {
	const parser = createClaudeParser();
	const text = readFileSync(
		new URL(`./fixtures/${fixture}`, import.meta.url),
		"utf8",
	);
	const dirtyCounts: number[] = [];
	for (const line of text.split("\n")) {
		parser.line(line);
		dirtyCounts.push(parser.takeDirty().length);
	}
	return { parser, dirtyCounts };
}

describe("the Claude Code parser", () => {
	it("reads a tool turn: the Bash call with its input and output, then the answer", () => {
		const { parser } = replay("claude-code-tool-turn.jsonl");
		expect(parser.parts.map((p) => [p.position, p.kind, p.toolName])).toEqual([
			[0, "tool", "Bash"],
			[1, "text", null],
		]);
		const [tool, text] = parser.parts;
		expect(JSON.parse(tool?.input ?? "")).toMatchObject({
			command: expect.stringContaining("/workspace/hello.txt"),
		});
		expect(tool?.output).toBe("hi");
		expect(tool?.isError).toBe(false);
		expect(tool?.toolCallId).toMatch(/^toolu_/);
		expect(text?.input).toBe("done");
		const recorded = facts("claude-code-tool-turn.jsonl");
		expect(parser.result).toEqual({
			ok: true,
			session: { id: recorded.session, at: recorded.at },
		});
		expect(parser.usage).toEqual({
			input: recorded.input,
			output: recorded.output,
		});
		expect(parser.activity).toBeNull();
	});

	it("reads a forked turn: empty thinking, then the answer from memory", () => {
		const { parser } = replay("claude-code-fork-turn.jsonl");
		expect(parser.parts.map((p) => p.kind)).toEqual(["thinking", "text"]);
		expect(parser.parts[1]?.input).toContain("hello.txt");
		expect(parser.result).toMatchObject({
			ok: true,
			session: { id: facts("claude-code-fork-turn.jsonl").session },
		});
	});

	it("adds up the usage as it streams, to the result's total before the result comes", () => {
		const parser = createClaudeParser();
		const lines = readFileSync(
			new URL("./fixtures/claude-code-tool-turn.jsonl", import.meta.url),
			"utf8",
		)
			.split("\n")
			.filter((line) => line.trim() !== "");
		const seen: number[] = [];
		for (const line of lines) {
			if (line.includes('"type":"result"')) break;
			parser.line(line);
			seen.push(parser.usage.input + parser.usage.output);
		}
		// It grows during the turn, never shrinks, and the two model calls'
		// last deltas add up to what the result says.
		expect(seen[0]).toBe(0);
		expect(seen.every((n, i) => i === 0 || n >= (seen[i - 1] ?? 0))).toBe(true);
		const recorded = facts("claude-code-tool-turn.jsonl");
		expect(parser.usage).toEqual({
			input: recorded.input,
			output: recorded.output,
		});
	});

	it("hands out each changed part once, and only changed ones", () => {
		const { parser, dirtyCounts } = replay("claude-code-tool-turn.jsonl");
		expect(Math.max(...dirtyCounts)).toBe(1);
		expect(parser.takeDirty()).toEqual([]);
	});

	it("fails a turn whose result is an error, and ignores lines that are not JSON", () => {
		const parser = createClaudeParser();
		parser.line("not json");
		parser.line('{"type":"system","subtype":"init","session_id":"s"}');
		parser.line(
			'{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["model overloaded"]}',
		);
		expect(parser.result).toEqual({ ok: false, error: "model overloaded" });
		expect(parser.parts).toEqual([]);
	});

	it("starts fresh, or forks the last good reply", () => {
		const base = {
			model: "claude-haiku-5-5",
			shell: true,
			systemPrompt: "Be careful.",
			mcpTools: [],
		};
		const first = claudeCode.argv({ ...base, session: null });
		expect(first).toContain("--bare");
		expect(
			first.slice(first.indexOf("--tools"), first.indexOf("--tools") + 2),
		).toEqual(["--tools", "Bash,Read,Edit,Write,Glob,Grep"]);
		expect(first).not.toContain("--resume");
		const next = claudeCode.argv({
			...base,
			shell: false,
			session: { id: "s1", at: "u9" },
		});
		expect(next.slice(-5)).toEqual([
			"--resume",
			"s1",
			"--resume-session-at",
			"u9",
			"--fork-session",
		]);
		expect(next[next.indexOf("--tools") + 1]).toBe("");
	});
});
