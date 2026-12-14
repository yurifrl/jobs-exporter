// omp (oh-my-pi), headless: `omp -p --mode json`, one event per line. Not in
// the image: setup fetches bun and omp from npm (the Gateway allows npm), as
// the proof of concept did, and does nothing when both already run. omp
// streams its thinking text (Claude Code does not). Its events: `session`
// (the session's ID), `message_start`, `message_update` (each content block's
// start, deltas and end, by `contentIndex`), `tool_execution_start` and
// `_end` (the result), `message_end` (the reply's stop reason, error and
// usage) and `agent_end` (the turn is over).

import { cutPart } from "@exporter/agents/chat-rules";
import { MCP_CONFIG } from "../sandbox/setup.ts";
import type {
	Harness,
	HarnessPart,
	TurnParser,
	TurnResult,
	TurnSpec,
} from "./index.ts";

/** The versions the proof of concept ran. */
export const BUN_VERSION = "1.4.5";
export const OMP_PACKAGE = "@oh-my-pi/pi-coding-agent@19.5.0";

/**
 * The built-in tools of a `shell: true` chat: shell and files, and the todo
 * list. Not `web_search`, `eval` (it has browser helpers), `task` (omp's own
 * subagents, outside the app's limits), `ask` (interactive only), `lsp`,
 * `find` or `debug`.
 */
export const OMP_SHELL_TOOLS = [
	"read",
	"edit",
	"write",
	"bash",
	"grep",
	"glob",
	"todo",
];

/** Where omp keeps its sessions: under the agent's home, in /workspace. */
export const OMP_SESSION_DIR = "/workspace/.home/sessions";

/** Run as root at bring-up; installs into /opt and /usr/local, which survive a pause. */
const SETUP = `command -v bun >/dev/null || {
  a=$(uname -m); [ "$a" = x86_64 ] && a=x64
  mkdir -p /opt/bun
  curl -fsSL https://registry.npmjs.org/@oven/bun-linux-$a/-/bun-linux-$a-${BUN_VERSION}.tgz | tar xz -C /opt/bun
  ln -sf /opt/bun/package/bin/bun /usr/local/bin/bun
}
omp --version >/dev/null 2>&1 || {
  BUN_INSTALL=/opt/bun-global bun install -g --no-cache ${OMP_PACKAGE} >/dev/null
  ln -sf /opt/bun-global/bin/omp /usr/local/bin/omp
}
omp --version >/dev/null`;

function argv(spec: TurnSpec): string[] {
	return [
		"omp",
		"-p",
		"--mode",
		"json",
		"--model",
		`anthropic/${spec.model}`,
		"--thinking",
		"medium",
		"--no-title",
		"--no-lsp",
		// The sandbox is the boundary.
		"--approval-mode",
		"yolo",
		// The whole tool list, built-ins and MCP tools by name: a list of
		// built-ins alone would leave the MCP tools out (observed on 19.5.0).
		"--tools",
		[
			...(spec.shell ? OMP_SHELL_TOOLS : []),
			...spec.mcpTools.map(ompMcpName),
		].join(","),
		// Only the `exporter` MCP server, from /workspace/.mcp.json (written
		// before each turn: the agent may have changed it).
		...(spec.mcpTools.length === 0 ? [] : ["--only-mcp", "exporter"]),
		"--append-system-prompt",
		spec.systemPrompt,
		// Sessions are files; every turn forks the last good one into a new
		// one, so a failed or stopped attempt stays out of the memory.
		"--session-dir",
		OMP_SESSION_DIR,
		...(spec.session === null ? [] : ["--fork", spec.session.id]),
	];
}

/**
 * How omp names a tool of the `exporter` MCP server: in lower case. omp
 * 19.5.0 registers `submissions_setFields` as `mcp__exporter_submissions_setfields`
 * and refuses the run ("Unknown tool in --tools") for any other spelling
 * (observed on the cluster, 2026-12-14).
 */
export function ompMcpName(tool: string): string {
	return `mcp__exporter_${tool}`.toLowerCase();
}

/** A tool result's content as text. */
function toolOutput(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.map((item: { type?: string; text?: string }) =>
				typeof item?.text === "string" ? item.text : `[${item?.type ?? "?"}]`,
			)
			.join("\n");
	}
	return "";
}

const num = (value: unknown) => (typeof value === "number" ? value : 0);

/**
 * One reply's tokens: input with cache reads and writes, as Claude Code's are
 * counted. omp's usage names them `input`, `output`, `cacheRead` and
 * `cacheWrite`; the Anthropic names are read too.
 */
// biome-ignore lint/suspicious/noExplicitAny: harness JSON, read defensively
function replyUsage(u: any): { input: number; output: number } {
	if (u == null || typeof u !== "object") return { input: 0, output: 0 };
	return {
		input:
			num(u.input) +
			num(u.cacheRead) +
			num(u.cacheWrite) +
			num(u.input_tokens) +
			num(u.cache_read_input_tokens) +
			num(u.cache_creation_input_tokens),
		output: num(u.output) + num(u.output_tokens),
	};
}

export function createOmpParser(): TurnParser {
	const parts: HarnessPart[] = [];
	const dirty = new Set<number>();
	/** The parts of the reply being streamed, by content index. */
	let blocks: (HarnessPart | undefined)[] = [];
	let sessionId: string | null = null;
	let lastStop: { reason: unknown; error: unknown } | null = null;
	let activity: string | null = null;
	let result: TurnResult | null = null;
	const usage = { input: 0, output: 0 };
	/** The replies that ended, and the one streaming now. */
	const done = { input: 0, output: 0 };
	let current = { input: 0, output: 0 };
	const sumUsage = () => {
		usage.input = done.input + current.input;
		usage.output = done.output + current.output;
	};

	const add = (part: Omit<HarnessPart, "position">): HarnessPart => {
		const made = { ...part, position: parts.length };
		parts.push(made);
		dirty.add(made.position);
		return made;
	};
	const touch = (part: HarnessPart) => dirty.add(part.position);
	const toolById = (id: unknown) =>
		parts.find((part) => part.kind === "tool" && part.toolCallId === id);
	const blank = {
		toolCallId: null,
		toolName: null,
		input: "",
		output: null,
		isError: false,
	};

	// biome-ignore lint/suspicious/noExplicitAny: harness JSON, read defensively
	function onEvent(ev: any): void {
		if (ev?.type === "session") {
			if (typeof ev.id === "string") sessionId = ev.id;
			return;
		}
		if (ev?.type === "message_start" && ev.message?.role === "assistant") {
			blocks = [];
			activity = "thinking";
			// The reply's usage so far (its input, at least), replaced at its end.
			current = replyUsage(ev.message.usage);
			sumUsage();
			return;
		}
		if (ev?.type === "message_update") {
			const e = ev.assistantMessageEvent ?? {};
			const index = e.contentIndex;
			let part: HarnessPart | undefined;
			if (e.type === "thinking_start")
				part = add({ kind: "thinking", ...blank });
			else if (e.type === "text_start") part = add({ kind: "text", ...blank });
			else if (e.type === "toolcall_start") {
				// The tool's ID and name may come only at toolcall_end.
				part = add({
					...blank,
					kind: "tool",
					toolCallId: typeof e.id === "string" ? e.id : "",
					toolName: typeof e.toolName === "string" ? e.toolName : "tool",
				});
			}
			if (part !== undefined) {
				blocks[index] = part;
				activity =
					part.kind === "tool"
						? `calling ${part.toolName}`
						: part.kind === "text"
							? "writing"
							: "thinking";
				return;
			}
			const current = blocks[index];
			if (current === undefined) return;
			if (e.type === "toolcall_end" && current.kind === "tool") {
				const call = e.toolCall ?? {};
				if (typeof call.id === "string") current.toolCallId = call.id;
				if (typeof call.name === "string") current.toolName = call.name;
				current.input = JSON.stringify(call.arguments ?? {}, null, 2);
				touch(current);
				return;
			}
			if (typeof e.type === "string" && e.type.endsWith("_delta")) {
				current.input += typeof e.delta === "string" ? e.delta : "";
				touch(current);
			}
			return;
		}
		if (ev?.type === "tool_execution_start") {
			activity = `running ${ev.toolName ?? "a tool"}`;
			return;
		}
		if (ev?.type === "tool_execution_end") {
			const part = toolById(ev.toolCallId);
			if (part === undefined) return;
			part.output = cutPart(toolOutput(ev.result?.content));
			part.isError = ev.isError === true;
			activity = "thinking";
			touch(part);
			return;
		}
		if (ev?.type === "message_end" && ev.message?.role === "assistant") {
			lastStop = {
				reason: ev.message.stopReason,
				error: ev.message.errorMessage,
			};
			// The reply's final usage.
			const reply = replyUsage(ev.message.usage);
			done.input += reply.input;
			done.output += reply.output;
			current = { input: 0, output: 0 };
			sumUsage();
			return;
		}
		if (ev?.type === "agent_end") {
			const ok = lastStop?.reason === "stop" && sessionId !== null;
			result =
				ok && sessionId !== null
					? { ok: true, session: { id: sessionId, at: null } }
					: {
							ok: false,
							error: String(
								(typeof lastStop?.error === "string" && lastStop.error) ||
									(lastStop === null
										? "the harness ended without an answer"
										: `the agent stopped: ${String(lastStop.reason)}`),
							),
						};
			activity = null;
		}
	}

	return {
		line(text) {
			const trimmed = text.trim();
			if (!trimmed.startsWith("{")) return;
			try {
				onEvent(JSON.parse(trimmed));
			} catch {
				// A line that is not JSON: ignored.
			}
		},
		get parts() {
			return parts;
		},
		takeDirty() {
			const changed = [...dirty]
				.sort((a, b) => a - b)
				.map((position) => parts[position])
				.filter((part): part is HarnessPart => part !== undefined)
				.map((part) => ({ ...part }));
			dirty.clear();
			return changed;
		},
		get activity() {
			return activity;
		},
		get result() {
			return result;
		},
		get usage() {
			return usage;
		},
	};
}

export const omp: Harness = {
	label: "omp",
	setup: SETUP,
	argv,
	// Wait for the MCP server's tools before the first model call.
	env: { OMP_MCP_STARTUP_TIMEOUT_MS: "0" },
	// omp reads MCP servers from the project's .mcp.json.
	files: (spec): Record<string, string> =>
		spec.mcpTools.length === 0 ? {} : { "/workspace/.mcp.json": MCP_CONFIG },
	parser: createOmpParser,
};
