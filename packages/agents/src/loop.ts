// The agent loop's decisions, pure: given the messages so far and what the
// model said, what comes next. The Temporal workflow only runs these and
// the activities; it decides nothing itself. Imports nothing, because the
// workflow's sandbox bundles this file (`@exporter/agents/loop`).
// See "Worker" in docs/designs/submission-manager-sm6.md.

/** `maxSteps` when the file names none, and the most a file may name. */
export const DEFAULT_MAX_STEPS = 12;
export const MAX_STEPS_LIMIT = 40;
/** How deep agents may call agents: a top-level run is depth 0. */
export const MAX_DEPTH = 3;
/** The most tool calls of one model reply that are run; the rest are refused. */
export const MAX_CALLS_PER_STEP = 8;
/** The most child runs in the whole tree of one top-level run. */
export const MAX_CHILD_RUNS = 10;
/** The most top-level runs in the state `running` at once. */
export const MAX_RUNNING_RUNS = 3;
/**
 * The default ceiling on the tokens (input and output, over every model call)
 * one run may use; `AGENT_MAX_TOKENS` changes it.
 */
export const DEFAULT_MAX_TOKENS = 400_000;
/** A tool result longer than this goes back to the model cut, with a note. */
export const MAX_RESULT_CHARS = 20_000;
/** The longest `request` or `result` a step row keeps, in characters. */
export const STEP_TEXT_LIMIT = 2000;
/**
 * The messages of a run travel through Temporal on every model step, so their
 * total size is kept below this: older tool results are replaced by a note.
 */
export const MAX_HISTORY_CHARS = 400_000;

/** What the model asked for: one tool, with the input it chose. */
export type ToolCall = { id: string; name: string; input: unknown };

/** The outcome of one tool call, as the model reads it. */
export type ToolResult = {
	id: string;
	name: string;
	text: string;
	/** False when the call failed; `text` is then the error. */
	ok: boolean;
};

/** One entry of the conversation. Plain data, so Temporal can carry it. */
export type Message =
	| { role: "user"; text: string }
	| { role: "assistant"; text: string; calls: ToolCall[] }
	| { role: "tool"; results: ToolResult[] };

/** What one model call returned. */
export type ModelReply = {
	text: string;
	calls: ToolCall[];
	inputTokens: number;
	outputTokens: number;
};

/** What to do after a model call. */
export type Decision =
	| { kind: "answer"; answer: string }
	| { kind: "calls"; calls: ToolCall[] }
	| { kind: "stop"; error: string; answer: string | null };

/** The run's inputs as the first message: one `name: value` line each. */
export function firstMessage(
	inputs: readonly { name: string; value: string }[],
): Message {
	return {
		role: "user",
		text:
			inputs.length === 0
				? "(no inputs)"
				: inputs.map((input) => `${input.name}: ${input.value}`).join("\n"),
	};
}

/** The model-facing name of an operation: `submissions.get` is `submissions_get`. */
export function operationToolName(operation: string): string {
	return operation.replaceAll(".", "_");
}

/** The model-facing name of a callable agent. */
export function agentToolName(agent: string): string {
	return `agent_${agent}`;
}

export type ToolTarget =
	| { kind: "operation"; operation: string }
	| { kind: "agent"; agent: string };

/**
 * Which operation or agent a tool name means, among those the file lists;
 * undefined for any other name (the model made it up, or it is not allowed).
 */
export function resolveTool(
	toolName: string,
	allowed: { tools: readonly string[]; agents: readonly string[] },
): ToolTarget | undefined {
	for (const operation of allowed.tools) {
		if (operationToolName(operation) === toolName) {
			return { kind: "operation", operation };
		}
	}
	for (const agent of allowed.agents) {
		if (agentToolName(agent) === toolName) return { kind: "agent", agent };
	}
	return undefined;
}

/**
 * What to do with the model's reply. `modelSteps` counts this reply. A reply
 * without a tool call is the answer; one that still wants tools on the last
 * allowed step ends the run as failed, keeping its text.
 */
export function decide(
	reply: Pick<ModelReply, "text" | "calls">,
	modelSteps: number,
	maxSteps: number,
): Decision {
	const text = reply.text.trim();
	if (reply.calls.length === 0) {
		return text === ""
			? {
					kind: "stop",
					error: "the model ended without an answer",
					answer: null,
				}
			: { kind: "answer", answer: text };
	}
	if (modelSteps >= maxSteps) {
		return {
			kind: "stop",
			error: `reached maxSteps (${maxSteps}) without a final answer`,
			answer: text === "" ? null : text,
		};
	}
	return { kind: "calls", calls: reply.calls };
}

/** What the model reads for a call it asked for beyond `MAX_CALLS_PER_STEP`. */
export const TOO_MANY_CALLS = `too many tool calls in one step: at most ${MAX_CALLS_PER_STEP} are run for one reply, and this one was not run. Ask again in the next step if it is still needed`;

/** The calls of one reply that are run, and the ones set aside (in order). */
export function splitCalls(calls: readonly ToolCall[]): {
	run: ToolCall[];
	skipped: ToolCall[];
} {
	return {
		run: calls.slice(0, MAX_CALLS_PER_STEP),
		skipped: calls.slice(MAX_CALLS_PER_STEP),
	};
}

/** Why a run that has used `used` tokens must stop, or undefined. */
export function tokenCeilingError(
	used: number,
	max: number,
): string | undefined {
	return used > max
		? `the run used ${used} tokens, over its ceiling of ${max} (AGENT_MAX_TOKENS)`
		: undefined;
}

/** Why an agent at `depth` may not call another agent, or undefined. */
export function depthRefusal(depth: number): string | undefined {
	return depth + 1 > MAX_DEPTH
		? `agents may call agents only ${MAX_DEPTH} levels deep, and this one is at level ${depth}`
		: undefined;
}

/** A tool result the model reads: cut at `MAX_RESULT_CHARS`, with a note. */
export function cutResult(text: string): string {
	if (text.length <= MAX_RESULT_CHARS) return text;
	return `${text.slice(0, MAX_RESULT_CHARS)}\n[cut: the result has ${text.length} characters; only the first ${MAX_RESULT_CHARS} are shown]`;
}

/** Text for a step row: at most `STEP_TEXT_LIMIT` characters. */
export function clip(text: string): string {
	return text.length <= STEP_TEXT_LIMIT
		? text
		: `${text.slice(0, STEP_TEXT_LIMIT - 1)}…`;
}

/** A tool's input as the text of a step row. */
export function inputText(input: unknown): string {
	if (input === undefined) return "";
	return clip(typeof input === "string" ? input : JSON.stringify(input));
}

function sizeOf(messages: readonly Message[]): number {
	let total = 0;
	for (const message of messages) {
		if (message.role === "user") total += message.text.length;
		else if (message.role === "assistant") {
			total += message.text.length;
			for (const call of message.calls) {
				total += (JSON.stringify(call.input) ?? "").length;
			}
		} else {
			for (const result of message.results) total += result.text.length;
		}
	}
	return total;
}

const LEFT_OUT =
	"[an earlier result was left out to keep the conversation short]";

/**
 * Keeps the conversation under `limit` characters: while it is over, the
 * results of the oldest tool message that is still whole are replaced by a
 * note. The newest tool message is never touched. Always returns a new array.
 */
export function compact(
	messages: readonly Message[],
	limit = MAX_HISTORY_CHARS,
): Message[] {
	if (sizeOf(messages) <= limit) return [...messages];
	const copy = messages.map((message) =>
		message.role === "tool"
			? { ...message, results: message.results.map((r) => ({ ...r })) }
			: message,
	);
	const newestTool = copy.findLastIndex((message) => message.role === "tool");
	for (let i = 0; i < newestTool && sizeOf(copy) > limit; i++) {
		const message = copy[i];
		if (message?.role !== "tool") continue;
		for (const result of message.results) {
			if (result.text !== LEFT_OUT) result.text = LEFT_OUT;
		}
	}
	return copy;
}
