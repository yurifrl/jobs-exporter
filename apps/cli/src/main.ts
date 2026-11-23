#!/usr/bin/env bun
import { readFileSync } from "node:fs";
/**
 * The `jobs` command. There is one command per procedure in the contract,
 * made when the program starts by walking the contract: `filters.run`
 * becomes `jobs filters run`, and its flags come from its input shape.
 * Nothing here names a procedure, so a procedure added to the contract
 * appears with no change to this file.
 */
import {
	contract as appContract,
	effectOf,
	type ListedProcedure,
	listProcedures,
	STARTED_BY_HEADER,
} from "@exporter/contract";
import { createORPCClient, ORPCError } from "@orpc/client";
import type { AnyContractRouter } from "@orpc/contract";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import * as z from "zod";

export const DEFAULT_API_URL = "http://127.0.0.1:4400";

/** Exit codes: 0 done, 1 the API failed or was unreachable, 2 bad usage. */
const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

/** How long one call may take, the answer included. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** Flags every command takes. An input field may not use these names. */
const GLOBAL_FLAGS = ["json", "help"];

/** A mistake in how the command was typed. Printed without a stack trace. */
export class UsageError extends Error {}

/** No answer came from the API. Printed without a stack trace. */
class UnreachableError extends Error {}

/** A procedure's input has a field no flag can carry. */
class UnsupportedInputError extends Error {}

/**
 * `json`: a field whose shape no plain flag can carry (an object, a list of
 * objects), marked `.meta({ flag: "json" })` in the contract; the flag takes
 * the value as JSON text.
 */
export type FlagKind = "string" | "number" | "integer" | "boolean" | "json";

export type Flag = {
	/** The field's name in the input shape, e.g. `filterId`. */
	key: string;
	/** The flag's name without the dashes, e.g. `filter-id`. */
	flag: string;
	kind: FlagKind;
	/** The field is a list: repeat the flag or separate values with commas. */
	many: boolean;
	/**
	 * The field may be null: `--no-<flag>` sends null, which clears it. The
	 * text "null" is never read as null.
	 */
	nullable: boolean;
	required: boolean;
	/** The allowed values, when the shape lists them. */
	choices?: unknown[];
	description?: string;
	default?: unknown;
};

/** The parts of JSON Schema this file reads. */
type JsonSchema = {
	type?: string | string[];
	anyOf?: JsonSchema[];
	properties?: Record<string, JsonSchema>;
	required?: string[];
	items?: JsonSchema;
	enum?: unknown[];
	description?: string;
	default?: unknown;
	/** Set in the contract with `.meta({ flag: "json" })`. */
	flag?: string;
};

const SCALAR_KINDS: readonly string[] = [
	"string",
	"number",
	"integer",
	"boolean",
];

function isScalarKind(type: unknown): type is FlagKind {
	return typeof type === "string" && SCALAR_KINDS.includes(type);
}

/**
 * The kind of a shape one flag can carry: a scalar, or a choice between
 * numbers and text (a CV item's number or its readable id), which the flag
 * carries as text. Undefined for any other shape.
 */
function scalarKind(schema: JsonSchema): FlagKind | undefined {
	if (isScalarKind(schema.type)) return schema.type;
	const options = schema.anyOf;
	if (
		options !== undefined &&
		options.length > 0 &&
		options.every(
			(option) => isScalarKind(option.type) && option.type !== "boolean",
		)
	) {
		return "string";
	}
	return undefined;
}

/** `filterId` and `filter_id` both become `filter-id`. */
function toFlagName(key: string): string {
	return key
		.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
		.replaceAll("_", "-");
}

/**
 * Splits "this or null" into its non-null part and whether null is allowed.
 * Zod writes `.nullable()` as `anyOf: [<shape>, { type: "null" }]`; JSON
 * Schema may also write it as `type: ["string", "null"]`.
 */
function withoutNull(property: JsonSchema): {
	schema: JsonSchema;
	nullable: boolean;
} {
	const isNull = (schema: JsonSchema) => schema.type === "null";
	const { anyOf, type } = property;
	if (anyOf?.some(isNull)) {
		const rest = anyOf.filter((schema) => !isNull(schema));
		if (rest.length === 1 && rest[0]) {
			return {
				schema: {
					...rest[0],
					description: property.description ?? rest[0].description,
					default: property.default ?? rest[0].default,
				},
				nullable: true,
			};
		}
	}
	if (Array.isArray(type) && type.includes("null")) {
		const rest = type.filter((t) => t !== "null");
		if (rest.length === 1) {
			return {
				schema: {
					...property,
					type: rest[0],
					enum: property.enum?.filter((value) => value !== null),
				},
				nullable: true,
			};
		}
	}
	return { schema: property, nullable: false };
}

function kindOf(
	key: string,
	field: JsonSchema,
): Pick<Flag, "kind" | "many" | "choices" | "nullable"> {
	const { schema: property, nullable } = withoutNull(field);
	if (field.flag === "json" || property.flag === "json") {
		return { kind: "json", many: false, nullable, choices: undefined };
	}
	// `--x` and `--no-x` cannot both mean something for a true-or-false field
	// or a list, so only text, numbers and choices may be null.
	const kind = scalarKind(property);
	if (kind !== undefined && !(nullable && kind === "boolean")) {
		return { kind, many: false, nullable, choices: property.enum };
	}
	const item = property.items;
	if (property.type === "array" && item) {
		const itemKind = scalarKind(item);
		if (!nullable && itemKind !== undefined && itemKind !== "boolean") {
			return {
				kind: itemKind,
				many: true,
				nullable: false,
				choices: item.enum,
			};
		}
	}
	throw new UnsupportedInputError(
		`The input field "${key}" cannot be given as a flag. Flags carry text, numbers, true or false, one of the listed choices, text, a number or a choice that may be cleared, or a list of text or numbers.`,
	);
}

/**
 * The flags of a command, from the procedure's Zod input shape. The shape is
 * read through its JSON Schema form, the same form the OpenAPI file and the
 * MCP tools are made from.
 */
export function flagsOf(inputSchema: unknown): Flag[] {
	if (inputSchema === undefined) {
		return [];
	}
	if (!(inputSchema instanceof z.ZodType)) {
		throw new Error("The input shape is not a Zod shape.");
	}
	const schema = z.toJSONSchema(inputSchema, {
		io: "input",
		unrepresentable: "any",
	}) as JsonSchema;
	if (schema.type !== "object") {
		throw new Error("The input shape is not an object.");
	}
	const required = new Set(schema.required ?? []);
	const flags = Object.entries(schema.properties ?? {}).map(
		([key, property]) => {
			const flag = toFlagName(key);
			if (GLOBAL_FLAGS.includes(flag)) {
				throw new UnsupportedInputError(
					`The input field "${key}" has the same name as the --${flag} flag every command takes.`,
				);
			}
			return {
				key,
				flag,
				...kindOf(key, property),
				required: required.has(key),
				description: property.description,
				default: property.default,
			} satisfies Flag;
		},
	);
	// A json flag also has `--<flag>-file`, which reads the JSON from a file.
	for (const flag of flags.filter((f) => f.kind === "json")) {
		const clash = flags.find((f) => f.flag === `${flag.flag}-file`);
		if (clash) {
			throw new UnsupportedInputError(
				`The input field "${clash.key}" has the same flag name as --${flag.flag}-file, which reads "${flag.key}" from a file.`,
			);
		}
	}
	for (const flag of flags.filter((f) => f.nullable)) {
		const clash = flags.find((f) => f.flag === `no-${flag.flag}`);
		if (clash) {
			throw new UnsupportedInputError(
				`The input field "${clash.key}" has the same flag name as --no-${flag.flag}, which clears "${flag.key}".`,
			);
		}
	}
	return flags;
}

function convert(flag: Flag, text: string): unknown {
	const value = convertKind(flag, text);
	if (flag.choices && !flag.choices.includes(value)) {
		throw new UsageError(
			`--${flag.flag} must be one of ${flag.choices.join(", ")}; got "${text}".`,
		);
	}
	return value;
}

function convertKind(flag: Flag, text: string): unknown {
	switch (flag.kind) {
		case "string":
			return text;
		case "number":
		case "integer": {
			const number = text.trim() === "" ? Number.NaN : Number(text);
			const fits =
				Number.isFinite(number) &&
				(flag.kind === "number" || Number.isInteger(number));
			if (!fits) {
				const wanted = flag.kind === "integer" ? "a whole number" : "a number";
				throw new UsageError(`--${flag.flag} needs ${wanted}; got "${text}".`);
			}
			return number;
		}
		case "json":
			try {
				return JSON.parse(text);
			} catch {
				throw new UsageError(`--${flag.flag} needs JSON; got "${text}".`);
			}
		case "boolean":
			if (text === "true") return true;
			if (text === "false") return false;
			throw new UsageError(
				`--${flag.flag} needs true or false; got "${text}".`,
			);
	}
}

function givenTwice(flag: Flag): string {
	return flag.nullable
		? `--${flag.flag} or --no-${flag.flag} was given twice.`
		: `--${flag.flag} was given twice.`;
}

export type ParsedFlags = {
	input: Record<string, unknown>;
	help: boolean;
	json: boolean;
};

/**
 * Turns the words after the command into the procedure's input. Accepts
 * `--name value` and `--name=value`; a boolean flag may stand alone. A flag
 * that takes a value takes the next word whatever it is, so `--title --help`
 * sets the title; `--json`, `--help` and `-h` count as global flags only where
 * a flag name may stand. Required flags are not checked when help is asked.
 */
export function parseFlags(
	flags: Flag[],
	args: string[],
	given: { help?: boolean; json?: boolean } = {},
): ParsedFlags {
	const parsed: ParsedFlags = {
		input: {},
		help: given.help ?? false,
		json: given.json ?? false,
	};
	const { input } = parsed;
	const rest = [...args];
	while (rest.length > 0) {
		const arg = rest.shift() as string;
		if (arg === "--help" || arg === "-h") {
			parsed.help = true;
			continue;
		}
		if (arg === "--json") {
			parsed.json = true;
			continue;
		}
		if (!arg.startsWith("--") || arg === "--") {
			throw new UsageError(`Unexpected argument "${arg}".`);
		}
		const equals = arg.indexOf("=");
		const name = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
		const flag = flags.find((f) => f.flag === name);
		const cleared = flag
			? undefined
			: flags.find((f) => f.nullable && `no-${f.flag}` === name);
		if (cleared) {
			if (equals !== -1) {
				throw new UsageError(`--${name} takes no value.`);
			}
			if (cleared.key in input) {
				throw new UsageError(givenTwice(cleared));
			}
			input[cleared.key] = null;
			continue;
		}
		const fromFile = flag
			? undefined
			: flags.find((f) => f.kind === "json" && `${f.flag}-file` === name);
		if (fromFile) {
			if (fromFile.key in input) throw new UsageError(givenTwice(fromFile));
			const path = equals === -1 ? rest.shift() : arg.slice(equals + 1);
			if (path === undefined) {
				throw new UsageError(`--${name} needs a file path.`);
			}
			let text: string;
			try {
				text = readFileSync(path, "utf8");
			} catch {
				throw new UsageError(`--${name} could not read the file "${path}".`);
			}
			try {
				input[fromFile.key] = JSON.parse(text);
			} catch {
				throw new UsageError(`--${name}: the file "${path}" is not JSON.`);
			}
			continue;
		}
		if (!flag) {
			throw new UsageError(`Unknown flag --${name}.`);
		}

		let text: string;
		const next = rest[0];
		if (equals !== -1) {
			text = arg.slice(equals + 1);
		} else if (flag.kind === "boolean" && !flag.many) {
			text =
				next === "true" || next === "false" ? (rest.shift() ?? "") : "true";
		} else if (next === undefined) {
			throw new UsageError(`--${flag.flag} needs a value.`);
		} else {
			text = rest.shift() ?? "";
		}

		if (flag.many) {
			const values = text.split(",").map((part) => convert(flag, part.trim()));
			const sofar = (input[flag.key] as unknown[] | undefined) ?? [];
			input[flag.key] = [...sofar, ...values];
		} else if (flag.key in input) {
			throw new UsageError(givenTwice(flag));
		} else {
			input[flag.key] = convert(flag, text);
		}
	}

	const missing = flags.filter((f) => f.required && !(f.key in input));
	if (!parsed.help && missing.length > 0) {
		const names = missing.map((f) => `--${f.flag}`).join(", ");
		throw new UsageError(
			`Missing required flag${missing.length > 1 ? "s" : ""}: ${names}.`,
		);
	}
	return parsed;
}

/** Lines of cells, with every column but the last padded to one width. */
function columns(rows: string[][], indent = ""): string {
	const widths: number[] = [];
	for (const row of rows) {
		row.forEach((cell, i) => {
			widths[i] = Math.max(widths[i] ?? 0, cell.length);
		});
	}
	return rows
		.map((row) =>
			(
				indent +
				row
					.map((cell, i) =>
						i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0),
					)
					.join("  ")
			).trimEnd(),
		)
		.join("\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cell(value: unknown): string {
	if (value === null || value === undefined) return "";
	return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** A table for a list of records, `key  value` lines for one record. */
export function formatResult(result: unknown): string {
	if (Array.isArray(result)) {
		if (result.length === 0) return "(none)";
		if (result.every(isRecord)) {
			const keys = [...new Set(result.flatMap((row) => Object.keys(row)))];
			return columns([
				keys,
				...result.map((row) => keys.map((key) => cell(row[key]))),
			]);
		}
		return result.map(cell).join("\n");
	}
	if (isRecord(result)) {
		// `submissions text` answers `{ text }`: print the text, not a `text` row.
		const keys = Object.keys(result);
		if (
			keys.length === 1 &&
			keys[0] === "text" &&
			typeof result.text === "string"
		) {
			return result.text;
		}
		return columns(Object.entries(result).map(([k, v]) => [k, cell(v)]));
	}
	return cell(result);
}

function summaryOf({ procedure }: ListedProcedure): string {
	return procedure["~orpc"].route.summary ?? "";
}

/**
 * The commands as `name  effect  summary` lines, one column width for all,
 * with a blank line between groups (`filters ...`, `runs ...`).
 */
function commandList(procedures: ListedProcedure[]): string {
	const lines = columns(
		procedures.map((listed) => [
			listed.path.join(" "),
			effectOf(listed.procedure) ?? "",
			summaryOf(listed),
		]),
		"  ",
	).split("\n");
	return lines
		.flatMap((line, i) => {
			const group = procedures[i]?.path[0];
			const previous = procedures[i - 1]?.path[0];
			return i > 0 && group !== previous ? ["", line] : [line];
		})
		.join("\n");
}

function topHelp(procedures: ListedProcedure[], apiUrl: string): string {
	return [
		"Usage: jobs <command> [flags]",
		"",
		"Commands (name, effect, what it does):",
		commandList(procedures),
		"",
		"Effects: read returns stored data; write changes stored data;",
		"costly starts a run that may bill records.",
		"",
		'Run "jobs <command> --help" to list a command\'s flags.',
		"",
		"Flags for every command:",
		columns(
			[
				["--json", "Print the raw result as JSON"],
				["--help", "Show this help, or a command's flags"],
			],
			"  ",
		),
		"",
		`API: ${apiUrl} (set EXPORTER_API_URL to change it)`,
	].join("\n");
}

/** The commands under a group such as `filters`. */
function groupHelp(group: string[], procedures: ListedProcedure[]): string {
	return [
		`Usage: jobs ${group.join(" ")} <command> [flags]`,
		"",
		"Commands:",
		commandList(procedures),
	].join("\n");
}

function flagUsage(flag: Flag): string {
	if (flag.kind === "boolean" && !flag.many) return `--${flag.flag}`;
	const value = flag.choices ? flag.choices.join("|") : flag.kind;
	return `--${flag.flag} <${value}>${flag.many ? "..." : ""}`;
}

function commandHelp(listed: ListedProcedure, flags: Flag[]): string {
	const usage = flags.filter((f) => f.required).map(flagUsage);
	const rows = flags.map((flag) => {
		const notes = [
			flag.required ? "required" : "",
			flag.nullable ? `or --no-${flag.flag} to clear` : "",
			flag.many ? "repeat it, or separate values with commas" : "",
			flag.default === undefined
				? ""
				: `default ${JSON.stringify(flag.default)}`,
			flag.description ?? "",
		];
		return [flagUsage(flag), notes.filter(Boolean).join("; ")];
	});
	// A json flag can also be read from a file.
	for (const flag of flags.filter((f) => f.kind === "json")) {
		rows.push([
			`--${flag.flag}-file <path>`,
			`the same as --${flag.flag}, read from a file of JSON`,
		]);
	}
	return [
		`Usage: jobs ${[...listed.path, ...usage].join(" ")}${flags.length > usage.length ? " [flags]" : ""}`,
		"",
		summaryOf(listed),
		`Effect: ${effectOf(listed.procedure) ?? "none"}`,
		"",
		"Flags:",
		columns([...rows, ["--json", "Print the raw result as JSON"]], "  "),
	].join("\n");
}

/** True for the API's error body: `{ code, status, message }`. */
function isErrorBody(
	body: unknown,
): body is { code: string; status?: unknown; message: string; data?: unknown } {
	return (
		isRecord(body) &&
		typeof body.code === "string" &&
		typeof body.message === "string"
	);
}

/** Calls one procedure over HTTP with oRPC's typed client. */
async function callApi(
	contract: AnyContractRouter,
	apiUrl: string,
	path: string[],
	input: unknown,
	timeoutMs: number,
): Promise<unknown> {
	const link = new OpenAPILink(contract, {
		url: `${apiUrl}/api`,
		headers: { [STARTED_BY_HEADER]: "cli" },
		fetch: async (request, init) => {
			const timeout = AbortSignal.timeout(timeoutMs);
			try {
				const response = await fetch(request, {
					...init,
					signal: AbortSignal.any([request.signal, timeout]),
				});
				// Read the whole answer here, so the time limit covers it too.
				const body = [204, 205, 304].includes(response.status)
					? null
					: await response.arrayBuffer();
				return new Response(body, {
					status: response.status,
					statusText: response.statusText,
					headers: response.headers,
				});
			} catch (cause) {
				if (timeout.aborted) {
					throw new UnreachableError(
						`The exporter API at ${apiUrl} did not answer within ${timeoutMs / 1000} s.`,
						{ cause },
					);
				}
				// fetch rejects only when no HTTP reply arrived at all.
				throw new UnreachableError(
					`Could not reach the exporter API at ${apiUrl}. Is it running? (EXPORTER_API_URL sets the address.)`,
					{ cause },
				);
			}
		},
		// The API sends every error, its own 403, 404 and 500 included, as
		// `{ code, status, message }`; oRPC alone reads only its own shape.
		customErrorResponseBodyDecoder: (body, response) =>
			isErrorBody(body)
				? new ORPCError(body.code, {
						status:
							typeof body.status === "number" && body.status >= 400
								? body.status
								: response.status,
						message: body.message,
						data: body.data,
					})
				: null,
	});
	// The command is chosen at run time, so the typed client is walked by
	// name instead of being called as `client.filters.run(...)`.
	let node: unknown = createORPCClient(link);
	for (const key of path) {
		node = Reflect.get(node as object, key);
	}
	return await (node as (input: unknown) => Promise<unknown>)(input);
}

function describeApiError(error: ORPCError<string, unknown>): string {
	const lines = [
		`API error: ${error.message} (${error.code}, ${error.status})`,
	];
	const data = isRecord(error.data) ? error.data : {};
	if (Array.isArray(data.issues)) {
		for (const issue of data.issues.filter(isRecord)) {
			const where = Array.isArray(issue.path) ? issue.path.join(".") : "";
			lines.push(`  ${where ? `${where}: ` : ""}${cell(issue.message)}`);
		}
	}
	// An answer in no known shape, for example from a proxy in between.
	if (typeof data.body === "string" && data.body.trim() !== "") {
		lines.push(`  ${data.body.trim().slice(0, 300)}`);
	}
	return lines.join("\n");
}

export type RunOptions = {
	/** The contract to make commands from. Tests pass a small one. */
	contract?: AnyContractRouter;
	env?: Record<string, string | undefined>;
	out?: (text: string) => void;
	err?: (text: string) => void;
	/** How long one call may take. 30 seconds unless set. */
	timeoutMs?: number;
};

/** Runs one `jobs` invocation and returns its exit code. */
export async function run(
	argv: string[],
	options: RunOptions = {},
): Promise<number> {
	const contract = options.contract ?? appContract;
	const env = options.env ?? process.env;
	const out = options.out ?? ((text) => process.stdout.write(`${text}\n`));
	const err = options.err ?? ((text) => process.stderr.write(`${text}\n`));
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const apiUrl = (env.EXPORTER_API_URL || DEFAULT_API_URL).replace(/\/+$/, "");

	// Global flags may come before the command: `jobs --json ping`. The
	// command is then every word before the first flag; the flags after it,
	// global ones included, are read with the command's own flags.
	let leadingHelp = false;
	let leadingJson = false;
	const words: string[] = [];
	let at = 0;
	for (; at < argv.length; at++) {
		const arg = argv[at] as string;
		const beforeCommand = words.length === 0;
		if (beforeCommand && (arg === "--help" || arg === "-h")) leadingHelp = true;
		else if (beforeCommand && arg === "--json") leadingJson = true;
		else if (arg.startsWith("-")) break;
		else words.push(arg);
	}
	const flagArgs = argv.slice(at);

	const procedures = listProcedures(contract);
	if (words.length === 0) {
		if (flagArgs.length > 0) {
			err(
				`Expected a command before ${flagArgs[0]}. Run "jobs --help" to list the commands.`,
			);
			return EXIT_USAGE;
		}
		out(topHelp(procedures, apiUrl));
		return leadingHelp ? EXIT_OK : EXIT_USAGE;
	}
	const listed = procedures.find((p) => p.name === words.join("."));
	const inGroup = procedures.filter(
		(p) =>
			p.path.length > words.length &&
			words.every((word, i) => p.path[i] === word),
	);
	if (!listed && inGroup.length > 0) {
		const helpOnly = flagArgs.every((arg) => arg === "--help" || arg === "-h");
		if (!helpOnly) {
			err(
				`"jobs ${words.join(" ")}" needs a command before ${flagArgs[0]}. Run "jobs ${words.join(" ")} --help" to list them.`,
			);
			return EXIT_USAGE;
		}
		out(groupHelp(words, inGroup));
		return leadingHelp || flagArgs.length > 0 ? EXIT_OK : EXIT_USAGE;
	}
	if (!listed) {
		err(
			`Unknown command "${words.join(" ")}". Run "jobs --help" to list the commands.`,
		);
		return EXIT_USAGE;
	}
	const command = `jobs ${listed.path.join(" ")}`;

	let flags: Flag[];
	try {
		flags = flagsOf(listed.procedure["~orpc"].inputSchema);
	} catch (error) {
		if (!(error instanceof UnsupportedInputError)) throw error;
		err(`${command} cannot be run from the command line: ${error.message}`);
		return EXIT_FAILED;
	}

	try {
		const parsed = parseFlags(flags, flagArgs, {
			help: leadingHelp,
			json: leadingJson,
		});
		if (parsed.help) {
			out(commandHelp(listed, flags));
			return EXIT_OK;
		}
		const result = await callApi(
			contract,
			apiUrl,
			listed.path,
			parsed.input,
			timeoutMs,
		);
		out(parsed.json ? JSON.stringify(result, null, 2) : formatResult(result));
		return EXIT_OK;
	} catch (error) {
		if (error instanceof UsageError) {
			err(`${error.message} Run "${command} --help" to list its flags.`);
			return EXIT_USAGE;
		}
		if (error instanceof UnreachableError) {
			err(error.message);
			return EXIT_FAILED;
		}
		if (error instanceof ORPCError) {
			err(describeApiError(error));
			return EXIT_FAILED;
		}
		throw error;
	}
}

if (import.meta.main) {
	process.exitCode = await run(process.argv.slice(2));
}
