/**
 * The checkers of a `Check` block (L11): pure functions the page uses for
 * instant feedback and the API uses to record the verdict, so both always
 * agree. `referenceAnswer` is the answer a check's own data says is right;
 * the page check refuses a check whose reference answer fails (L10).
 */
import { gradeManifest, type ManifestVerdict } from "./manifest.ts";
import type { CheckBlockContent, CheckContent } from "./page.ts";
import { gradeShell, type ShellVerdict } from "./shell.ts";
import type { SqlVerdict } from "./sql.ts";

export type Answer =
	| { kind: "choice"; choice: number }
	| { kind: "numeric"; text: string }
	/** Indices into `props.items`, in the order the user left them. */
	| { kind: "order"; order: number[] }
	/** One statement, run by the engine on the server. */
	| { kind: "sql"; query: string }
	| { kind: "manifest"; yaml: string }
	/** `text` is the answer; `commands` the lines typed, recorded and not graded. */
	| { kind: "shell"; text: string; commands?: string[] };

export type Verdict =
	| { kind: "choice"; correct: boolean; chosen: number; right: number }
	| {
			kind: "numeric";
			correct: boolean;
			value: number;
			expected: number;
			tolerance: number;
	  }
	| {
			kind: "order";
			correct: boolean;
			inPlace: number;
			misplaced: { position: number; belongsAt: number }[];
	  }
	| ManifestVerdict
	| ShellVerdict
	/** Graded on the server only (`gradeSql` over the engine's rows). */
	| SqlVerdict;

export type Invalid = {
	invalid:
		| "not_a_number"
		| "bad_choice"
		| "not_a_permutation"
		| "wrong_kind"
		| "yaml_invalid"
		| "needs_server";
	/** A `yaml_invalid` answer's parser message and line. */
	message?: string;
	line?: number;
};

const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/**
 * A typed number, or null. Spaces and `_` are dropped, a trailing `unit` is
 * allowed, a single `,` is the decimal point, and a string with both `,` and
 * `.` (a thousands separator) is refused.
 */
export function parseNumber(text: string, unit?: string): number | null {
	let s = text.trim().replace(/[\s_]/g, "");
	if (unit) {
		const bare = unit.replace(/[\s_]/g, "");
		if (bare && s.toLowerCase().endsWith(bare.toLowerCase())) {
			s = s.slice(0, s.length - bare.length);
		}
	}
	if (unit === "%" && s.endsWith("%")) s = s.slice(0, -1);
	if (s.includes(",") && s.includes(".")) return null;
	if (s.split(",").length === 2) s = s.replace(",", ".");
	if (!NUMBER.test(s)) return null;
	const value = Number(s);
	return Number.isFinite(value) ? value : null;
}

export function gradeCheck(
	props: CheckBlockContent,
	answer: Answer,
): Verdict | Invalid {
	if (props.kind !== answer.kind) return { invalid: "wrong_kind" };
	switch (props.kind) {
		case "choice":
		case "numeric":
		case "order":
			return gradeLightCheck(props, answer);
		case "manifest": {
			const { yaml } = answer as Extract<Answer, { kind: "manifest" }>;
			return gradeManifest(props, yaml);
		}
		case "shell":
			return gradeShell(props, answer as Extract<Answer, { kind: "shell" }>);
		case "sql":
			return { invalid: "needs_server" };
	}
}

/**
 * The three light kinds (choice, numeric, order): a light `Check`, a
 * playlist's or a reading's check. It reads no YAML, so the web page grades
 * with it alone and keeps the `yaml` package out of its main bundle (a
 * manifest check loads `@exporter/blocks/manifest` when it is shown).
 */
export function gradeLightCheck(
	props: CheckContent,
	answer: Answer,
): Verdict | Invalid {
	if (props.kind !== answer.kind) return { invalid: "wrong_kind" };
	switch (props.kind) {
		case "choice": {
			const { choice } = answer as Extract<Answer, { kind: "choice" }>;
			if (
				!Number.isInteger(choice) ||
				choice < 0 ||
				choice >= props.options.length
			) {
				return { invalid: "bad_choice" };
			}
			return {
				kind: "choice",
				correct: choice === props.correct,
				chosen: choice,
				right: props.correct,
			};
		}
		case "numeric": {
			const { text } = answer as Extract<Answer, { kind: "numeric" }>;
			const value = parseNumber(text, props.answer.unit);
			if (value === null) return { invalid: "not_a_number" };
			const { value: expected, tolerance } = props.answer;
			const slack = tolerance + 1e-9 * Math.max(1, Math.abs(expected));
			return {
				kind: "numeric",
				correct: Math.abs(value - expected) <= slack,
				value,
				expected,
				tolerance,
			};
		}
		case "order": {
			const { order } = answer as Extract<Answer, { kind: "order" }>;
			const n = props.items.length;
			const seen = new Set(order);
			const permutation =
				order.length === n &&
				seen.size === n &&
				order.every((i) => Number.isInteger(i) && i >= 0 && i < n);
			if (!permutation) return { invalid: "not_a_permutation" };
			const misplaced: { position: number; belongsAt: number }[] = [];
			order.forEach((item, position) => {
				if (item !== position) misplaced.push({ position, belongsAt: item });
			});
			return {
				kind: "order",
				correct: misplaced.length === 0,
				inPlace: n - misplaced.length,
				misplaced,
			};
		}
	}
}

/** The answer the check's own data says is right. */
export function referenceAnswer(props: CheckBlockContent): Answer {
	switch (props.kind) {
		case "choice":
			return { kind: "choice", choice: props.correct };
		case "numeric":
			return { kind: "numeric", text: String(props.answer.value) };
		case "order":
			return { kind: "order", order: props.items.map((_, i) => i) };
		case "sql":
			return { kind: "sql", query: props.solution };
		case "manifest":
			return { kind: "manifest", yaml: props.solution };
		case "shell":
			return { kind: "shell", text: props.answer.accept[0] as string };
	}
}

/** 32-bit FNV-1a of a string. */
function fnv1a(text: string): number {
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash;
}

/** mulberry32: a small seeded generator of numbers in [0, 1). */
function random(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/**
 * The order an order check is shown in: indices into its items, the same for
 * the same block key on the page and in the API, and never the right order
 * when there are two items or more.
 */
export function shuffledOrder(key: string, n: number): number[] {
	const order = Array.from({ length: n }, (_, i) => i);
	const next = random(fnv1a(key));
	for (let i = n - 1; i > 0; i--) {
		const j = Math.floor(next() * (i + 1));
		[order[i], order[j]] = [order[j] as number, order[i] as number];
	}
	if (n >= 2 && order.every((item, i) => item === i)) {
		order.push(order.shift() as number);
	}
	return order;
}
