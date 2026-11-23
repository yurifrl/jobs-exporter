// A CV as a YAML file, and back. Pure: no database. See "YAML" in
// docs/designs/submission-manager-sm3.md.
//
// Two shapes, told apart by their top-level keys. The CV shape is the one of
// the site's `_data/cv.yml`; the archive shape is the one of
// `_data/cv_archive.yml` and only adds to the pool.

import { parse, stringify } from "yaml";
import { toCv } from "./cv.ts";
import { HEADER_LINES, type HeaderLine } from "./tables.ts";
import type { StoredVersion } from "./versions.ts";

/** A file that does not parse, or a part of it that cannot be read. */
export class YamlError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "YamlError";
	}
}

export type ParsedProject = {
	title: string;
	link: string | null;
	text: string | null;
	bullets: string[];
};

/** The CV shape, in file order. */
export type ParsedCv = {
	shape: "cv";
	header: { line: HeaderLine; text: string }[];
	summary: string | null;
	skillsTitle: string | null;
	skillsMinWeight: number | null;
	skills: { title: string; weight: number }[];
	projectsTitle: string | null;
	projects: ParsedProject[];
	experienceTitle: string | null;
	experiences: {
		title: string;
		period: string | null;
		context: string | null;
		bullets: string[];
	}[];
};

/** The archive shape, in file order. */
export type ParsedArchive = {
	shape: "archive";
	summaries: { title: string | null; text: string }[];
	highlights: { title: string; text: string }[];
	bulletGroups: { role: string; bullets: string[] }[];
	projects: ParsedProject[];
	declined: { why: string; text: string }[];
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

const textList = (value: unknown, path: string) =>
	list(value, path).map((item, index) => text(item, `${path}[${index}]`));

function integer(value: unknown, path: string): number {
	if (typeof value !== "number" || !Number.isInteger(value)) {
		throw new YamlError(`${path}: expected a whole number.`);
	}
	return value;
}

function project(value: unknown, path: string): ParsedProject {
	const raw = checked(value, path, ["title", "link", "content", "contents"]);
	return {
		title: text(raw.title, `${path}.title`),
		link: optionalText(raw.link, `${path}.link`),
		text: optionalText(raw.content, `${path}.content`),
		bullets: textList(raw.contents, `${path}.contents`),
	};
}

const CV_KEYS = [
	"name",
	"title",
	"location",
	"email",
	"linkedin",
	"github",
	"languages",
	"content",
	"proficiencies",
	"projects",
	"previous",
] as const;

const ARCHIVE_KEYS = [
	"summaries",
	"main_items",
	"bullets",
	"projects",
	"declined_drafts",
] as const;

/** Reads the CV shape or the archive shape. Throws `YamlError`. */
export function parseCvYaml(source: string): ParsedCv | ParsedArchive {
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
	const keys = Object.keys(root);
	// `projects` is a mapping in the CV shape and a list in the archive.
	const archive =
		keys.some(
			(key) => key !== "projects" && ARCHIVE_KEYS.includes(key as never),
		) || Array.isArray(root.projects);
	const cv =
		keys.some((key) => key !== "projects" && CV_KEYS.includes(key as never)) ||
		isObject(root.projects);
	if (archive && cv) {
		throw new YamlError(
			"The file mixes the CV shape (title, content, proficiencies, previous) and the archive shape (summaries, main_items, bullets, declined_drafts).",
		);
	}
	if (!archive && !cv) {
		throw new YamlError(
			"The file is neither the CV shape (title, content, proficiencies, previous, projects) nor the archive shape (summaries, main_items, bullets, projects, declined_drafts).",
		);
	}
	return archive ? parseArchive(root) : parseCv(root);
}

function parseCv(root: Raw): ParsedCv {
	checked(root, "file", CV_KEYS);
	const header: ParsedCv["header"] = [];
	const lines: [HeaderLine, string][] = [
		["name", "name"],
		["role", "title"],
		["location", "location"],
		["email", "email"],
		["linkedin", "linkedin"],
		["github", "github"],
		["languages", "languages"],
	];
	for (const [line, key] of lines) {
		const value = optionalText(root[key], key);
		if (value !== null && value.trim() !== "")
			header.push({ line, text: value });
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
		shape: "cv",
		header,
		summary: optionalText(root.content, "content"),
		skillsTitle: optionalText(skills?.title, "proficiencies.title"),
		skillsMinWeight:
			skills?.min_weight === undefined
				? null
				: integer(skills.min_weight, "proficiencies.min_weight"),
		skills: list(skills?.items, "proficiencies.items").map((item, index) => {
			const path = `proficiencies.items[${index}]`;
			const raw = checked(item, path, ["title", "weight"]);
			return {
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
				"title",
				"period",
				"context",
				"contents",
			]);
			return {
				title: text(raw.title, `${path}.title`),
				period: optionalText(raw.period, `${path}.period`),
				context: optionalText(raw.context, `${path}.context`),
				bullets: textList(raw.contents, `${path}.contents`),
			};
		}),
	};
}

function parseArchive(root: Raw): ParsedArchive {
	checked(root, "file", ARCHIVE_KEYS);
	const titled = (value: unknown, path: string) => {
		const raw = checked(value, path, ["title", "content"]);
		return {
			title: optionalText(raw.title, `${path}.title`),
			text: text(raw.content, `${path}.content`),
		};
	};
	return {
		shape: "archive",
		summaries: list(root.summaries, "summaries").map((item, index) =>
			titled(item, `summaries[${index}]`),
		),
		highlights: list(root.main_items, "main_items").map((item, index) => {
			const path = `main_items[${index}]`;
			const { title, text: body } = titled(item, path);
			if (title === null) throw new YamlError(`${path}.title: expected text.`);
			return { title, text: body };
		}),
		bulletGroups: list(root.bullets, "bullets").map((item, index) => {
			const path = `bullets[${index}]`;
			const raw = checked(item, path, ["role", "items"]);
			return {
				role: text(raw.role, `${path}.role`),
				bullets: textList(raw.items, `${path}.items`),
			};
		}),
		projects: list(root.projects, "projects").map((item, index) =>
			project(item, `projects[${index}]`),
		),
		declined: list(root.declined_drafts, "declined_drafts").map(
			(item, index) => {
				const path = `declined_drafts[${index}]`;
				const raw = checked(item, path, ["why", "content"]);
				return {
					why: text(raw.why, `${path}.why`),
					text: text(raw.content, `${path}.content`),
				};
			},
		),
	};
}

// Writing -----------------------------------------------------------------

/**
 * A revision as the CV shape, with effective values. Left-out parts (no
 * location, no projects) are not written. Skills keep their order in the CV,
 * not the order the render shows them in.
 */
export function exportYaml(
	version: Pick<StoredVersion, "revision" | "items">,
): string {
	const { items, revision } = version;
	const cv = toCv(version);
	const bulletsOf = (id: number) =>
		items
			.filter((item) => item.parentId === id)
			.flatMap((item) => (item.text ? [item.text] : []));

	const out: Record<string, unknown> = {};
	const put = (key: string, line: HeaderLine) => {
		const value = cv.header[line];
		if (value !== undefined) out[key] = value;
	};
	put("name", "name");
	put("title", "role");
	for (const line of HEADER_LINES.slice(2)) put(line, line);
	if (cv.summaries.length > 0) out.content = cv.summaries.join("\n\n");

	const skills = items.filter((item) => item.kind === "skill");
	if (skills.length > 0) {
		out.proficiencies = {
			title: revision.skillsTitle,
			min_weight: revision.skillsMinWeight,
			items: skills.map((item) => ({ title: item.title, weight: item.weight })),
		};
	}
	const projects = items.filter((item) => item.kind === "project");
	if (projects.length > 0) {
		out.projects = {
			title: revision.projectsTitle,
			items: projects.map((item) => ({
				title: item.title,
				...(item.link ? { link: item.link } : {}),
				...(item.text ? { content: item.text } : {}),
				...(bulletsOf(item.id).length > 0
					? { contents: bulletsOf(item.id) }
					: {}),
			})),
		};
	}
	const experiences = items.filter((item) => item.kind === "experience");
	if (experiences.length > 0) {
		out.previous = {
			title: revision.experienceTitle,
			items: experiences.map((item) => ({
				title: item.title,
				...(item.period ? { period: item.period } : {}),
				...(item.text ? { context: item.text } : {}),
				...(bulletsOf(item.id).length > 0
					? { contents: bulletsOf(item.id) }
					: {}),
			})),
		};
	}
	return stringify(out, { lineWidth: 0 });
}
