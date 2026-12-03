/**
 * The `shell` check and dataset (ST5): a simulated terminal. No real shell
 * ever runs: a command line is looked up in the dataset's table of commands
 * and its fixed output is returned, with a few pipe filters (`grep`, `head`,
 * `tail`, `wc -l`) applied to it. Only the final answer Yuri types is graded.
 */
import { z } from "zod";
import { line, type PageProblem, problem } from "./primitives.ts";

export const SHELL_COMMANDS_MAX = 60;
export const SHELL_OUTPUT_MAX = 4_000;
const PIPES_MAX = 3;
const CONTEXT_MAX = 20;

export const shellDataset = z.strictObject({
	/** The prompt reads "user@host:cwd$". */
	host: line(40),
	user: line(32),
	cwd: line(120),
	commands: z
		.array(
			z.strictObject({
				/** Tokens; `*` is any one, `**` (last) the rest, `{a,b}` either. */
				match: line(300),
				output: z.string().max(SHELL_OUTPUT_MAX),
				exit: z.number().int().min(0).max(255).optional(),
			}),
		)
		.min(1)
		.max(SHELL_COMMANDS_MAX),
	/** What a known program answers to arguments the table lacks. */
	fallbacks: z
		.array(z.strictObject({ program: line(40), output: z.string().max(500) }))
		.max(10)
		.optional(),
});
export type ShellDataset = z.infer<typeof shellDataset>;

/** The fields a `shell` Check adds to the shared ones. */
export const shellCheckFields = {
	kind: z.literal("shell"),
	/** A study_datasets row of kind "shell". */
	dataset: z.number().int().positive(),
	/** Commands already run, shown in the scrollback. */
	start: z.array(line(300)).max(4).optional(),
	answer: z.strictObject({
		accept: z.array(line(200)).min(1).max(5),
		caseSensitive: z.boolean().optional(),
	}),
	/** One way to find it. */
	solution: z.array(line(300)).min(1).max(8),
};

// ---- tokens ----------------------------------------------------------------

/** Splits a line into words ('...' and "..." quote), and into segments at unquoted `|`. */
function tokenise(text: string, pipes: boolean): string[][] | null {
	const segments: string[][] = [[]];
	let word = "";
	let started = false;
	let quote: string | null = null;
	const end = () => {
		if (started && word !== "2>&1") (segments.at(-1) as string[]).push(word);
		word = "";
		started = false;
	};
	for (const ch of text) {
		if (quote) {
			if (ch === quote) quote = null;
			else word += ch;
		} else if (ch === '"' || ch === "'") {
			quote = ch;
			started = true;
		} else if (/\s/.test(ch)) end();
		else if (ch === "|" && pipes) {
			end();
			segments.push([]);
		} else {
			word += ch;
			started = true;
		}
	}
	if (quote) return null;
	end();
	return segments;
}

const braces = (token: string): string[] | null =>
	token.startsWith("{") && token.endsWith("}") && token.length > 1
		? token.slice(1, -1).split(",")
		: null;

/** Why a `match` line is not a pattern, or null. */
function patternProblem(match: string): string | null {
	const segments = tokenise(match, false);
	const tokens = segments?.[0];
	if (!tokens || tokens.length === 0) return "it has no tokens";
	for (const [i, token] of tokens.entries()) {
		if (token === "") return "it has an empty token";
		if (token === "**" && i !== tokens.length - 1)
			return "** must be the last token";
		if (token.startsWith("{")) {
			const options = braces(token);
			if (!options || options.length < 2 || options.some((o) => o === ""))
				return `${token} needs at least 2 options such as {a,b}`;
		}
	}
	return null;
}

function matches(pattern: string[], tokens: string[]): boolean {
	for (const [i, p] of pattern.entries()) {
		if (p === "**") return true;
		const token = tokens[i];
		if (token === undefined) return false;
		if (p === "*") continue;
		const options = braces(p);
		if (options ? !options.includes(token) : p !== token) return false;
	}
	return pattern.length === tokens.length;
}

/** The programs a dataset knows: the first literal token of each match, and each fallback. */
function programsOf(dataset: ShellDataset): string[] {
	const found = new Set<string>();
	for (const command of dataset.commands) {
		const first = tokenise(command.match, false)?.[0]?.[0];
		if (first === undefined) continue;
		for (const name of braces(first) ?? [first])
			if (name !== "*" && name !== "**") found.add(name);
	}
	for (const f of dataset.fallbacks ?? []) found.add(f.program);
	return [...found].sort();
}

// ---- filters ---------------------------------------------------------------

type Filtered = { lines: string[]; exit: number; error?: string };
const refuse = (message: string, exit = 2): Filtered => ({
	lines: [message],
	exit,
	error: message,
});

function grep(args: string[], input: string[]): Filtered {
	const usage = "usage: grep [-i] [-v] [-A N] [-B N] [-C N] STRING";
	let ignoreCase = false;
	let invert = false;
	let before = 0;
	let after = 0;
	let pattern: string | undefined;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		const context = /^-([ABC])(\d*)$/.exec(arg);
		if (context) {
			const text = context[2] || args[++i] || "";
			const n = Number(text);
			if (!/^\d+$/.test(text)) return refuse(usage);
			if (n > CONTEXT_MAX)
				return refuse(`grep: context is at most ${CONTEXT_MAX} lines`);
			if (context[1] !== "A") before = n;
			if (context[1] !== "B") after = n;
		} else if (/^-[iv]+$/.test(arg)) {
			if (arg.includes("i")) ignoreCase = true;
			if (arg.includes("v")) invert = true;
		} else if (arg === "-F") {
			// fixed strings are all there is
		} else if (/^-[EPGe]$/.test(arg))
			return refuse("grep: only fixed strings in this simulator");
		else if (arg.startsWith("-") && arg.length > 1)
			return refuse(`grep: ${arg} is not available in this simulator`);
		else if (pattern === undefined) pattern = arg;
		else return refuse("grep: files are not available here");
	}
	if (pattern === undefined) return refuse(usage);
	const needle = ignoreCase ? pattern.toLowerCase() : pattern;
	const picked = input.flatMap((text, i) =>
		(ignoreCase ? text.toLowerCase() : text).includes(needle) !== invert
			? [i]
			: [],
	);
	if (picked.length === 0) return { lines: [], exit: 1 };
	const shown = new Set<number>();
	for (const i of picked)
		for (
			let j = Math.max(0, i - before);
			j <= Math.min(input.length - 1, i + after);
			j++
		)
			shown.add(j);
	const out: string[] = [];
	let last = -2;
	for (const j of [...shown].sort((a, b) => a - b)) {
		if ((before > 0 || after > 0) && last >= 0 && j > last + 1) out.push("--");
		out.push(input[j] as string);
		last = j;
	}
	return { lines: out, exit: 0 };
}

/** `head`/`tail`: -n N, -nN, -N or N; 10 by default. */
function countOf(args: string[]): number | null {
	if (args.length === 0) return 10;
	const text =
		args[0] === "-n" && args.length === 2
			? args[1]
			: args.length === 1
				? args[0]?.replace(/^-n?/, "")
				: undefined;
	return text !== undefined && /^\d+$/.test(text) ? Number(text) : null;
}

function filter(name: string, args: string[], input: string[]): Filtered {
	switch (name) {
		case "grep":
			return grep(args, input);
		case "head":
		case "tail": {
			const n = countOf(args);
			if (n === null) return refuse(`${name}: usage: ${name} [-n] N`, 1);
			return {
				lines:
					name === "head" ? input.slice(0, n) : n === 0 ? [] : input.slice(-n),
				exit: 0,
			};
		}
		case "wc":
			return args.length === 1 && args[0] === "-l"
				? { lines: [String(input.length)], exit: 0 }
				: refuse("wc: only wc -l is available here", 1);
		default:
			return refuse(`${name}: not available here`, 127);
	}
}

// ---- running a line --------------------------------------------------------

export type ShellRun = { output: string; exit: number };
/** `matched` is false when the table had no entry or a filter was refused. */
type Execution = ShellRun & { matched: boolean };

const linesOf = (text: string): string[] =>
	text === "" ? [] : text.replace(/\n$/, "").split("\n");

function execute(
	dataset: ShellDataset,
	text: string,
	history: readonly string[],
): Execution {
	const segments = tokenise(text, true);
	if (!segments)
		return {
			output: "bash: unexpected EOF while looking for matching quote",
			exit: 2,
			matched: false,
		};
	if (segments.length - 1 > PIPES_MAX)
		return {
			output: `bash: at most ${PIPES_MAX} pipes in this simulator`,
			exit: 2,
			matched: false,
		};
	const head = segments[0] as string[];
	if (segments.length === 1 && head.length === 0)
		return { output: "", exit: 0, matched: true };
	if (segments.some((s) => s.length === 0))
		return {
			output: "bash: syntax error near unexpected token `|'",
			exit: 2,
			matched: false,
		};
	let output: string;
	let exit = 0;
	let matched = true;
	const word = head[0] as string;
	const entry = dataset.commands.find((c) => {
		const pattern = tokenise(c.match, false)?.[0];
		return pattern !== undefined && matches(pattern, head);
	});
	if (word === "clear" && head.length === 1) output = "";
	else if (word === "history" && head.length === 1)
		output = history
			.map((h, i) => `${String(i + 1).padStart(4)}  ${h}`)
			.join("\n");
	else if (word === "help" && head.length === 1)
		output = `Programs available here:\n${programsOf(dataset)
			.map((p) => `  ${p}`)
			.join("\n")}`;
	else if (entry) {
		output = entry.output;
		exit = entry.exit ?? 0;
	} else {
		matched = false;
		const programs = programsOf(dataset);
		if (programs.includes(word)) {
			output =
				dataset.fallbacks?.find((f) => f.program === word)?.output ??
				"error: unknown command or arguments";
			exit = 1;
		} else {
			output = `bash: ${word}: command not found`;
			exit = 127;
		}
	}
	let current = linesOf(output);
	for (const segment of segments.slice(1)) {
		const result = filter(segment[0] as string, segment.slice(1), current);
		if (result.error) matched = false;
		current = result.lines;
		exit = result.exit;
	}
	return { output: current.join("\n"), exit, matched };
}

/**
 * What the simulated terminal prints for `line`. `history` is the lines typed
 * before it, for the `history` built-in; `clear` prints nothing and the page
 * clears its scrollback.
 */
export function runShell(
	dataset: ShellDataset,
	text: string,
	history: readonly string[] = [],
): ShellRun {
	const { output, exit } = execute(dataset, text, history);
	return { output, exit };
}

// ---- grading ---------------------------------------------------------------

export type ShellVerdict = { kind: "shell"; correct: boolean; given: string };

const collapse = (text: string) => text.trim().replace(/\s+/g, " ");
const fold = (text: string, caseSensitive: boolean | undefined) =>
	caseSensitive ? collapse(text) : collapse(text).toLowerCase();

/** The typed answer against `accept`, trimmed, whitespace collapsed, case folded unless `caseSensitive`. */
export function gradeShell(
	props: {
		answer: { accept: readonly string[]; caseSensitive?: boolean | undefined };
	},
	answer: { text: string },
): ShellVerdict {
	const given = fold(answer.text, props.answer.caseSensitive);
	return {
		kind: "shell",
		correct: props.answer.accept.some(
			(a) => fold(a, props.answer.caseSensitive) === given,
		),
		given: collapse(answer.text),
	};
}

// ---- rules -----------------------------------------------------------------

const escapeRegExp = (text: string) =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether `answer` appears in `text` as a whole word or phrase. */
function appearsIn(
	answer: string,
	text: string,
	caseSensitive: boolean | undefined,
): boolean {
	const a = fold(answer, caseSensitive);
	return new RegExp(
		`(^|[^A-Za-z0-9_-])${escapeRegExp(a)}($|[^A-Za-z0-9_-])`,
	).test(fold(text, caseSensitive));
}

/** The dataset's own rules: every `match` is a pattern, and none repeats. */
export function shellPatternRules(
	data: ShellDataset,
	base = "/data",
): PageProblem[] {
	const problems: PageProblem[] = [];
	const seen = new Set<string>();
	data.commands.forEach((command, i) => {
		const why = patternProblem(command.match);
		if (why)
			problems.push(
				problem(
					"shell_pattern_invalid",
					`${base}/commands/${i}/match`,
					`"${command.match}": ${why}`,
				),
			);
		const same = collapse(command.match);
		if (seen.has(same))
			problems.push(
				problem(
					"duplicate_item",
					`${base}/commands/${i}/match`,
					`two commands match "${same}"`,
				),
			);
		seen.add(same);
	});
	return problems;
}

/** The check-only rules of a `shell` check: no repeated answer, none in the prompt. */
export function shellCheckRules(
	at: string,
	props: {
		prompt: string;
		answer: { accept: readonly string[]; caseSensitive?: boolean | undefined };
	},
): PageProblem[] {
	const problems: PageProblem[] = [];
	const { accept, caseSensitive } = props.answer;
	const seen = new Set<string>();
	accept.forEach((a, i) => {
		const same = fold(a, caseSensitive);
		if (seen.has(same))
			problems.push(
				problem(
					"duplicate_items",
					`${at}/answer/accept/${i}`,
					`accepted answer ${i} repeats another`,
				),
			);
		seen.add(same);
		if (appearsIn(a, props.prompt, caseSensitive))
			problems.push(
				problem(
					"shell_answer_given",
					`${at}/prompt`,
					`the prompt contains the accepted answer ${i}`,
				),
			);
	});
	return problems;
}

/**
 * The rules of a `shell` check against its stored dataset (L10), for the gate
 * in `packages/study`: every solution command runs against the table, the last
 * one's output shows `accept[0]`, and no `start` command gives an answer away.
 */
export function shellDatasetRules(
	props: {
		start?: readonly string[] | undefined;
		solution: readonly string[];
		answer: { accept: readonly string[]; caseSensitive?: boolean | undefined };
	},
	dataset: ShellDataset,
	at = "",
): PageProblem[] {
	const problems: PageProblem[] = [];
	const { accept, caseSensitive } = props.answer;
	let last = "";
	props.solution.forEach((command, i) => {
		const run = execute(dataset, command, []);
		if (!run.matched)
			problems.push(
				problem(
					"reference_fails",
					`${at}/solution/${i}`,
					`the solution command "${command}" matches nothing in the dataset`,
				),
			);
		last = run.output;
	});
	const first = accept[0] as string;
	if (
		!problems.length &&
		!fold(last, caseSensitive).includes(fold(first, caseSensitive))
	)
		problems.push(
			problem(
				"reference_fails",
				`${at}/solution`,
				"the output of the last solution command does not contain the first accepted answer",
			),
		);
	props.start?.forEach((command, i) => {
		const shown = `${command}\n${execute(dataset, command, []).output}`;
		for (const a of accept)
			if (appearsIn(a, shown, caseSensitive)) {
				problems.push(
					problem(
						"shell_answer_given",
						`${at}/start/${i}`,
						`the start command "${command}" shows an accepted answer`,
					),
				);
				break;
			}
	});
	return problems;
}
