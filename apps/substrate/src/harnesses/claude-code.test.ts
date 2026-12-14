// The Claude Code parser on streams recorded from a real sandbox (smoke basic).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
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
		expect(parser.result).toEqual({
			ok: true,
			session: {
				id: "aa167a72-c563-4e9c-96de-ac4cfb42d688",
				at: "2bda9548-cb99-4782-900a-952ed7ce1e66",
			},
		});
		expect(parser.usage).toEqual({ input: 6 + 1746 + 1623, output: 117 });
		expect(parser.activity).toBeNull();
	});

	it("reads a forked turn: empty thinking, then the answer from memory", () => {
		const { parser } = replay("claude-code-fork-turn.jsonl");
		expect(parser.parts.map((p) => p.kind)).toEqual(["thinking", "text"]);
		expect(parser.parts[1]?.input).toContain("hello.txt");
		expect(parser.result).toMatchObject({
			ok: true,
			session: { id: "42da8f72-f515-477c-959c-f1dee55eee7e" },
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
