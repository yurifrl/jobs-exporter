// Claude Code, headless: `claude -p --output-format stream-json` with partial
// messages. In the image at /usr/local/bin/claude, so setup installs nothing.
// The parser follows what the proof of concept learned: content blocks
// arrive as stream events (thinking blocks come with no text), the assistant
// event carries the full tool input and the reply's uuid, the user event the
// tool results, and the result event the outcome, the session and the usage.

import { cutPart } from "@exporter/agents/chat-rules";
import { MCP_CONFIG_PATH } from "../sandbox/setup.ts";
import type {
	Harness,
	HarnessPart,
	TurnParser,
	TurnResult,
	TurnSpec,
} from "./index.ts";

/** The built-in tools of a `shell: true` chat: no web fetch, no web search. */
export const SHELL_TOOLS = "Bash,Read,Edit,Write,Glob,Grep";

function argv(spec: TurnSpec): string[] {
	return [
		"claude",
		"-p",
		"--output-format",
		"stream-json",
		"--verbose",
		"--include-partial-messages",
		"--model",
		spec.model,
		// The sandbox is the boundary.
		"--dangerously-skip-permissions",
		// No auto-memory, hooks or CLAUDE.md: the session is the memory.
		"--bare",
		// Built-in tools only; the MCP tools come with the config below.
		"--tools",
		spec.shell ? SHELL_TOOLS : "",
		// The app's operations and the subagent tools: the `exporter` MCP
		// server, and no other (`--strict-mcp-config`).
		...(spec.mcpTools.length === 0
			? []
			: ["--mcp-config", MCP_CONFIG_PATH, "--strict-mcp-config"]),
		"--append-system-prompt",
		spec.systemPrompt,
		// Continue at the last good reply, as a new session (a fork): what a
		// failed or stopped attempt did stays out of the memory.
		...(spec.session === null
			? []
			: spec.session.at === null
				? ["--resume", spec.session.id, "--fork-session"]
				: [
						"--resume",
						spec.session.id,
						"--resume-session-at",
						spec.session.at,
						"--fork-session",
					]),
	];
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

export function createClaudeParser(): TurnParser {
	const parts: HarnessPart[] = [];
	const dirty = new Set<number>();
	/** The parts of the model message being streamed, by content index. */
	let blocks: (HarnessPart | undefined)[] = [];
	let sessionId: string | null = null;
	let lastReplyId: string | null = null;
	let activity: string | null = null;
	let result: TurnResult | null = null;
	const usage = { input: 0, output: 0 };
	/**
	 * Each model call's usage as it streams, by its API message id: the
	 * start gives its input, each delta its usage so far. Their sum is the
	 * turn's usage until the result event gives the total.
	 */
	const calls = new Map<string, { input: number; output: number }>();
	let currentCall: string | null = null;
	// biome-ignore lint/suspicious/noExplicitAny: harness JSON, read defensively
	const countCall = (id: string | null, u: any) => {
		if (id === null || u == null || result !== null) return;
		calls.set(id, {
			input:
				num(u.input_tokens) +
				num(u.cache_creation_input_tokens) +
				num(u.cache_read_input_tokens),
			output: num(u.output_tokens),
		});
		usage.input = 0;
		usage.output = 0;
		for (const each of calls.values()) {
			usage.input += each.input;
			usage.output += each.output;
		}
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

	// biome-ignore lint/suspicious/noExplicitAny: harness JSON, read defensively
	function onEvent(ev: any): void {
		if (ev?.type === "system" && ev.subtype === "init") {
			sessionId = typeof ev.session_id === "string" ? ev.session_id : sessionId;
			return;
		}
		if (ev?.type === "system" && ev.subtype === "status" && ev.status) {
			activity = "thinking";
			return;
		}
		if (ev?.type === "stream_event") {
			const e = ev.event ?? {};
			if (e.type === "message_start") {
				blocks = [];
				currentCall =
					typeof e.message?.id === "string" ? e.message.id : currentCall;
				countCall(currentCall, e.message?.usage);
				return;
			}
			if (e.type === "content_block_start") {
				const b = e.content_block ?? {};
				let part: HarnessPart | undefined;
				if (b.type === "thinking") {
					part = add({
						kind: "thinking",
						toolCallId: null,
						toolName: null,
						input: "",
						output: null,
						isError: false,
					});
				} else if (b.type === "text") {
					part = add({
						kind: "text",
						toolCallId: null,
						toolName: null,
						input: "",
						output: null,
						isError: false,
					});
				} else if (b.type === "tool_use") {
					part = add({
						kind: "tool",
						toolCallId: String(b.id ?? ""),
						toolName: String(b.name ?? "tool"),
						input: "",
						output: null,
						isError: false,
					});
				}
				if (part === undefined) return;
				blocks[e.index] = part;
				activity =
					part.kind === "tool"
						? `calling ${part.toolName}`
						: part.kind === "text"
							? "writing"
							: "thinking";
				return;
			}
			if (e.type === "content_block_delta") {
				const part = blocks[e.index];
				const d = e.delta ?? {};
				if (part === undefined) return;
				if (part.kind === "tool" && d.type === "input_json_delta") {
					part.input += d.partial_json ?? "";
				} else if (part.kind !== "tool") {
					part.input += d.text ?? d.thinking ?? "";
				}
				touch(part);
				return;
			}
			if (e.type === "message_delta") {
				countCall(
					typeof ev.api_message_id === "string"
						? ev.api_message_id
						: currentCall,
					e.usage,
				);
				return;
			}
			return;
		}
		if (ev?.type === "assistant") {
			if (typeof ev.uuid === "string") lastReplyId = ev.uuid;
			for (const b of ev.message?.content ?? []) {
				const part = b?.type === "tool_use" ? toolById(b.id) : undefined;
				if (part === undefined) continue;
				part.input = JSON.stringify(b.input ?? {}, null, 2);
				activity = `running ${part.toolName}`;
				touch(part);
			}
			return;
		}
		if (ev?.type === "user") {
			for (const b of ev.message?.content ?? []) {
				if (b?.type !== "tool_result") continue;
				const part = toolById(b.tool_use_id);
				if (part === undefined) continue;
				part.output = cutPart(toolOutput(b.content));
				part.isError = b.is_error === true;
				activity = "thinking";
				touch(part);
			}
			return;
		}
		if (ev?.type === "result") {
			const u = ev.usage ?? {};
			usage.input =
				num(u.input_tokens) +
				num(u.cache_creation_input_tokens) +
				num(u.cache_read_input_tokens);
			usage.output = num(u.output_tokens);
			const id = typeof ev.session_id === "string" ? ev.session_id : sessionId;
			const ok =
				ev.subtype === "success" &&
				ev.is_error !== true &&
				lastReplyId !== null &&
				id !== null;
			result =
				ok && id !== null
					? { ok: true, session: { id, at: lastReplyId } }
					: {
							ok: false,
							error: String(
								(typeof ev.result === "string" && ev.result) ||
									(Array.isArray(ev.errors) && ev.errors.join("; ")) ||
									ev.subtype ||
									"the harness ended without an answer",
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
				// A line that is not JSON: ignored, as the proof of concept did.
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

export const claudeCode: Harness = {
	label: "Claude Code",
	setup: "",
	argv,
	// A subagent call may wait up to 8 minutes before it answers.
	env: { MAX_THINKING_TOKENS: "4000", MCP_TOOL_TIMEOUT: "900000" },
	parser: createClaudeParser,
};
