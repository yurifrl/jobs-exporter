// A CV's picked items as a plain object, for the renders and nothing else,
// and the order a CV shows its items in. Pure: no database. See "Rendering"
// in docs/designs/submission-manager-sm8.md.

import {
	HEADER_LINES,
	type HeaderLine,
	KINDS,
	type Kind,
	type PendingMark,
} from "./tables.ts";

/** What a CV is made of for the renders: its section settings and its items in CV order. */
export type CvSource = {
	skillsTitle: string;
	skillsMinWeight: number;
	projectsTitle: string;
	experienceTitle: string;
	items: readonly CvSourceItem[];
};

export type CvSourceItem = {
	id: number;
	parentId: number | null;
	kind: Kind;
	title: string | null;
	text: string | null;
	link: string | null;
	period: string | null;
	weight: number | null;
	/** `removed`: Claude proposes to remove it; it is left out, as if accepted. */
	pending?: PendingMark | null;
};

/**
 * Rows in the order a CV shows them: by kind, then position, with the bullets
 * of an experience or a project right after it. A bullet whose parent is not
 * in `rows` is left out.
 */
export function inCvOrder<
	T extends {
		id: number;
		parentId: number | null;
		kind: Kind;
		position: number;
	},
>(rows: readonly T[]): T[] {
	const byPosition = (a: T, b: T) => a.position - b.position || a.id - b.id;
	const out: T[] = [];
	for (const kind of KINDS) {
		if (kind === "bullet") continue;
		for (const row of rows.filter((r) => r.kind === kind).sort(byPosition)) {
			out.push(row);
			out.push(...rows.filter((r) => r.parentId === row.id).sort(byPosition));
		}
	}
	return out;
}

export type CvExperience = {
	/** "Role - Company"; the company part is optional. */
	title: string;
	period: string | null;
	context: string | null;
	bullets: string[];
};

export type CvProject = {
	title: string;
	link: string | null;
	text: string | null;
	bullets: string[];
};

/** What a template receives: effective values, blank ones left out. */
export type Cv = {
	header: Partial<Record<HeaderLine, string>>;
	summaries: string[];
	skillsTitle: string;
	/** Weight at or above the minimum, highest first, ties in position order. */
	skills: string[];
	experienceTitle: string;
	experiences: CvExperience[];
	projectsTitle: string;
	projects: CvProject[];
};

const present = (value: string | null): string | null =>
	value === null || value.trim() === "" ? null : value;

/** "Role - Company" as the role and the company (null when there is none). */
export function splitTitle(title: string): {
	role: string;
	company: string | null;
} {
	const at = title.indexOf(" - ");
	if (at < 0) return { role: title, company: null };
	return { role: title.slice(0, at), company: title.slice(at + 3) };
}

/** The period as the CV shows it: " to " becomes " – ". */
export const showPeriod = (period: string) => period.replace(" to ", " – ");

/**
 * The CV as a plain object, as it would be if every mark were accepted: what
 * Claude proposes to remove is out, what it added is in. Highlights are not in
 * a CV. Only a shown parent asks for its bullets.
 */
export function toCv(source: CvSource): Cv {
	const items = source.items.filter((item) => item.pending !== "removed");
	const bulletsOf = (parent: CvSourceItem) =>
		items
			.filter((item) => item.parentId === parent.id)
			.flatMap((item) => present(item.text) ?? []);

	const header: Cv["header"] = {};
	for (const item of items) {
		const line = HEADER_LINES.find((name) => name === item.title);
		const text = present(item.text);
		if (item.kind === "header" && line && text && header[line] === undefined) {
			header[line] = text;
		}
	}

	const skills = items
		.filter(
			(item) =>
				item.kind === "skill" &&
				present(item.title) !== null &&
				(item.weight ?? 0) >= source.skillsMinWeight,
		)
		// A stable sort: equal weights keep their order in the CV.
		.sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))
		.map((item) => item.title as string);

	return {
		header,
		summaries: items.flatMap((item) =>
			item.kind === "summary" ? (present(item.text) ?? []) : [],
		),
		skillsTitle: source.skillsTitle,
		skills,
		experienceTitle: source.experienceTitle,
		experiences: items
			.filter((item) => item.kind === "experience")
			.map((item) => ({
				title: item.title ?? "",
				period: present(item.period),
				context: present(item.text),
				bullets: bulletsOf(item),
			})),
		projectsTitle: source.projectsTitle,
		projects: items
			.filter((item) => item.kind === "project")
			.map((item) => ({
				title: item.title ?? "",
				link: present(item.link),
				text: present(item.text),
				bullets: bulletsOf(item),
			})),
	};
}
