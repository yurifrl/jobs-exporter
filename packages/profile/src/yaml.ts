// The profile as a YAML file, and back. Pure: no database. See "YAML" in
// docs/designs/submission-manager-sm2.md.

import { isMap, isScalar, isSeq, parseDocument, stringify } from "yaml";
import type { EntryItem, StoredEntry } from "./store.ts";
import { FIELD_TYPES, type FieldType, MONEY_PERIODS } from "./tables.ts";
import type { FieldValue } from "./values.ts";

/** A file that does not parse, or an entry in it that cannot be read. */
export class YamlError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "YamlError";
	}
}

/** What `exportYaml` reads of an entry. */
export type ExportEntry = Pick<
	StoredEntry,
	"id" | "key" | "label" | "type" | "position" | "value" | "originNote"
>;

/** The value in the file's form, by type. */
function toYamlValue(type: FieldType, value: FieldValue): unknown {
	switch (type) {
		case "multi_choice":
			return value.choices;
		case "yes_no":
			return value.yesNo;
		case "date":
			return value.date;
		case "money":
			return {
				amount: value.amount,
				currency: value.currency,
				period: value.period,
			};
		case "file":
			return {
				name: value.fileName,
				...(value.fileLocation === undefined
					? {}
					: { location: value.fileLocation }),
			};
		default:
			return value.text;
	}
}

type Node = Map<string, Node | Record<string, unknown>>;

/**
 * Every entry as YAML: sections, then entries in position order, with label,
 * type, value and note. The review state and the origin are not written.
 */
export function exportYaml(entries: readonly ExportEntry[]): string {
	const section = (key: string) => key.split(".")[0] ?? key;
	const ordered = [...entries].sort(
		(a, b) =>
			(section(a.key) < section(b.key)
				? -1
				: section(a.key) > section(b.key)
					? 1
					: 0) ||
			a.position - b.position ||
			a.id - b.id,
	);

	const root: Node = new Map();
	for (const entry of ordered) {
		const parts = entry.key.split(".");
		const name = parts.pop() as string;
		let node = root;
		for (const part of parts) {
			let child = node.get(part);
			if (!(child instanceof Map)) {
				child = new Map();
				node.set(part, child);
			}
			node = child as Node;
		}
		node.set(name, {
			label: entry.label,
			type: entry.type,
			...(entry.value === null
				? {}
				: { value: toYamlValue(entry.type, entry.value) }),
			...(entry.originNote === null ? {} : { note: entry.originNote }),
		});
	}
	return stringify({ profile: root });
}

const ENTRY_KEYS = ["label", "type", "value", "note"];
const NAME = /^[a-z0-9_]+$/;

function isEntryNode(node: unknown): boolean {
	if (!isMap(node)) return false;
	return ["label", "type"].some((name) => {
		const value = node.get(name, true);
		return isScalar(value) && typeof value.value === "string";
	});
}

const plain = (node: unknown): unknown =>
	isScalar(node)
		? node.value
		: isSeq(node) || isMap(node)
			? node.toJSON()
			: node;

/** The file's value as the flat value of the entry's type. */
function fromYamlValue(key: string, type: FieldType, raw: unknown): FieldValue {
	const bad = (expected: string) =>
		new YamlError(`Entry "${key}": a ${type} value must be ${expected}.`);
	const text = (): string => {
		if (typeof raw !== "string") throw bad("text (quote numbers)");
		return raw;
	};
	const record = (): Record<string, unknown> => {
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
			throw bad("a map");
		}
		return raw as Record<string, unknown>;
	};
	switch (type) {
		case "multi_choice":
			if (!Array.isArray(raw) || raw.some((x) => typeof x !== "string")) {
				throw bad("a list of text");
			}
			return { choices: raw as string[] };
		case "yes_no":
			if (typeof raw !== "boolean") throw bad("true or false");
			return { yesNo: raw };
		case "date":
			return { date: text() };
		case "money": {
			const { amount, currency, period, ...rest } = record();
			if (Object.keys(rest).length > 0) {
				throw bad("a map of amount, currency and period");
			}
			if (typeof amount !== "number") throw bad("an amount that is a number");
			if (typeof currency !== "string") throw bad("a currency in text");
			if (
				typeof period !== "string" ||
				!(MONEY_PERIODS as readonly string[]).includes(period)
			) {
				throw bad(`a period, one of ${MONEY_PERIODS.join(", ")}`);
			}
			return { amount, currency, period: period as FieldValue["period"] };
		}
		case "file": {
			const { name, location, ...rest } = record();
			if (Object.keys(rest).length > 0) {
				throw bad("a map of name and location");
			}
			if (typeof name !== "string") throw bad("a name in text");
			if (location !== undefined && typeof location !== "string") {
				throw bad("a location in text");
			}
			return location === undefined
				? { fileName: name }
				: { fileName: name, fileLocation: location };
		}
		default:
			return { text: text() };
	}
}

/** One entry of the file: the node holds `label` and `type`. */
function readEntry(key: string, node: unknown): EntryItem {
	if (!isMap(node)) throw new YamlError(`"${key}": expected an entry.`);
	for (const pair of node.items) {
		const name = String(plain(pair.key));
		if (!ENTRY_KEYS.includes(name)) {
			throw new YamlError(`Entry "${key}": unknown key "${name}".`);
		}
	}
	const get = (name: string) => plain(node.get(name, true));
	const label = get("label");
	const type = get("type");
	const note = get("note");
	if (label !== undefined && typeof label !== "string") {
		throw new YamlError(`Entry "${key}": the label must be text.`);
	}
	if (type !== undefined && !FIELD_TYPES.includes(type as FieldType)) {
		throw new YamlError(
			`Entry "${key}": unknown type ${JSON.stringify(type)}.`,
		);
	}
	if (note !== undefined && note !== null && typeof note !== "string") {
		throw new YamlError(`Entry "${key}": the note must be text.`);
	}
	const raw = get("value");
	const item: EntryItem = { key };
	if (label !== undefined) item.label = label;
	if (type !== undefined) item.type = type as FieldType;
	if (typeof note === "string") item.originNote = note;
	if (raw !== undefined && raw !== null) {
		if (type === undefined) {
			throw new YamlError(`Entry "${key}": a value needs a type.`);
		}
		item.value = fromYamlValue(key, type as FieldType, raw);
	}
	return item;
}

/**
 * The entries of a YAML file, in file order. Throws `YamlError`, naming the
 * line or the key, when the file does not parse or an entry is not readable.
 * A missing or empty `value` means no value: nothing is cleared.
 */
export function parseYaml(text: string): EntryItem[] {
	const doc = parseDocument(text);
	const [first] = doc.errors;
	if (first) {
		const line = first.linePos?.[0]?.line;
		throw new YamlError(
			`${line === undefined ? "" : `Line ${line}: `}${first.message.split("\n")[0]}`,
		);
	}
	const top = doc.contents;
	if (!isMap(top))
		throw new YamlError("The file needs a top-level `profile:`.");
	const profile = top.get("profile", true);
	if (profile === undefined) {
		throw new YamlError("The file needs a top-level `profile:`.");
	}
	if (isScalar(profile) && profile.value === null) return [];
	if (!isMap(profile)) throw new YamlError("`profile:` must hold sections.");

	const items: EntryItem[] = [];
	const walk = (node: unknown, path: string[]) => {
		if (!isMap(node)) return;
		for (const pair of node.items) {
			const name = String(plain(pair.key));
			const key = [...path, name].join(".");
			if (!NAME.test(name)) {
				throw new YamlError(
					`"${key}": a name is lower-case letters, digits and underscores.`,
				);
			}
			if (isEntryNode(pair.value)) {
				if (path.length === 0) {
					throw new YamlError(`"${key}": an entry needs a section above it.`);
				}
				items.push(readEntry(key, pair.value));
			} else if (isMap(pair.value)) {
				walk(pair.value, [...path, name]);
			} else if (!(isScalar(pair.value) && pair.value.value === null)) {
				throw new YamlError(
					`"${key}": expected an entry (label, type) or a section.`,
				);
			}
		}
	};
	walk(profile, []);
	return items;
}
