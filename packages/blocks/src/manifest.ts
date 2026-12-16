/**
 * The `manifest` check (ST5): the user edits a Kubernetes manifest and the app
 * runs declarative assertions over it. Pure: parsing with caps, the path
 * grammar, the ten assertion ops, `gradeManifest`, and the save-time rules.
 * Nothing is executed and no schema server is involved.
 *
 * The parser reads YAML 1.1, as kubectl does (`sigs.k8s.io/yaml`), so `on`,
 * `no`, `yes`, `off`, `y` and `n` are booleans here too. Aliases (the
 * library's `maxAliasCount` is a `toJS` option, so the walk refuses them
 * itself), non-core tags and documents past the caps are refused.
 */
import type { Node, Document as YamlDocument } from "yaml";
import { z } from "zod";
// The `yaml` package, or in the browser its lazily loaded stand-in (yaml-lib.ts).
import {
	isAlias,
	isMap,
	isScalar,
	isSeq,
	LineCounter,
	parseAllDocuments,
} from "#yaml";
import {
	code,
	itemKey,
	line,
	type PageProblem,
	problem,
} from "./primitives.ts";

export const MANIFEST_CHARS_MAX = 8_000;
export const MANIFEST_LINES_MAX = 300;
export const MANIFEST_DOCS_MAX = 4;
export const MANIFEST_DEPTH_MAX = 20;
export const MANIFEST_PATH_MAX = 200;

const path = z.string().min(1).max(MANIFEST_PATH_MAX);
const target = z.strictObject({ kind: line(40), name: line(63).optional() });
const scalar = z.union([z.string().max(200), z.number(), z.boolean()]);
/** A path in another document (or the same one, when `target` is left out). */
const elsewhere = z.strictObject({ target: target.optional(), path });

const test = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("shape") }),
	z.strictObject({ op: z.literal("exists"), path }),
	z.strictObject({ op: z.literal("absent"), path }),
	z.strictObject({ op: z.literal("equals"), path, value: scalar }),
	z.strictObject({
		op: z.literal("oneOf"),
		path,
		values: z.array(scalar).min(1).max(8),
	}),
	z.strictObject({
		op: z.literal("quantity"),
		path,
		min: line(24).optional(),
		max: line(24).optional(),
	}),
	z.strictObject({
		op: z.literal("count"),
		path,
		min: z.number().int().min(0).max(1000).optional(),
		max: z.number().int().min(0).max(1000).optional(),
	}),
	z.strictObject({
		op: z.literal("labelsMatch"),
		selector: path,
		labels: elsewhere,
	}),
	z.strictObject({
		op: z.literal("portResolves"),
		port: path,
		ports: elsewhere,
	}),
	z.strictObject({
		op: z.literal("refResolves"),
		from: path,
		to: elsewhere,
	}),
]);

export const manifestAssertion = z.strictObject({
	key: itemKey,
	/** "readinessProbe targets a declared containerPort". */
	label: line(120),
	target,
	test,
});
export type ManifestAssertion = z.infer<typeof manifestAssertion>;

/** The fields a `manifest` Check adds to the shared ones. */
export const manifestCheckFields = {
	kind: z.literal("manifest"),
	/** The broken YAML the user edits. */
	starter: code(MANIFEST_CHARS_MAX),
	/** The fixed YAML. */
	solution: code(MANIFEST_CHARS_MAX),
	assertions: z.array(manifestAssertion).min(2).max(8),
};

// ---- parsing ---------------------------------------------------------------

export type ManifestDoc = {
	doc: YamlDocument.Parsed;
	root: Node;
	/** The document's `kind`, when a string. */
	kind: string | undefined;
	/** The document's `metadata.name`, when a string. */
	name: string | undefined;
};

export type ManifestParse =
	| { ok: true; docs: ManifestDoc[]; lineOf: (node: Node | null) => number }
	| {
			ok: false;
			/** "too_large": a cap; "invalid": YAML or a refused feature. */
			reason: "invalid" | "too_large";
			message: string;
			line: number;
	  };

const CORE_TAGS = new Set(
	["str", "int", "float", "bool", "null", "map", "seq"].map(
		(t) => `tag:yaml.org,2002:${t}`,
	),
);

/** Reads `text` as YAML 1.1 within the caps; never throws. */
export function parseManifest(text: string): ManifestParse {
	const fail = (
		reason: "invalid" | "too_large",
		message: string,
		at = 1,
	): ManifestParse => ({ ok: false, reason, message, line: at });
	if (text.length > MANIFEST_CHARS_MAX)
		return fail(
			"too_large",
			`${text.length} characters; at most ${MANIFEST_CHARS_MAX}`,
		);
	const lines = text.split("\n").length;
	if (lines > MANIFEST_LINES_MAX)
		return fail("too_large", `${lines} lines; at most ${MANIFEST_LINES_MAX}`);
	const counter = new LineCounter();
	const lineOf = (node: Node | null): number => {
		const start = node?.range?.[0];
		return start === undefined ? 1 : counter.linePos(start).line;
	};
	let parsed: YamlDocument.Parsed[];
	try {
		parsed = parseAllDocuments(text, {
			version: "1.1",
			uniqueKeys: true,
			prettyErrors: true,
			lineCounter: counter,
		}) as YamlDocument.Parsed[];
	} catch (error) {
		return fail(
			"invalid",
			(error as Error).message.split("\n")[0] ?? "invalid",
		);
	}
	const docs: ManifestDoc[] = [];
	for (const doc of parsed) {
		const error = doc.errors[0];
		if (error) {
			return fail(
				"invalid",
				(error.message.split("\n")[0] ?? error.message).replace(
					/ at line \d+, column \d+:?$/,
					"",
				),
				error.linePos?.[0].line ?? 1,
			);
		}
		const root = doc.contents as Node | null;
		// An empty document (or only comments) reads as a null scalar.
		if (root === null || (isScalar(root) && root.value === null)) continue;
		const refused = inspect(root, 1, lineOf);
		if (refused) return fail(refused.reason, refused.message, refused.line);
		docs.push({
			doc,
			root,
			kind: stringAt(doc, ["kind"]),
			name: stringAt(doc, ["metadata", "name"]),
		});
		if (docs.length > MANIFEST_DOCS_MAX)
			return fail(
				"too_large",
				`more than ${MANIFEST_DOCS_MAX} documents`,
				lineOf(root),
			);
	}
	return { ok: true, docs, lineOf };
}

function stringAt(doc: YamlDocument, keys: string[]): string | undefined {
	const value = doc.getIn(keys);
	return typeof value === "string" ? value : undefined;
}

/** Refuses aliases, non-core tags and depth past the cap, walking the nodes. */
function inspect(
	node: Node | null,
	depth: number,
	lineOf: (node: Node | null) => number,
): { reason: "invalid" | "too_large"; message: string; line: number } | null {
	if (node === null) return null;
	if (isAlias(node))
		return {
			reason: "invalid",
			message: "aliases (*name) are not allowed",
			line: lineOf(node),
		};
	if (node.tag !== undefined && !CORE_TAGS.has(node.tag))
		return {
			reason: "invalid",
			message: `the tag ${node.tag} is not allowed`,
			line: lineOf(node),
		};
	if (isScalar(node)) return null;
	if (depth > MANIFEST_DEPTH_MAX)
		return {
			reason: "too_large",
			message: `nested deeper than ${MANIFEST_DEPTH_MAX} levels`,
			line: lineOf(node),
		};
	if (isMap(node)) {
		for (const pair of node.items) {
			const found =
				inspect(pair.key as Node | null, depth + 1, lineOf) ??
				inspect(pair.value as Node | null, depth + 1, lineOf);
			if (found) return found;
		}
	} else if (isSeq(node)) {
		for (const item of node.items) {
			const found = inspect(item as Node | null, depth + 1, lineOf);
			if (found) return found;
		}
	}
	return null;
}

// ---- paths -----------------------------------------------------------------

export type Segment =
	| { k: "key"; name: string }
	| { k: "index"; i: number }
	| { k: "all" }
	| { k: "select"; field: string; value: string };

const WORD = /^[A-Za-z0-9_-]+/;

/**
 * Reads a path: `seg ( "." seg | "[" int "]" | "[*]" | "[" field "=" value "]"
 * | "[\"" quoted "\"]" )*`. Returns null when it does not parse.
 */
export function parsePath(text: string): Segment[] | null {
	if (text.length === 0 || text.length > MANIFEST_PATH_MAX) return null;
	const segments: Segment[] = [];
	const first = WORD.exec(text);
	if (!first) return null;
	segments.push({ k: "key", name: first[0] });
	let pos = first[0].length;
	while (pos < text.length) {
		const ch = text[pos];
		if (ch === ".") {
			const word = WORD.exec(text.slice(pos + 1));
			if (!word) return null;
			segments.push({ k: "key", name: word[0] });
			pos += 1 + word[0].length;
		} else if (ch === "[") {
			const rest = text.slice(pos + 1);
			if (rest.startsWith("*]")) {
				segments.push({ k: "all" });
				pos += 3;
			} else if (rest.startsWith('"')) {
				const end = rest.indexOf('"', 1);
				if (end < 2 || rest[end + 1] !== "]") return null;
				segments.push({ k: "key", name: rest.slice(1, end) });
				pos += 1 + end + 2;
			} else {
				const word = WORD.exec(rest);
				if (!word) return null;
				const after = rest[word[0].length];
				if (after === "]" && /^\d+$/.test(word[0])) {
					segments.push({ k: "index", i: Number(word[0]) });
					pos += 1 + word[0].length + 1;
				} else if (after === "=") {
					const value = /^[^\]"]+/.exec(rest.slice(word[0].length + 1));
					if (!value || rest[word[0].length + 1 + value[0].length] !== "]")
						return null;
					segments.push({ k: "select", field: word[0], value: value[0] });
					pos += 1 + word[0].length + 1 + value[0].length + 1;
				} else return null;
			}
		} else return null;
	}
	return segments;
}

/** A matched node (null: the key is there with no value) and its line. */
type Match = { node: Node | null; line: number };

function child(
	node: Node,
	segment: Segment,
	lineOf: (n: Node | null) => number,
): Match[] {
	switch (segment.k) {
		case "key": {
			if (!isMap(node)) return [];
			const pair = node.items.find(
				(p) => isScalar(p.key) && String(p.key.value) === segment.name,
			);
			if (!pair) return [];
			const value = pair.value as Node | null;
			return [{ node: value, line: lineOf(value ?? (pair.key as Node)) }];
		}
		case "index": {
			if (!isSeq(node)) return [];
			const item = node.items[segment.i] as Node | undefined;
			return item === undefined ? [] : [{ node: item, line: lineOf(item) }];
		}
		case "all":
			return isSeq(node)
				? (node.items as (Node | null)[]).map((item) => ({
						node: item,
						line: lineOf(item),
					}))
				: [];
		case "select":
			return isSeq(node)
				? (node.items as Node[])
						.filter((item) => {
							if (!isMap(item)) return false;
							const pair = item.items.find(
								(p) => isScalar(p.key) && String(p.key.value) === segment.field,
							);
							return (
								pair !== undefined &&
								isScalar(pair.value) &&
								String(pair.value.value) === segment.value
							);
						})
						.map((item) => ({ node: item, line: lineOf(item) }))
				: [];
	}
}

function resolve(
	root: Node,
	segments: Segment[],
	lineOf: (n: Node | null) => number,
): Match[] {
	let level: Match[] = [{ node: root, line: lineOf(root) }];
	for (const segment of segments) {
		const next: Match[] = [];
		for (const m of level) {
			if (m.node !== null) next.push(...child(m.node, segment, lineOf));
		}
		level = next;
	}
	return level;
}

/** The plain value of a matched node. */
function valueAt(match: Match, doc: YamlDocument.Parsed): unknown {
	const { node } = match;
	if (node === null) return null;
	if (isScalar(node)) return node.value;
	return node.toJS(doc);
}

function show(value: unknown): string {
	if (typeof value === "string") return value;
	const text = JSON.stringify(value) ?? String(value);
	return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function leaf(segments: Segment[]): string {
	for (let i = segments.length - 1; i >= 0; i--) {
		const s = segments[i];
		if (s?.k === "key") return s.name;
	}
	return "value";
}

// ---- quantities ------------------------------------------------------------

const BINARY = { Ki: 1, Mi: 2, Gi: 3, Ti: 4, Pi: 5, Ei: 6 } as const;
const DECIMAL: Record<string, number> = {
	n: -9,
	u: -6,
	m: -3,
	k: 3,
	M: 6,
	G: 9,
	T: 12,
	P: 15,
	E: 18,
};
const QUANTITY =
	/^([+-]?(?:\d+\.?\d*|\.\d+))(?:([eE][+-]?\d+)|(Ki|Mi|Gi|Ti|Pi|Ei|[numkMGTPE]))?$/;

/** A Kubernetes quantity ("512Mi", "500m", "1.5", "1e3") as a number, or null. */
export function parseQuantity(text: string): number | null {
	const m = QUANTITY.exec(text);
	if (!m) return null;
	const base = Number(m[1]);
	if (m[2]) return base * 10 ** Number(m[2].slice(1));
	const suffix = m[3];
	if (!suffix) return base;
	if (suffix in BINARY)
		return base * 1024 ** BINARY[suffix as keyof typeof BINARY];
	return base * 10 ** (DECIMAL[suffix] as number);
}

// ---- shape -----------------------------------------------------------------

type Type = "map" | "list" | "string" | "int";
const SHAPES: Record<string, [string, Type][]> = {
	Deployment: [
		["spec.selector", "map"],
		["spec.template.spec.containers", "list"],
	],
	StatefulSet: [
		["spec.selector", "map"],
		["spec.serviceName", "string"],
		["spec.template.spec.containers", "list"],
	],
	DaemonSet: [
		["spec.selector", "map"],
		["spec.template.spec.containers", "list"],
	],
	Pod: [["spec.containers", "list"]],
	Service: [["spec.ports", "list"]],
	ConfigMap: [],
	Ingress: [["spec", "map"]],
	NetworkPolicy: [["spec.podSelector", "map"]],
	PodDisruptionBudget: [["spec.selector", "map"]],
	HorizontalPodAutoscaler: [
		["spec.scaleTargetRef", "map"],
		["spec.maxReplicas", "int"],
	],
	Job: [["spec.template.spec.containers", "list"]],
	CronJob: [
		["spec.schedule", "string"],
		["spec.jobTemplate", "map"],
	],
};
/** The kinds whose built-in required fields `shape` knows. */
export const MANIFEST_SHAPE_KINDS = Object.keys(SHAPES);

function typeOk(node: Node | null, type: Type): boolean {
	if (node === null) return false;
	switch (type) {
		case "map":
			return isMap(node);
		case "list":
			return isSeq(node);
		case "string":
			return isScalar(node) && typeof node.value === "string";
		case "int":
			return isScalar(node) && Number.isInteger(node.value);
	}
}

function shapeProblem(d: ManifestDoc, lineOf: LineOf): string | null {
	const required: [string, Type][] = [
		["apiVersion", "string"],
		["kind", "string"],
		["metadata.name", "string"],
		...(SHAPES[d.kind ?? ""] ?? []),
	];
	for (const [text, type] of required) {
		const matches = resolve(d.root, parsePath(text) ?? [], lineOf);
		const m = matches[0];
		if (!m || m.node === null) return `${text} is missing`;
		if (!typeOk(m.node, type))
			return `${text} must be ${type === "int" ? "an integer" : `a ${type}`}`;
	}
	return null;
}

// ---- grading ---------------------------------------------------------------

export type ManifestResult = {
	key: string;
	pass: boolean;
	detail: string;
	line?: number;
};
export type ManifestVerdict = {
	kind: "manifest";
	correct: boolean;
	results: ManifestResult[];
	passed: number;
	of: number;
};
export type ManifestInvalid = {
	invalid: "yaml_invalid";
	message: string;
	line: number;
};

type LineOf = (node: Node | null) => number;
type Outcome = { pass: boolean; detail: string; line?: number };
const ok: Outcome = { pass: true, detail: "" };
const no = (detail: string, at?: number): Outcome => ({
	pass: false,
	detail,
	...(at === undefined ? {} : { line: at }),
});

function describeTarget(t: {
	kind: string;
	name?: string | undefined;
}): string {
	return t.name ? `${t.kind} named ${t.name}` : t.kind;
}

/** The one document of `t`, or the reason there is not one. */
function pick(
	docs: ManifestDoc[],
	t: { kind: string; name?: string | undefined },
): ManifestDoc | string {
	const found = docs.filter(
		(d) => d.kind === t.kind && (t.name === undefined || d.name === t.name),
	);
	if (found.length === 1) return found[0] as ManifestDoc;
	return found.length === 0
		? `no ${describeTarget(t)}`
		: `${found.length} documents match ${describeTarget(t)}; expected one`;
}

function segmentsOf(text: string): Segment[] {
	return parsePath(text) ?? [];
}

function runOp(
	a: ManifestAssertion,
	d: ManifestDoc,
	docs: ManifestDoc[],
	lineOf: LineOf,
): Outcome {
	const t = a.test;
	const at = (p: string) => resolve(d.root, segmentsOf(p), lineOf);
	const values = (ms: Match[], doc: ManifestDoc) =>
		ms.map((m) => valueAt(m, doc.doc));
	switch (t.op) {
		case "shape": {
			const broken = shapeProblem(d, lineOf);
			return broken ? no(broken) : ok;
		}
		case "exists": {
			const ms = at(t.path);
			if (ms.length === 0) return no(`no value at ${t.path}`);
			const empty = ms.find((m) => valueAt(m, d.doc) === null);
			return empty ? no(`${t.path} is empty`, empty.line) : ok;
		}
		case "absent": {
			const ms = at(t.path);
			const first = ms[0];
			return first ? no(`found at line ${first.line}`, first.line) : ok;
		}
		case "equals": {
			const ms = at(t.path);
			if (ms.length === 0) return no(`no value at ${t.path}`);
			const wrong = ms.find((m) => valueAt(m, d.doc) !== t.value);
			return wrong
				? no(
						`is ${show(valueAt(wrong, d.doc))}, at line ${wrong.line}`,
						wrong.line,
					)
				: ok;
		}
		case "oneOf": {
			const ms = at(t.path);
			if (ms.length === 0) return no(`no value at ${t.path}`);
			const wrong = ms.find(
				(m) => !(t.values as unknown[]).includes(valueAt(m, d.doc)),
			);
			return wrong
				? no(
						`is \`${show(valueAt(wrong, d.doc))}\`, at line ${wrong.line}`,
						wrong.line,
					)
				: ok;
		}
		case "quantity": {
			const ms = at(t.path);
			if (ms.length === 0) return no(`no value at ${t.path}`);
			const min = t.min === undefined ? null : parseQuantity(t.min);
			const max = t.max === undefined ? null : parseQuantity(t.max);
			const name = leaf(segmentsOf(t.path));
			for (const m of ms) {
				const raw = valueAt(m, d.doc);
				const n =
					typeof raw === "string" || typeof raw === "number"
						? parseQuantity(String(raw))
						: null;
				if (n === null)
					return no(`${name} is ${show(raw)}, not a quantity`, m.line);
				if ((min !== null && n < min) || (max !== null && n > max))
					return no(`${name} ${show(raw)}`, m.line);
			}
			return ok;
		}
		case "count": {
			const ms = at(t.path);
			const only = ms[0]?.node;
			const n =
				ms.length === 1 && only && isSeq(only) ? only.items.length : ms.length;
			const low = t.min !== undefined && n < t.min;
			const high = t.max !== undefined && n > t.max;
			return low || high
				? no(`${n} ${leaf(segmentsOf(t.path))}`, ms[0]?.line)
				: ok;
		}
		case "labelsMatch": {
			const sel = at(t.selector)[0];
			if (!sel || sel.node === null) return no(`no value at ${t.selector}`);
			const wanted = valueAt(sel, d.doc);
			if (!isPlainMap(wanted) || Object.keys(wanted).length === 0)
				return no(`${t.selector} is empty`, sel.line);
			const other = sub(t.labels.target, d, docs);
			if (typeof other === "string") return no(other, sel.line);
			const lab = resolve(other.root, segmentsOf(t.labels.path), lineOf)[0];
			const have = lab ? valueAt(lab, other.doc) : undefined;
			if (!isPlainMap(have))
				return no(`no labels at ${t.labels.path}`, sel.line);
			const miss = Object.entries(wanted).some(
				([k, v]) => String(have[k]) !== String(v),
			);
			return miss
				? no(`selector ${pairs(wanted)}; labels ${pairs(have)}`, sel.line)
				: ok;
		}
		case "portResolves": {
			const ps = at(t.port);
			if (ps.length === 0) return no(`no value at ${t.port}`);
			const other = sub(t.ports.target, d, docs);
			if (typeof other === "string") return no(other, ps[0]?.line);
			const items = values(
				resolve(other.root, segmentsOf(t.ports.path), lineOf),
				other,
			).flatMap((v) => (Array.isArray(v) ? v : [v]));
			const numbers = new Set<unknown>();
			const names = new Set<unknown>();
			const declared: string[] = [];
			for (const item of items) {
				if (!isPlainMap(item)) continue;
				if (item.containerPort !== undefined) {
					numbers.add(item.containerPort);
					declared.push(String(item.containerPort));
				}
				if (item.name !== undefined) {
					names.add(item.name);
					declared.push(String(item.name));
				}
			}
			for (const m of ps) {
				const port = valueAt(m, d.doc);
				const found =
					typeof port === "number" ? numbers.has(port) : names.has(port);
				if (!found)
					return no(
						`port ${show(port)}, declared ports [${declared.join(", ")}]`,
						m.line,
					);
			}
			return ok;
		}
		case "refResolves": {
			const from = at(t.from);
			const other = sub(t.to.target, d, docs);
			if (typeof other === "string") return no(other, from[0]?.line);
			const known = new Set(
				values(resolve(other.root, segmentsOf(t.to.path), lineOf), other).map(
					nameOf,
				),
			);
			for (const m of from) {
				const name = nameOf(valueAt(m, d.doc));
				if (!known.has(name))
					return no(`\`${show(name)}\` is not declared`, m.line);
			}
			return ok;
		}
	}
}

function isPlainMap(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pairs(map: Record<string, unknown>): string {
	return Object.entries(map)
		.map(([k, v]) => `${k}=${String(v)}`)
		.join(", ");
}

/** A name at a path: the value itself, or the `name` of a map. */
function nameOf(value: unknown): unknown {
	return isPlainMap(value) && "name" in value ? value.name : value;
}

/** The document of an assertion's second target, or the same document. */
function sub(
	t: { kind: string; name?: string | undefined } | undefined,
	same: ManifestDoc,
	docs: ManifestDoc[],
): ManifestDoc | string {
	return t ? pick(docs, t) : same;
}

/** Reads `yaml` and runs every assertion; `yaml_invalid` when it does not parse. */
export function gradeManifest(
	props: { assertions: readonly ManifestAssertion[] },
	yaml: string,
): ManifestVerdict | ManifestInvalid {
	const parsed = parseManifest(yaml);
	if (!parsed.ok)
		return {
			invalid: "yaml_invalid",
			message: parsed.message,
			line: parsed.line,
		};
	const results = props.assertions.map((a): ManifestResult => {
		const d = pick(parsed.docs, a.target);
		const outcome =
			typeof d === "string" ? no(d) : runOp(a, d, parsed.docs, parsed.lineOf);
		return {
			key: a.key,
			pass: outcome.pass,
			detail: outcome.detail,
			...(outcome.line === undefined ? {} : { line: outcome.line }),
		};
	});
	const passed = results.filter((r) => r.pass).length;
	return {
		kind: "manifest",
		correct: passed === results.length,
		results,
		passed,
		of: results.length,
	};
}

// ---- save-time rules -------------------------------------------------------

/** Every path an assertion holds, with where it sits. */
function pathsOf(a: ManifestAssertion, at: string): [string, string][] {
	const t = a.test;
	const base = `${at}/test`;
	switch (t.op) {
		case "shape":
			return [];
		case "labelsMatch":
			return [
				[`${base}/selector`, t.selector],
				[`${base}/labels/path`, t.labels.path],
			];
		case "portResolves":
			return [
				[`${base}/port`, t.port],
				[`${base}/ports/path`, t.ports.path],
			];
		case "refResolves":
			return [
				[`${base}/from`, t.from],
				[`${base}/to/path`, t.to.path],
			];
		default:
			return [[`${base}/path`, t.path]];
	}
}

/**
 * The structure gate of a `manifest` check: both YAMLs parse, every path
 * parses, the solution passes every assertion (L10) and the starter does not
 * pass them all (there must be something to fix).
 */
export function manifestRules(
	at: string,
	props: {
		starter: string;
		solution: string;
		assertions: readonly ManifestAssertion[];
	},
): PageProblem[] {
	const problems: PageProblem[] = [];
	const seen = new Set<string>();
	props.assertions.forEach((a, i) => {
		const base = `${at}/assertions/${i}`;
		if (seen.has(a.key))
			problems.push(
				problem(
					"duplicate_key",
					`${base}/key`,
					`two assertions have the key "${a.key}"`,
				),
			);
		seen.add(a.key);
		for (const [where, text] of pathsOf(a, base)) {
			if (parsePath(text) === null)
				problems.push(
					problem(
						"manifest_path_invalid",
						where,
						`"${text}" is not a path (see the grammar: key.key[0][*][name=api]["a.b/c"])`,
					),
				);
		}
		const t = a.test;
		if (t.op === "quantity") {
			const min = t.min === undefined ? null : parseQuantity(t.min);
			const max = t.max === undefined ? null : parseQuantity(t.max);
			if (t.min === undefined && t.max === undefined)
				problems.push(
					problem(
						"invalid_block",
						`${base}/test`,
						"a quantity test needs min or max",
					),
				);
			if (
				(t.min !== undefined && min === null) ||
				(t.max !== undefined && max === null)
			)
				problems.push(
					problem(
						"invalid_block",
						`${base}/test`,
						"min and max are Kubernetes quantities such as 512Mi or 500m",
					),
				);
			if (min !== null && max !== null && min > max)
				problems.push(
					problem("invalid_block", `${base}/test`, "min is above max"),
				);
		}
		if (t.op === "count" && t.min === undefined && t.max === undefined)
			problems.push(
				problem(
					"invalid_block",
					`${base}/test`,
					"a count test needs min or max",
				),
			);
	});
	let readable = true;
	for (const field of ["starter", "solution"] as const) {
		const parsed = parseManifest(props[field]);
		if (!parsed.ok) {
			readable = false;
			problems.push(
				problem(
					parsed.reason === "too_large"
						? "manifest_too_large"
						: "manifest_unparsable",
					`${at}/${field}`,
					`the ${field} is not usable YAML: ${parsed.message} (line ${parsed.line})`,
				),
			);
		}
	}
	if (!readable || problems.some((p) => p.code === "manifest_path_invalid"))
		return problems;
	const solution = gradeManifest(props, props.solution);
	if ("correct" in solution && !solution.correct) {
		const failing = solution.results.filter((r) => !r.pass).map((r) => r.key);
		problems.push(
			problem(
				"reference_fails",
				`${at}/solution`,
				`the solution fails the assertion${failing.length === 1 ? "" : "s"} ${failing.join(", ")}`,
			),
		);
	}
	const starter = gradeManifest(props, props.starter);
	if ("correct" in starter && starter.correct)
		problems.push(
			problem(
				"manifest_starter_passes",
				`${at}/starter`,
				"the starter passes every assertion, so there is nothing to fix",
			),
		);
	return problems;
}
