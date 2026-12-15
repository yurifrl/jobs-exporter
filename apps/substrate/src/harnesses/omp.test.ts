// The omp parser on streams recorded from a real sandbox (smoke omp --record),
// and the turn's argv.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createOmpParser, OMP_SESSION_DIR, omp } from "./omp.ts";

function lines(fixture: string): string[] {
	return readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url), "utf8")
		.split("\n")
		.filter((line) => line.trim() !== "");
}

function replay(fixture: string) {
	const parser = createOmpParser();
	for (const line of lines(fixture)) parser.line(line);
	return parser;
}

/** What a recorded omp stream says of itself: its session and usage. */
function facts(fixture: string) {
	const events = lines(fixture).map((line) => JSON.parse(line));
	const usage = { input: 0, output: 0 };
	for (const e of events) {
		if (e.type === "message_end" && e.message?.role === "assistant") {
			const u = e.message.usage;
			usage.input += u.input + u.cacheRead + u.cacheWrite;
			usage.output += u.output;
		}
	}
	return {
		session: events.find((e) => e.type === "session").id as string,
		usage,
	};
}

describe("the omp parser", () => {
	it("reads a tool turn: streamed thinking, the bash call with its input and output, then the answer", () => {
		const parser = replay("omp-tool-turn.jsonl");
		expect(parser.parts.map((p) => [p.position, p.kind, p.toolName])).toEqual([
			[0, "thinking", null],
			[1, "tool", "bash"],
			[2, "text", null],
		]);
		const [thinking, tool, text] = parser.parts;
		expect(thinking?.input.length).toBeGreaterThan(20);
		expect(JSON.parse(tool?.input ?? "")).toMatchObject({
			command: expect.stringContaining("/workspace/hello.txt"),
		});
		expect(tool?.toolCallId).toMatch(/^toolu_/);
		expect(tool?.output).toContain("hi");
		expect(tool?.isError).toBe(false);
		expect(text?.input).toBe("done");
		const recorded = facts("omp-tool-turn.jsonl");
		expect(parser.result).toEqual({
			ok: true,
			session: { id: recorded.session, at: null },
		});
		expect(parser.usage).toEqual(recorded.usage);
		expect(parser.activity).toBeNull();
	});

	it("reads a forked turn: the answer from memory, in a new session", () => {
		const parser = replay("omp-fork-turn.jsonl");
		expect(parser.parts.some((p) => p.kind === "tool")).toBe(false);
		expect(
			parser.parts
				.filter((p) => p.kind === "text")
				.map((p) => p.input)
				.join(""),
		).toContain("hello.txt");
		const forked = facts("omp-fork-turn.jsonl");
		expect(parser.result).toEqual({
			ok: true,
			session: { id: forked.session, at: null },
		});
		expect(forked.session).not.toBe(facts("omp-tool-turn.jsonl").session);
	});

	it("counts a reply's input as soon as it starts, before its end", () => {
		const parser = createOmpParser();
		parser.line(
			JSON.stringify({
				type: "message_start",
				message: {
					role: "assistant",
					usage: { input: 4, output: 1, cacheRead: 10, cacheWrite: 900 },
				},
			}),
		);
		expect(parser.usage).toEqual({ input: 914, output: 1 });
		parser.line(
			JSON.stringify({
				type: "message_end",
				message: {
					role: "assistant",
					stopReason: "toolUse",
					usage: { input: 4, output: 150, cacheRead: 10, cacheWrite: 900 },
				},
			}),
		);
		expect(parser.usage).toEqual({ input: 914, output: 150 });
	});

	it("fails a turn whose last reply did not stop well, with omp's error", () => {
		const parser = createOmpParser();
		parser.line('{"type":"session","id":"s1"}');
		parser.line(
			JSON.stringify({
				type: "message_end",
				message: {
					role: "assistant",
					stopReason: "error",
					errorMessage: "overloaded",
				},
			}),
		);
		parser.line('{"type":"agent_end"}');
		expect(parser.result).toEqual({ ok: false, error: "overloaded" });
	});

	it("starts fresh or forks the last session, and names only the tools it may use", () => {
		const base = {
			model: "claude-haiku-5-5",
			shell: true,
			systemPrompt: "Be careful.",
			mcpTools: [],
		};
		const first = omp.argv({ ...base, session: null });
		expect(first.slice(0, 6)).toEqual([
			"omp",
			"-p",
			"--mode",
			"json",
			"--model",
			"anthropic/claude-haiku-5-5",
		]);
		expect(first[first.indexOf("--tools") + 1]).toBe(
			"read,edit,write,bash,grep,glob,todo",
		);
		expect(first[first.indexOf("--session-dir") + 1]).toBe(OMP_SESSION_DIR);
		expect(first).not.toContain("--fork");
		const next = omp.argv({
			...base,
			shell: false,
			session: { id: "01a2", at: null },
		});
		expect(next.slice(-2)).toEqual(["--fork", "01a2"]);
		expect(next[next.indexOf("--tools") + 1]).toBe("");
		// omp names MCP tools in lower case, and refuses any other spelling.
		const withApp = omp.argv({
			...base,
			shell: false,
			session: null,
			mcpTools: ["submissions_get", "submissions_setFields"],
		});
		expect(withApp[withApp.indexOf("--tools") + 1]).toBe(
			"mcp__exporter_submissions_get,mcp__exporter_submissions_setfields",
		);
		expect(withApp[withApp.indexOf("--only-mcp") + 1]).toBe("exporter");
	});
});
