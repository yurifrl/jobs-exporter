// A version's revision as a plain object, for the renders and nothing else.
// Pure: no database. See "Render" in docs/designs/submission-manager-sm3.md.

import { HEADER_LINES, type HeaderLine } from "./tables.ts";
import type { StoredVersion, VersionItem } from "./versions.ts";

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

/** The revision of a version, as a plain object. Highlights are not in a CV. */
export function toCv(version: Pick<StoredVersion, "revision" | "items">): Cv {
	const { revision } = version;
	// An entry Claude proposes to remove is not in the CV until Yuri decides,
	// and an archived one is in the version but not in what it generates. The
	// bullets of an archived parent are never reached: only a shown parent
	// asks for its bullets.
	const items = version.items.filter((item) => !item.removed && !item.archived);
	const bulletsOf = (parent: VersionItem) =>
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
				(item.weight ?? 0) >= revision.skillsMinWeight,
		)
		// A stable sort: equal weights keep their order in the CV.
		.sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))
		.map((item) => item.title as string);

	return {
		header,
		summaries: items.flatMap((item) =>
			item.kind === "summary" ? (present(item.text) ?? []) : [],
		),
		skillsTitle: revision.skillsTitle,
		skills,
		experienceTitle: revision.experienceTitle,
		experiences: items
			.filter((item) => item.kind === "experience")
			.map((item) => ({
				title: item.title ?? "",
				period: present(item.period),
				context: present(item.text),
				bullets: bulletsOf(item),
			})),
		projectsTitle: revision.projectsTitle,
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
