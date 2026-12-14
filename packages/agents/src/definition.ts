// Agent files: reading, validating, and checking the inputs of a run. See
// "The agent file" in docs/designs/submission-manager-sm6.md.
//
// The operations an agent may call are named by the contract, which this
// package does not import: the caller passes what exists (`KnownOperations`).
// A file that does not validate is still returned, with `valid: false` and
// the reason in `error`, so the page can show it; it cannot run.

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import * as z from "zod";
import {
	DEFAULT_MAX_TURN_MINUTES,
	HARNESSES,
	type Harness,
	MAX_TURN_MINUTES_LIMIT,
} from "./chat-rules.ts";
import { DEFAULT_MAX_STEPS, MAX_STEPS_LIMIT } from "./loop.ts";

export const INPUT_TYPES = ["text", "number", "yes_no"] as const;
export type InputType = (typeof INPUT_TYPES)[number];

/** The operations that exist, and whether only a person may call each. */
export type KnownOperations = ReadonlyMap<string, { attendedOnly: boolean }>;

export type AgentInput = {
	name: string;
	type: InputType;
	description: string;
	required: boolean;
};

export type AgentDefinition = {
	/** The file's name without `.yaml`. */
	name: string;
	description: string;
	inputs: AgentInput[];
	/** `default` (the chat's model) or a model id. */
	model: string;
	maxSteps: number;
	/** Operation names from the contract, e.g. `submissions.get`. */
	tools: string[];
	/** Other agents this one may call. */
	agents: string[];
	/**
	 * The harness in a sandbox (S72): `claude-code` (the default) or `omp`.
	 * The local runtime ignores it.
	 */
	harness: Harness;
	/**
	 * True: the harness's built-in tools (shell, files) in a sandbox, and
	 * blank helpers. False (the default): only the MCP tools. The local
	 * runtime refuses a file with `shell: true` (`checkRuntime`).
	 */
	shell: boolean;
	/** The longest a turn may run in a sandbox, 1 to 240 minutes. */
	maxTurnMinutes: number;
	/**
	 * Starts a chat on a cron expression read in `APP_TIMEZONE`, with this
	 * message and these inputs (S75); sandbox only. Null: no schedule.
	 */
	schedule: AgentSchedule | null;
	/** True: `POST /hooks/agents/<name>` starts a chat (S75); sandbox only. */
	webhook: boolean;
	instructions: string;
	valid: boolean;
	/** Why the file cannot run; null when valid. */
	error: string | null;
};

/** When a scheduled chat starts, and what it is told. */
export type AgentSchedule = {
	/** Five fields, read in `APP_TIMEZONE`; Temporal checks it fully. */
	cron: string;
	/** The text of the chat's first message, after the input lines. */
	message: string;
	/** Checked against the file's inputs when the file is read. */
	inputs: RunInput[];
};

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/**
 * The shape of a five-field cron expression. The full check is Temporal's,
 * when the schedule is made; its refusal is logged by the reconcile.
 */
const CRON = /^\S+(\s+\S+){4}$/;
const INPUT_NAME = /^[A-Za-z][A-Za-z0-9]*$/;
/**
 * `agents/runs` would clash with `GET /agents/runs`, and `agents/chats` with
 * `GET /agents/chats`.
 */
const RESERVED = new Set(["runs", "chats"]);
const EXTENSION = ".yaml";

const InputSpec = z.strictObject({
	type: z.enum(INPUT_TYPES),
	description: z.string().default(""),
	required: z.boolean().default(false),
});

const AgentFile = z.strictObject({
	name: z.string().regex(NAME, "must be lower case letters, digits and dashes"),
	description: z.string().trim().min(1),
	inputs: z.record(z.string().regex(INPUT_NAME), InputSpec).default({}),
	model: z.string().trim().min(1).default("default"),
	maxSteps: z
		.number()
		.int()
		.min(1)
		.max(MAX_STEPS_LIMIT)
		.default(DEFAULT_MAX_STEPS),
	tools: z.array(z.string().min(1)).default([]),
	agents: z.array(z.string().regex(NAME)).default([]),
	harness: z.enum(HARNESSES).default("claude-code"),
	shell: z.boolean().default(false),
	maxTurnMinutes: z
		.number()
		.int()
		.min(1)
		.max(MAX_TURN_MINUTES_LIMIT)
		.default(DEFAULT_MAX_TURN_MINUTES),
	schedule: z
		.strictObject({
			cron: z
				.string()
				.trim()
				.regex(CRON, "must be a cron expression of five fields")
				.transform((cron) => cron.split(/\s+/).join(" ")),
			message: z.string().trim().min(1),
			inputs: z
				.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
				.default({}),
		})
		.optional(),
	webhook: z.boolean().default(false),
	instructions: z.string().trim().min(1),
});

function issuesText(error: z.ZodError): string {
	return error.issues
		.map((issue) => {
			const where = issue.path.join(".");
			return where === "" ? issue.message : `${where}: ${issue.message}`;
		})
		.join("; ");
}

function invalid(name: string, error: string): AgentDefinition {
	return {
		name,
		description: "",
		inputs: [],
		model: "default",
		maxSteps: DEFAULT_MAX_STEPS,
		tools: [],
		agents: [],
		harness: "claude-code",
		shell: false,
		maxTurnMinutes: DEFAULT_MAX_TURN_MINUTES,
		schedule: null,
		webhook: false,
		instructions: "",
		valid: false,
		error,
	};
}

/** What is wrong with the tools a file lists, or undefined. */
function toolProblem(
	tools: readonly string[],
	known: KnownOperations,
): string | undefined {
	const seen = new Set<string>();
	for (const tool of tools) {
		if (seen.has(tool)) return `tools: "${tool}" is listed twice`;
		seen.add(tool);
		if (tool.startsWith("agents.")) {
			return `tools: "${tool}" is not allowed; an agent calls other agents only through its agents list`;
		}
		const operation = known.get(tool);
		if (operation === undefined) return `tools: "${tool}" is not an operation`;
		if (operation.attendedOnly) {
			return `tools: "${tool}" is only for the page and the CLI, so an agent cannot call it`;
		}
	}
	return undefined;
}

/**
 * Reads one file's text: the YAML shape, the name against the file's name,
 * the tools against `known`. Checks nothing that needs the other files.
 */
export function parseAgent(
	fileName: string,
	text: string,
	known: KnownOperations,
): AgentDefinition {
	const stem = fileName.endsWith(EXTENSION)
		? fileName.slice(0, -EXTENSION.length)
		: fileName;
	let raw: unknown;
	try {
		raw = parse(text);
	} catch (error) {
		return invalid(
			stem,
			`not valid YAML: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`,
		);
	}
	const parsed = AgentFile.safeParse(raw);
	if (!parsed.success) return invalid(stem, issuesText(parsed.error));
	const file = parsed.data;
	const definition: AgentDefinition = {
		name: file.name,
		description: file.description,
		inputs: Object.entries(file.inputs).map(([name, spec]) => ({
			name,
			type: spec.type,
			description: spec.description,
			required: spec.required,
		})),
		model: file.model,
		maxSteps: file.maxSteps,
		tools: file.tools,
		agents: file.agents,
		harness: file.harness,
		shell: file.shell,
		maxTurnMinutes: file.maxTurnMinutes,
		schedule:
			file.schedule === undefined
				? null
				: {
						cron: file.schedule.cron,
						message: file.schedule.message,
						inputs: Object.entries(file.schedule.inputs).map(
							([name, value]) => ({
								name,
								value: typeof value === "string" ? value : String(value),
							}),
						),
					},
		webhook: file.webhook,
		instructions: file.instructions,
		valid: true,
		error: null,
	};
	const problem = (() => {
		if (file.name !== stem) {
			return `name "${file.name}" must equal the file name "${stem}"`;
		}
		if (RESERVED.has(file.name)) return `"${file.name}" is a reserved name`;
		const submissionId = definition.inputs.find(
			(i) => i.name === "submissionId",
		);
		if (submissionId !== undefined && submissionId.type !== "number") {
			return "inputs.submissionId must have type number";
		}
		if (file.agents.includes(file.name)) {
			return "agents: an agent cannot call itself";
		}
		if (definition.schedule !== null) {
			const checked = checkInputs(definition, definition.schedule.inputs);
			if (!checked.ok) return `schedule.inputs: ${checked.error}`;
		}
		return toolProblem(file.tools, known);
	})();
	return problem === undefined
		? definition
		: { ...definition, name: stem, valid: false, error: problem };
}

/**
 * Checks what needs the other files: a listed agent exists, and no agent
 * reaches itself through the agents it calls. Returns the definitions with
 * the failing ones marked invalid.
 */
export function checkAgentGraph(
	definitions: readonly AgentDefinition[],
): AgentDefinition[] {
	const byName = new Map(definitions.map((d) => [d.name, d]));
	/** The path from `start` back to `start`, or undefined. */
	function cycleFrom(start: string): string[] | undefined {
		const walk = (name: string, trail: string[]): string[] | undefined => {
			for (const next of byName.get(name)?.agents ?? []) {
				if (next === start) return [...trail, next];
				if (trail.includes(next)) continue;
				const found = walk(next, [...trail, next]);
				if (found) return found;
			}
			return undefined;
		};
		return walk(start, [start]);
	}
	return definitions.map((definition) => {
		if (!definition.valid) return definition;
		const missing = definition.agents.find((name) => !byName.has(name));
		if (missing !== undefined) {
			return {
				...definition,
				valid: false,
				error: `agents: there is no agent file "${missing}"`,
			};
		}
		const cycle = cycleFrom(definition.name);
		if (cycle !== undefined) {
			return {
				...definition,
				valid: false,
				error: `agents: ${cycle.join(" -> ")} calls itself through other agents`,
			};
		}
		return definition;
	});
}

/**
 * Every `.yaml` file in `dir`, parsed and checked, sorted by name. A folder
 * that does not exist has no agents. Other files are ignored.
 */
export async function readAgents(
	dir: string,
	known: KnownOperations,
): Promise<AgentDefinition[]> {
	let files: string[];
	try {
		files = (await readdir(dir)).filter((file) => file.endsWith(EXTENSION));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	const parsed = await Promise.all(
		files.map(async (file) =>
			parseAgent(file, await readFile(path.join(dir, file), "utf8"), known),
		),
	);
	return checkAgentGraph(parsed).sort((a, b) => a.name.localeCompare(b.name));
}

/** Where agents run (S70). */
export type AgentsRuntime = "local" | "substrate";

/**
 * Why a file cannot run on `runtime`, or undefined. The local runtime has no
 * sandbox, so a file that needs one (`shell: true`) is refused there.
 */
export function checkRuntime(
	definition: Pick<AgentDefinition, "name" | "shell">,
	runtime: AgentsRuntime,
): string | undefined {
	if (runtime === "local" && definition.shell) {
		return `agent "${definition.name}" needs a sandbox (shell: true); set AGENTS_RUNTIME=substrate`;
	}
	return undefined;
}

export type RunInput = { name: string; value: string };

export type InputCheck =
	| { ok: true; inputs: RunInput[]; submissionId: number | null }
	| { ok: false; error: string };

/**
 * Checks the inputs a run was asked with against the file: no unknown or
 * repeated name, every required one present, each of its type. An empty
 * value counts as not given. The values come back normalised: a number as
 * its plain text, a yes or no in lower case.
 */
export function checkInputs(
	definition: Pick<AgentDefinition, "name" | "inputs">,
	given: readonly RunInput[],
): InputCheck {
	const byName = new Map(definition.inputs.map((input) => [input.name, input]));
	const seen = new Set<string>();
	const inputs: RunInput[] = [];
	for (const { name, value } of given) {
		const spec = byName.get(name);
		if (spec === undefined) {
			return {
				ok: false,
				error: `${definition.name} has no input "${name}"`,
			};
		}
		if (seen.has(name))
			return { ok: false, error: `input "${name}" is given twice` };
		seen.add(name);
		const text = value.trim();
		if (text === "") continue;
		if (spec.type === "number") {
			if (!Number.isFinite(Number(text))) {
				return { ok: false, error: `input "${name}" must be a number` };
			}
			inputs.push({ name, value: String(Number(text)) });
		} else if (spec.type === "yes_no") {
			const lower = text.toLowerCase();
			if (lower !== "yes" && lower !== "no") {
				return { ok: false, error: `input "${name}" must be yes or no` };
			}
			inputs.push({ name, value: lower });
		} else {
			inputs.push({ name, value });
		}
	}
	for (const spec of definition.inputs) {
		if (spec.required && !inputs.some((input) => input.name === spec.name)) {
			return { ok: false, error: `input "${spec.name}" is required` };
		}
	}
	const id = inputs.find((input) => input.name === "submissionId");
	const submissionId = id === undefined ? null : Number(id.value);
	if (
		submissionId !== null &&
		!(Number.isInteger(submissionId) && submissionId > 0)
	) {
		return {
			ok: false,
			error: 'input "submissionId" must be a positive whole number',
		};
	}
	return { ok: true, inputs, submissionId };
}

/**
 * The JSON Schema of the tool a calling agent sees for `definition`: its
 * inputs. A model may send a number or a boolean; `inputsFromTool` turns what
 * it sends into text.
 */
export function agentToolSchema(
	definition: Pick<AgentDefinition, "inputs">,
): Record<string, unknown> {
	const properties: Record<string, unknown> = {};
	for (const input of definition.inputs) {
		properties[input.name] = {
			type: input.type === "number" ? "number" : "string",
			...(input.type === "yes_no" ? { enum: ["yes", "no"] } : {}),
			...(input.description === "" ? {} : { description: input.description }),
		};
	}
	return {
		type: "object",
		properties,
		required: definition.inputs.filter((i) => i.required).map((i) => i.name),
		additionalProperties: false,
	};
}

/** What a model sent to an agent tool, as run inputs (text values). */
export function inputsFromTool(input: unknown): RunInput[] {
	if (typeof input !== "object" || input === null || Array.isArray(input)) {
		return [];
	}
	return Object.entries(input).flatMap(([name, value]) =>
		value === null || value === undefined
			? []
			: [
					{
						name,
						value: typeof value === "string" ? value : JSON.stringify(value),
					},
				],
	);
}
