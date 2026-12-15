// The harnesses a chat can run (S68). Everything specific to one is in its
// own file: its label, its setup, the argv of one turn, and a pure parser
// from the lines it prints to the parts of a reply, its result and its usage.

import type {
	Harness as HarnessName,
	PartKind,
} from "@exporter/agents/chat-rules";
import { claudeCode } from "./claude-code.ts";
import { omp } from "./omp.ts";

/** One part of a reply as the parser holds it. */
export type HarnessPart = {
	position: number;
	kind: PartKind;
	toolCallId: string | null;
	toolName: string | null;
	/** The thinking or text, or the tool's input. */
	input: string;
	output: string | null;
	isError: boolean;
};

/** Where the next turn forks the harness's session from. */
export type Session = { id: string; at: string | null };

export type TurnResult =
	| { ok: true; session: Session }
	| { ok: false; error: string };

/** Reads one turn's output, line by line. Pure: no I/O, no clock. */
export type TurnParser = {
	/** One line of the harness's stdout; a line that is not JSON is ignored. */
	line(text: string): void;
	/** Every part so far, in position order. */
	readonly parts: readonly HarnessPart[];
	/** The parts changed since the last call, in position order. */
	takeDirty(): HarnessPart[];
	/** A short line of what it is doing ("running Bash"). */
	readonly activity: string | null;
	/** Set once the harness printed its result. */
	readonly result: TurnResult | null;
	/** Tokens the harness reported so far. */
	readonly usage: { input: number; output: number };
};

export type TurnSpec = {
	model: string;
	/** True: the harness's built-in tools (shell, files). */
	shell: boolean;
	systemPrompt: string;
	/** The last good reply to fork from; null for the first turn. */
	session: Session | null;
	/** The tools of the `exporter` MCP server, as `tools.json` names them. */
	mcpTools: readonly string[];
};

export type Harness = {
	label: string;
	/** Shell run as root at bring-up, after `exporter-agent` is installed. */
	setup: string;
	/** The command of one turn; the prompt arrives on stdin. */
	argv(spec: TurnSpec): string[];
	/** Variables the turn adds to the agent's environment. */
	env: Record<string, string>;
	/** Files the turn writes under /workspace before it starts, by path. */
	files?(spec: TurnSpec): Record<string, string>;
	parser(): TurnParser;
};

const HARNESSES: Record<HarnessName, Harness> = {
	"claude-code": claudeCode,
	omp,
};

/** The harness of a chat, or null when it is not built yet. */
export function harnessOf(name: HarnessName): Harness | null {
	return HARNESSES[name] ?? null;
}
