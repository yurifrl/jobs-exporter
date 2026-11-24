// The two renders of a CV: one static HTML page and plain text. Pure: no
// database. See "Templates" in docs/designs/submission-manager-sm8.md.

import { type Cv, showPeriod, splitTitle } from "./cv.ts";
import type { TemplateName } from "./tables.ts";
import { classic } from "./templates/classic.ts";
import { site } from "./templates/site.ts";

/** A template is one file that turns a CV into a complete HTML document. */
const TEMPLATES: Record<TemplateName, (cv: Cv) => string> = { site, classic };

/** The CV as one HTML document, in the named template (`site` by default). */
export function renderHtml(cv: Cv, template: TemplateName = "site"): string {
	return TEMPLATES[template](cv);
}

const withoutScheme = (link: string) =>
	link.replaceAll("https://", "").replaceAll("www.", "");

/** The CV as plain text, for a form that takes text. */
export function renderText(cv: Cv): string {
	const blocks: string[] = [];
	const { header } = cv;

	const top = [header.name, header.role].filter((line) => line !== undefined);
	if (top.length > 0) blocks.push(top.join("\n"));
	const contact = [
		header.location,
		header.phone,
		header.email,
		header.linkedin === undefined ? undefined : withoutScheme(header.linkedin),
		header.github === undefined ? undefined : withoutScheme(header.github),
	].filter((line) => line !== undefined);
	if (contact.length > 0) blocks.push(contact.join("\n"));

	const section = (title: string, body: string[]) =>
		blocks.push([title.toUpperCase(), ...body].join("\n"));

	if (cv.summaries.length > 0) section("Summary", cv.summaries);
	if (cv.skills.length > 0) section(cv.skillsTitle, [cv.skills.join(", ")]);
	if (header.languages !== undefined) section("Languages", [header.languages]);

	if (cv.experiences.length > 0) {
		section(cv.experienceTitle, [
			cv.experiences
				.map((experience) => {
					const { role, company } = splitTitle(experience.title);
					const head = [role, company]
						.filter((part) => part !== null)
						.join(", ");
					return [
						experience.period === null
							? head
							: `${head} (${showPeriod(experience.period)})`,
						...(experience.context === null ? [] : [experience.context]),
						...experience.bullets.map((bullet) => `- ${bullet}`),
					].join("\n");
				})
				.join("\n\n"),
		]);
	}

	if (cv.projects.length > 0) {
		section(cv.projectsTitle, [
			cv.projects
				.map((project) =>
					[
						project.link === null
							? project.title
							: `${project.title} (${project.link})`,
						...(project.text === null ? [] : [project.text]),
						...project.bullets.map((bullet) => `- ${bullet}`),
					].join("\n"),
				)
				.join("\n\n"),
		]);
	}
	return `${blocks.join("\n\n")}\n`;
}
