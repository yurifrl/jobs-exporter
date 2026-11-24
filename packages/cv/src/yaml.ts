// A CV as a YAML file, and back. Pure: no database. See "YAML" in
// docs/designs/submission-manager-sm8.md.
//
// One format: the one of the site's `_data/cv.yml`. It also accepts keys the
// site's template ignores, so a file can hold everything a CV pool can:
// `summaries` (more summaries beside `content`), `highlights`, a `note` on a
// project or an experience, and a bullet written as `{text, note, id}`.

import { parse, stringify } from "yaml";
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
	options: { withIds?: boolean } = {},
): string {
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
	return stringify(out, { lineWidth: 0 });
}
