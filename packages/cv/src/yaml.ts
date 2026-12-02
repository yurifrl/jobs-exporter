// A CV as a YAML file, and back. Pure: no database. See "YAML" in
// docs/designs/submission-manager-sm8.md.
//
// One format: the one of the site's `_data/cv.yml`. It also accepts keys the
// site's template ignores, so a file can hold everything a CV pool can:
// `summaries` (more summaries beside `content`), `highlights`, a `note` on a
// project or an experience, and a bullet written as `{text, note, id}`.

import {
	type Document,
	isMap,
	isScalar,
	isSeq,
	type Node,
	Pair,
	parse,
	parseDocument,
	Scalar,
	stringify,
	type YAMLMap,
	type YAMLSeq,
} from "yaml";
import { type CvSource, type CvSourceItem, toCv } from "./cv.ts";
import { HEADER_LINES, type HeaderLine } from "./tables.ts";

/** A file that does not parse, or a part of it that cannot be read. */
export class YamlError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "YamlError";
	}
}

/**
 * A bullet of a file: a plain text, or a mapping with `text`, a `note` and an
 * `id`. Every piece of a file may carry an `id`, the readable id of its pool
 * item, and a `note`, kept on the pool item when the import creates it.
 */
export type ParsedBullet = {
	text: string;
	id?: string;
	note?: string;
	tags?: string[];
};

export type ParsedProject = {
	id?: string;
	tags?: string[];
	title: string;
	link: string | null;
	text: string | null;
	note?: string;
	bullets: ParsedBullet[];
};

/** The file, in file order. */
export type ParsedCv = {
	header: { line: HeaderLine; text: string; id?: string; tags?: string[] }[];
	summary: string | null;
	/** The `ids` key: the id of the summary. */
	summaryId?: string;
	/** The `tags` key: the tags of the summary of `content`. */
	summaryTags?: string[];
	/** The `summaries` key: more summaries, after the one of `content`. */
	summaries: {
		id?: string;
		tags?: string[];
		title: string | null;
		text: string;
		note?: string;
	}[];
	skillsTitle: string | null;
	skillsMinWeight: number | null;
	skills: { id?: string; tags?: string[]; title: string; weight: number }[];
	projectsTitle: string | null;
	projects: ParsedProject[];
	experienceTitle: string | null;
	experiences: {
		id?: string;
		tags?: string[];
		title: string;
		period: string | null;
		context: string | null;
		note?: string;
		bullets: ParsedBullet[];
	}[];
	/** The `highlights` key: kept in the pool, never in what a CV shows. */
	highlights: {
		id?: string;
		tags?: string[];
		title: string;
		text: string | null;
		note?: string;
	}[];
};

// Reading -----------------------------------------------------------------

type Raw = Record<string, unknown>;

const isObject = (value: unknown): value is Raw =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The keys of an object, which must all be known. */
function checked(value: unknown, path: string, known: readonly string[]): Raw {
	if (!isObject(value)) throw new YamlError(`${path}: expected a mapping.`);
	for (const key of Object.keys(value)) {
		if (!known.includes(key)) {
			throw new YamlError(
				`${path}.${key}: unknown key (expected ${known.join(", ")}).`,
			);
		}
	}
	return value;
}

/** A string; a number is taken as its text (a year, for a period). */
function text(value: unknown, path: string): string {
	if (typeof value === "string") return value;
	if (typeof value === "number") return String(value);
	throw new YamlError(`${path}: expected text.`);
}

function optionalText(value: unknown, path: string): string | null {
	return value === undefined || value === null ? null : text(value, path);
}

function list(value: unknown, path: string): unknown[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) throw new YamlError(`${path}: expected a list.`);
	return value;
}

/** The `id` key of a piece, when it has one. */
const idOf = (raw: Raw, path: string): { id?: string } => {
	const id = optionalText(raw.id, `${path}.id`);
	return id === null ? {} : { id };
};

/** The `note` key of a piece, when it has one. */
const noteOf = (raw: Raw, path: string): { note?: string } => {
	const note = optionalText(raw.note, `${path}.note`);
	return note === null || note.trim() === "" ? {} : { note };
};

/** The `tags` key of a piece: a list of texts, when it has one. */
const tagsOf = (value: unknown, path: string): { tags?: string[] } => {
	const tags = list(value, path).map((tag, index) =>
		text(tag, `${path}[${index}]`),
	);
	return tags.length === 0 ? {} : { tags };
};

/** A bullet: a text, or a mapping with `text`, an `id` and a `note`. */
function bullet(value: unknown, path: string): ParsedBullet {
	if (!isObject(value)) return { text: text(value, path) };
	const raw = checked(value, path, ["id", "text", "note", "tags"]);
	return {
		text: text(raw.text, `${path}.text`),
		...idOf(raw, path),
		...tagsOf(raw.tags, `${path}.tags`),
		...noteOf(raw, path),
	};
}

const bulletList = (value: unknown, path: string) =>
	list(value, path).map((item, index) => bullet(item, `${path}[${index}]`));

function integer(value: unknown, path: string): number {
	if (typeof value !== "number" || !Number.isInteger(value)) {
		throw new YamlError(`${path}: expected a whole number.`);
	}
	return value;
}

function project(value: unknown, path: string): ParsedProject {
	const raw = checked(value, path, [
		"id",
		"title",
		"link",
		"content",
		"contents",
		"note",
		"tags",
	]);
	return {
		...idOf(raw, path),
		...tagsOf(raw.tags, `${path}.tags`),
		title: text(raw.title, `${path}.title`),
		link: optionalText(raw.link, `${path}.link`),
		text: optionalText(raw.content, `${path}.content`),
		...noteOf(raw, path),
		bullets: bulletList(raw.contents, `${path}.contents`),
	};
}

/** The header lines as the file writes them (`title` is the role). */
const HEADER_KEYS = [
	"name",
	"title",
	"location",
	"phone",
	"email",
	"linkedin",
	"github",
	"languages",
] as const;

const CV_KEYS = [
	...HEADER_KEYS,
	"content",
	"summaries",
	"highlights",
	"proficiencies",
	"projects",
	"previous",
	/** Only with ids: the ids of the header lines and the summary, by key. */
	"ids",
	/** Only with ids: the tags of the header lines and the summary, by key. */
	"tags",
] as const;

/** Reads the file. Throws `YamlError`. */
export function parseCvYaml(source: string): ParsedCv {
	let root: unknown;
	try {
		root = parse(source);
	} catch (error) {
		throw new YamlError(
			`The text is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (!isObject(root)) {
		throw new YamlError("The file must be a mapping at the top level.");
	}
	return parseCv(root);
}

function parseCv(root: Raw): ParsedCv {
	checked(root, "file", CV_KEYS);
	const header: ParsedCv["header"] = [];
	const ids: Raw =
		root.ids === undefined || root.ids === null
			? {}
			: checked(root.ids, "ids", [...HEADER_KEYS, "content"]);
	const tagKeys: Raw =
		root.tags === undefined || root.tags === null
			? {}
			: checked(root.tags, "tags", [...HEADER_KEYS, "content"]);
	const idFor = (key: string) => idOf({ id: ids[key] }, `ids.${key}`);
	const tagsFor = (key: string) => tagsOf(tagKeys[key], `tags.${key}`);
	const summaryId = idFor("content").id;
	const lines: [HeaderLine, string][] = [
		["name", "name"],
		["role", "title"],
		["location", "location"],
		["phone", "phone"],
		["email", "email"],
		["linkedin", "linkedin"],
		["github", "github"],
		["languages", "languages"],
	];
	for (const [line, key] of lines) {
		const value = optionalText(root[key], key);
		if (value !== null && value.trim() !== "")
			header.push({ line, text: value, ...idFor(key), ...tagsFor(key) });
	}

	const skills =
		root.proficiencies === undefined || root.proficiencies === null
			? undefined
			: checked(root.proficiencies, "proficiencies", [
					"title",
					"min_weight",
					"items",
				]);
	const projects =
		root.projects === undefined || root.projects === null
			? undefined
			: checked(root.projects, "projects", ["title", "items"]);
	const previous =
		root.previous === undefined || root.previous === null
			? undefined
			: checked(root.previous, "previous", ["title", "items"]);

	return {
		header,
		summary: optionalText(root.content, "content"),
		...(summaryId === undefined ? {} : { summaryId }),
		...(tagsFor("content").tags === undefined
			? {}
			: { summaryTags: tagsFor("content").tags }),
		summaries: list(root.summaries, "summaries").map((item, index) => {
			const path = `summaries[${index}]`;
			const raw = checked(item, path, [
				"id",
				"title",
				"content",
				"note",
				"tags",
			]);
			return {
				...idOf(raw, path),
				...tagsOf(raw.tags, `${path}.tags`),
				title: optionalText(raw.title, `${path}.title`),
				text: text(raw.content, `${path}.content`),
				...noteOf(raw, path),
			};
		}),
		skillsTitle: optionalText(skills?.title, "proficiencies.title"),
		skillsMinWeight:
			skills?.min_weight === undefined
				? null
				: integer(skills.min_weight, "proficiencies.min_weight"),
		skills: list(skills?.items, "proficiencies.items").map((item, index) => {
			const path = `proficiencies.items[${index}]`;
			const raw = checked(item, path, ["id", "title", "weight", "tags"]);
			return {
				...idOf(raw, path),
				...tagsOf(raw.tags, `${path}.tags`),
				title: text(raw.title, `${path}.title`),
				weight: integer(raw.weight, `${path}.weight`),
			};
		}),
		projectsTitle: optionalText(projects?.title, "projects.title"),
		projects: list(projects?.items, "projects.items").map((item, index) =>
			project(item, `projects.items[${index}]`),
		),
		experienceTitle: optionalText(previous?.title, "previous.title"),
		experiences: list(previous?.items, "previous.items").map((item, index) => {
			const path = `previous.items[${index}]`;
			const raw = checked(item, path, [
				"id",
				"title",
				"period",
				"context",
				"contents",
				"note",
				"tags",
			]);
			return {
				...idOf(raw, path),
				...tagsOf(raw.tags, `${path}.tags`),
				title: text(raw.title, `${path}.title`),
				period: optionalText(raw.period, `${path}.period`),
				context: optionalText(raw.context, `${path}.context`),
				...noteOf(raw, path),
				bullets: bulletList(raw.contents, `${path}.contents`),
			};
		}),
		highlights: list(root.highlights, "highlights").map((item, index) => {
			const path = `highlights[${index}]`;
			const raw = checked(item, path, [
				"id",
				"title",
				"content",
				"note",
				"tags",
			]);
			return {
				...idOf(raw, path),
				...tagsOf(raw.tags, `${path}.tags`),
				title: text(raw.title, `${path}.title`),
				text: optionalText(raw.content, `${path}.content`),
				...noteOf(raw, path),
			};
		}),
	};
}

// Writing -----------------------------------------------------------------

/** What `exportYaml` writes: the CV's picked items in CV order, with their readable ids and notes. */
export type YamlSource = Omit<CvSource, "items"> & {
	items: readonly (CvSourceItem & {
		slug: string;
		note?: string | null;
		/** The stored tags: written with the ids. */
		tags?: readonly string[];
	})[];
};

/**
 * A CV as a file, as it would be if every mark were accepted. Left-out parts
 * (no location, no projects) are not written. Skills keep their order in the
 * CV, not the order the render shows them in.
 *
 * By default the file is what the site's template reads, and holds only what
 * a CV shows. With `withIds` it also writes the readable `id` of each entry,
 * so it reads back as the same entries, and what the template ignores: the
 * summaries after the first under `summaries` (`content` is then the first
 * only), the highlights under `highlights`, and the note of an entry (a
 * bullet with a note is written as `{id, text, note}`). Nothing of this is
 * written for a CV that has none.
 */
export function exportYaml(
	source: YamlSource,
	options: ExportOptions = {},
): string {
	const out = fileOf(source, options);
	if (options.onto === undefined) return stringify(out, WRITE_OPTIONS);
	return writeOnto(options.onto, out, options.withIds === true);
}

export type ExportOptions = {
	withIds?: boolean;
	/**
	 * The text of an existing CV file to write onto: the result is that file
	 * with the CV's content, and every part whose value did not change keeps
	 * its quotes, blank lines and comments. See `writeOnto`.
	 */
	onto?: string;
};

/** The file `exportYaml` writes, as a plain object. */
function fileOf(source: YamlSource, options: ExportOptions) {
	const items = source.items.filter((item) => item.pending !== "removed");
	const cv = toCv(source);
	type Item = (typeof items)[number];
	/** The `id` key of an entry, only when the ids are asked for. */
	const idKey = (item: Item) => (options.withIds ? { id: item.slug } : {});
	/** The `note` key of an entry, only when the ids are asked for and it has one. */
	const noteKey = (item: Item) => {
		const note = options.withIds ? item.note : undefined;
		return note ? { note } : {};
	};
	/** The `tags` key of an entry, only when the ids are asked for and it has some. */
	const tagKey = (item: Item) => {
		const tags = options.withIds ? item.tags : undefined;
		return tags && tags.length > 0 ? { tags: [...tags] } : {};
	};
	const bulletsOf = (id: number) => {
		const out: unknown[] = [];
		for (const item of items) {
			if (item.parentId !== id || !item.text) continue;
			out.push(
				options.withIds
					? {
							id: item.slug,
							text: item.text,
							...noteKey(item),
							...tagKey(item),
						}
					: item.text,
			);
		}
		return out;
	};

	const out: Record<string, unknown> = {};
	const put = (key: string, line: HeaderLine) => {
		const value = cv.header[line];
		if (value !== undefined) out[key] = value;
	};
	put("name", "name");
	put("title", "role");
	for (const line of HEADER_LINES.slice(2)) put(line, line);
	const summaries = items.filter(
		(item) => item.kind === "summary" && item.text?.trim(),
	);
	// With ids the first summary is `content` and the others have a key of
	// their own; without, they are one text, which is what the site shows.
	const extra = options.withIds ? summaries.slice(1) : [];
	if (cv.summaries.length > 0) {
		out.content = options.withIds ? cv.summaries[0] : cv.summaries.join("\n\n");
	}
	if (extra.length > 0) {
		out.summaries = extra.map((item) => ({
			id: item.slug,
			...(item.title ? { title: item.title } : {}),
			content: item.text,
			...noteKey(item),
			...tagKey(item),
		}));
	}
	if (options.withIds) {
		// The header lines and the summary are plain values, so their ids
		// go in a mapping of their own.
		const ids: Record<string, string> = {};
		const keyOf = (line: HeaderLine) => (line === "role" ? "title" : line);
		for (const line of HEADER_LINES) {
			const item = items.find(
				(entry) =>
					entry.kind === "header" && entry.title === line && entry.text,
			);
			if (cv.header[line] !== undefined && item) ids[keyOf(line)] = item.slug;
		}
		const summary = summaries[0];
		if (cv.summaries.length > 0 && summary) ids.content = summary.slug;
		if (Object.keys(ids).length > 0) out.ids = ids;
		// The tags of the plain values go in a mapping of their own, by key.
		const tags: Record<string, string[]> = {};
		for (const line of HEADER_LINES) {
			const item = items.find(
				(entry) =>
					entry.kind === "header" && entry.title === line && entry.text,
			);
			const own = item?.tags ?? [];
			if (cv.header[line] !== undefined && own.length > 0) {
				tags[keyOf(line)] = [...own];
			}
		}
		const first = summaries[0]?.tags ?? [];
		if (cv.summaries.length > 0 && first.length > 0) tags.content = [...first];
		if (Object.keys(tags).length > 0) out.tags = tags;
	}

	const skills = items.filter((item) => item.kind === "skill");
	if (skills.length > 0) {
		out.proficiencies = {
			title: source.skillsTitle,
			min_weight: source.skillsMinWeight,
			items: skills.map((item) => ({
				...idKey(item),
				title: item.title,
				weight: item.weight,
				...tagKey(item),
			})),
		};
	}
	const projects = items.filter((item) => item.kind === "project");
	if (projects.length > 0) {
		out.projects = {
			title: source.projectsTitle,
			items: projects.map((item) => ({
				...idKey(item),
				title: item.title,
				...(item.link ? { link: item.link } : {}),
				...(item.text ? { content: item.text } : {}),
				...noteKey(item),
				...tagKey(item),
				...(bulletsOf(item.id).length > 0
					? { contents: bulletsOf(item.id) }
					: {}),
			})),
		};
	}
	const experiences = items.filter((item) => item.kind === "experience");
	if (experiences.length > 0) {
		out.previous = {
			title: source.experienceTitle,
			items: experiences.map((item) => ({
				...idKey(item),
				title: item.title,
				...(item.period ? { period: item.period } : {}),
				...(item.text ? { context: item.text } : {}),
				...noteKey(item),
				...tagKey(item),
				...(bulletsOf(item.id).length > 0
					? { contents: bulletsOf(item.id) }
					: {}),
			})),
		};
	}
	const highlights = options.withIds
		? items.filter((item) => item.kind === "highlight" && item.title)
		: [];
	if (highlights.length > 0) {
		out.highlights = highlights.map((item) => ({
			id: item.slug,
			title: item.title,
			...(item.text ? { content: item.text } : {}),
			...noteKey(item),
			...tagKey(item),
		}));
	}
	return out;
}

// Writing onto an existing file ------------------------------------------
//
// A hand-formatted file has no rule a plain `stringify` could follow: some
// texts are quoted and some are not, sections are set apart by blank lines.
// So the new content is written onto the file's own Document: a node whose
// value did not change is left as it is, and only what changed is written
// anew.

/** How the export writes text; also what an existing file is checked against. */
const WRITE_OPTIONS = { lineWidth: 0 } as const;

/**
 * The file `existing` with the content `out`. Throws `YamlError`, and so
 * leaves the file alone, when `existing` is not a CV file, when its
 * formatting is one the library cannot write back (so even an unchanged
 * export would rewrite it), and, without ids, when it holds what only the
 * export with ids writes (it would be lost). So a file is either written with
 * only its content changed, or not at all.
 *
 * - A mapping keeps its keys in place; a key no longer in `out` is removed,
 *   a new one goes after the key before it in `out`.
 * - A list keeps the node of each element it still has (a text by its value,
 *   a mapping by its `id`, else its `title`, else its `text`), in the new
 *   order; an element with no match takes the node of an unmatched one at
 *   the same place, else is new, and its texts take the quotes of a
 *   neighbour's.
 * - A text that changed keeps its quotes where they can still write it.
 */
function writeOnto(
	existing: string,
	out: Record<string, unknown>,
	withIds: boolean,
): string {
	parseCvYaml(existing);
	const doc = parseDocument(existing);
	if (doc.errors.length > 0 || !isMap(doc.contents)) {
		throw new YamlError("The existing file is not a CV file.");
	}
	if (doc.toString(WRITE_OPTIONS) !== existing) {
		throw new YamlError(
			"The file's formatting cannot be kept by the export (for example a list not indented under its key, folded text, Windows line ends or no newline at the end), so it was left alone. Reformat it once, or export to a new file.",
		);
	}
	if (!withIds) {
		const found = idsIn(doc.toJS() as Raw);
		if (found !== null) {
			throw new YamlError(
				`The file holds ids (${found}), which this export, without ids, would strip, so it was left alone.`,
			);
		}
	}
	mergeMap(doc, doc.contents, out, []);
	return doc.toString(WRITE_OPTIONS);
}

/** What in a file only the export with ids writes: the first such part, or null. */
function idsIn(root: Raw): string | null {
	for (const key of ["ids", "tags", "summaries", "highlights"]) {
		if (root[key] !== undefined && root[key] !== null) return `\`${key}\``;
	}
	for (const section of ["proficiencies", "projects", "previous"]) {
		const value = root[section];
		const items = isObject(value) ? value.items : undefined;
		for (const item of Array.isArray(items) ? items : []) {
			if (!isObject(item)) continue;
			for (const key of ["id", "tags", "note"]) {
				if (item[key] !== undefined) return `\`${key}\` in ${section}`;
			}
			const bullets = Array.isArray(item.contents) ? item.contents : [];
			if (bullets.some(isObject)) {
				return `a bullet written as a mapping in ${section}`;
			}
		}
	}
	return null;
}

const keyOf = (pair: Pair): unknown =>
	isScalar(pair.key) ? pair.key.value : pair.key;

/** The node of `value` in place of `node`: `node` itself, updated, when it can be. */
function merge(
	doc: Document,
	node: unknown,
	value: unknown,
	like: readonly unknown[],
): unknown {
	if (isObject(value) && isMap(node)) {
		mergeMap(doc, node, value, like.filter(isMap));
		return node;
	}
	if (Array.isArray(value) && isSeq(node)) {
		mergeSeq(doc, node, value);
		return node;
	}
	if (!isObject(value) && !Array.isArray(value) && isScalar(node)) {
		if (sameScalar(node.value, value)) return node;
		// Keeps the node's quotes, comment and blank line; the library falls
		// back to other quotes when the old ones cannot write the new text.
		node.value = value;
		if (typeof value !== "string" && node.type !== Scalar.PLAIN) {
			node.type = undefined;
		}
		return node;
	}
	return created(doc, value, like);
}

/** A number in the file is the same as its text in the CV (a year, for a period). */
const sameScalar = (old: unknown, value: unknown) =>
	old === value || (typeof old === "number" && String(old) === value);

function mergeMap(
	doc: Document,
	map: YAMLMap,
	value: Record<string, unknown>,
	like: readonly YAMLMap[],
) {
	const keys = Object.keys(value);
	// The space before the first key belongs to the place, not the key (the
	// blank line after a comment at the top): the new first key takes it.
	const first = map.items[0]?.key;
	const firstSpace = isScalar(first) ? first.spaceBefore : undefined;
	map.items = map.items.filter((pair) => keys.includes(String(keyOf(pair))));
	keys.forEach((key, index) => {
		const pair = map.items.find((item) => keyOf(item) === key);
		const siblings = like.map((other) => other.get(key, true));
		if (pair) {
			pair.value = merge(doc, pair.value, value[key], siblings) as Node;
			return;
		}
		const before = keys[index - 1];
		const at =
			before === undefined
				? 0
				: map.items.findIndex((item) => keyOf(item) === before) + 1;
		const added = new Pair(
			doc.createNode(key),
			created(doc, value[key], siblings),
		);
		// A new section is set apart like the one after it, or the one before.
		const neighbour = map.items[at] ?? map.items[at - 1];
		if (isScalar(neighbour?.key) && neighbour.key.spaceBefore && at > 0) {
			(added.key as Scalar).spaceBefore = true;
		}
		map.items.splice(at, 0, added);
	});
	const now = map.items[0]?.key;
	if (isScalar(now) && now !== first) now.spaceBefore = firstSpace;
}

/** What an element of a list is matched by: its text, or the `id`, `title` or `text` of a mapping. */
function matchKey(element: unknown): string | undefined {
	const field = (get: (key: string) => unknown) => {
		for (const key of ["id", "title", "text"]) {
			const found = get(key);
			if (found !== undefined && found !== null)
				return `${key}:${String(found)}`;
		}
		return undefined;
	};
	if (isScalar(element)) return `=${String(element.value)}`;
	if (isMap(element)) return field((key) => element.get(key));
	if (isObject(element)) return field((key) => element[key]);
	if (element !== undefined && element !== null) return `=${String(element)}`;
	return undefined;
}

function mergeSeq(doc: Document, seq: YAMLSeq, values: readonly unknown[]) {
	const old = [...seq.items];
	const used = new Set<number>();
	const matches = values.map((value) => {
		const key = matchKey(value);
		if (key === undefined) return -1;
		const index = old.findIndex(
			(node, at) => !used.has(at) && matchKey(node) === key,
		);
		if (index >= 0) used.add(index);
		return index;
	});
	// An element with no match takes an unmatched node at its place, of the
	// same shape: a changed text or a renamed entry keeps its formatting.
	values.forEach((value, at) => {
		const node = old[at];
		const sameShape = isObject(value) ? isMap(node) : isScalar(node);
		if (matches[at] === -1 && !used.has(at) && sameShape) {
			matches[at] = at;
			used.add(at);
		}
	});
	seq.items = values.map((value, at) => {
		const index = matches[at] ?? -1;
		// The neighbours whose formatting a new element follows.
		const like = [
			old[index],
			old[matches[at - 1] ?? -1],
			old[matches[at + 1] ?? -1],
			...old,
		];
		return merge(
			doc,
			index >= 0 ? old[index] : undefined,
			value,
			like.filter((node) => node !== undefined),
		);
	});
}

/** A new node for `value`, its texts quoted like those of the first of `like` that has them. */
function created(
	doc: Document,
	value: unknown,
	like: readonly unknown[],
): Node {
	const node = doc.createNode(value);
	styleLike(node, like);
	return node;
}

function styleLike(node: unknown, like: readonly unknown[]) {
	if (isScalar(node)) {
		if (typeof node.value !== "string") return;
		const model = like.find(
			(other) => isScalar(other) && typeof other.value === "string",
		) as Scalar | undefined;
		if (
			model?.type === Scalar.QUOTE_DOUBLE ||
			model?.type === Scalar.QUOTE_SINGLE
		) {
			node.type = model.type;
		}
		return;
	}
	if (isMap(node)) {
		for (const pair of node.items) {
			const key = keyOf(pair);
			styleLike(
				pair.value,
				like.filter(isMap).map((other) => other.get(key, true)),
			);
		}
		return;
	}
	if (isSeq(node)) {
		const items = like.filter(isSeq).flatMap((other) => other.items);
		for (const item of node.items) styleLike(item, items);
	}
}
