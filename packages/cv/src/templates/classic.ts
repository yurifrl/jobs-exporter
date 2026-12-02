// The second template, `classic`: a one-column serif CV in the style of a
// printed resume. The name is centred, with the role under it and one contact
// line; each section has a small-caps heading over a hairline; an experience
// has the company and the dates in bold on one row, then the role in italic.
// With four or more experiences the oldest ones are folded into a compact
// "Earlier experience" block. One HTML document with the stylesheet inlined,
// system fonts only, no script, no outside file, every value escaped.

import { type Cv, showPeriod, splitTitle } from "../cv.ts";

const ICONS = {
	phone:
		"M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24c1.12.37 2.33.57 3.57.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02l-2.2 2.2z",
	email:
		"M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z",
	linkedin:
		"M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zM8.3 18.3H5.7V9.8h2.6v8.5zM7 8.6a1.5 1.5 0 1 1 0-3.1 1.5 1.5 0 0 1 0 3.1zm11.3 9.7h-2.6v-4.1c0-1 0-2.300-1.400-2.300s-1.600 1.100-1.600 2.200v4.200h-2.600V9.800h2.500v1.200a2.800 2.800 0 0 1 2.500-1.400c2.700 0 3.200 1.800 3.200 4.100v4.600z",
	github:
		"M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.1-1.46-1.1-1.46-.9-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.9 1.52 2.34 1.08 2.91.83.09-.65.35-1.08.63-1.33-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02a9.56 9.56 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2z",
} as const;

const icon = (name: keyof typeof ICONS) =>
	`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

const STYLES = `
* { box-sizing: border-box; }
@page { size: A4; margin: 16mm 18mm; }
html, body { margin: 0; padding: 0; }
body {
  background: #fff;
  color: #111;
  font-family: Georgia, 'Times New Roman', Times, 'Liberation Serif', serif;
  font-size: 11pt;
  line-height: 1.35;
}
.page { max-width: 8.3in; margin: 0 auto; padding: 0.6in 0.7in; }
a, a:visited { color: inherit; text-decoration: none; }
p, ul, li, h1, h2, h3 { margin: 0; padding: 0; font: inherit; }
ul { list-style: none; }
.head { text-align: center; margin-bottom: 0.9em; }
.name { font-size: 2em; font-weight: 700; line-height: 1.15; letter-spacing: 0.01em; }
.role { color: #777; font-size: 1.3em; line-height: 1.2; margin-top: 0.05em; }
.contact {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.3em 1em;
  margin-top: 0.6em;
  font-size: 0.85em;
}
.contact li { display: flex; align-items: baseline; gap: 0.4em; }
.contact svg { width: 0.95em; height: 0.95em; fill: currentColor; flex: none; align-self: center; }
.contact a { text-decoration: underline; text-decoration-thickness: 0.5px; }
.section { margin-top: 1em; }
.section-title {
  font-size: 1em;
  font-weight: 700;
  font-variant: small-caps;
  letter-spacing: 0.08em;
  line-height: 1.2;
  border-bottom: 0.5px solid #222;
  padding-bottom: 0;
  margin-bottom: 0.35em;
  break-after: avoid;
}
.section-body, .earlier-rows { margin-left: 1.5em; }
.sub-title { margin-top: 1.1em; }
.earlier-row { display: flex; gap: 1em; margin: 0.45em 0; break-inside: avoid; }
.earlier-role { flex: none; width: 11em; font-weight: 700; }
.earlier-where { flex: 1; }
.earlier-where .strong + span { font-weight: 400; }
.row { display: flex; justify-content: space-between; align-items: baseline; gap: 1em; }
.row .left { text-align: left; }
.row .right { text-align: right; white-space: nowrap; }
.entry { margin-bottom: 0.7em; }
.entry .row, .entry .context { break-after: avoid; }
.bullets li { break-inside: avoid; }
.strong { font-weight: 700; }
.em { font-style: italic; }
.context { margin-top: 0.15em; }
.bullets { margin: 0.25em 0 0 1.2em; text-align: justify; }
.bullets li { display: list-item; list-style: disc outside; margin: 0.12em 0; }
.text { text-align: justify; }
.text + .text { margin-top: 0.4em; }
@media screen and (max-width: 600px) {
  .page { padding: 20px; }
  .row { display: block; }
  .row .right { text-align: left; white-space: normal; }
  .earlier-row { display: block; }
  .earlier-role { width: auto; }
}
@media print {
  .page { max-width: none; margin: 0; padding: 0; }
  body { font-size: 10.5pt; }
}
`;

const ESCAPES: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

/** Text safe to put in HTML, in an attribute too. */
const esc = (value: string) =>
	value.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

/** A link is an anchor only when it is an http or https address. */
const isWebLink = (value: string) => /^https?:\/\//i.test(value);

/**
 * One plain address, safe in a `mailto:` link: no `?`, `&`, `#`, `%`, space or
 * comma that could add a recipient or a header. Duplicated from the site
 * template on purpose: a template is one self-contained file.
 */
const isPlainAddress = (value: string) =>
	/^[^\s@<>,;"()[\]?&=#%/\\]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(
		value,
	);

/** A phone number of digits, spaces, `+`, `-`, dots and parentheses only. */
const isPlainPhone = (value: string) =>
	/^\+?[\d\s().-]{5,}$/.test(value) && /\d{4}/.test(value.replace(/\D/g, ""));

/** `https://` and `www.` are not shown. */
const shown = (link: string) =>
	link.replaceAll("https://", "").replaceAll("www.", "");

/** The oldest experiences go in the compact block from this many on. */
const FOLD_FROM = 4;

/** How many of the oldest experiences are folded: 0, 2 or 3. */
const foldedCount = (experiences: number) =>
	experiences < FOLD_FROM ? 0 : experiences >= 6 ? 3 : 2;

const bullets = (items: string[]) =>
	items.length === 0
		? ""
		: `\n      <ul class="bullets">${items.map((item) => `\n        <li>${esc(item)}</li>`).join("")}\n      </ul>`;

const section = (title: string, body: string, tail = "") =>
	`
  <section class="section">
    <h2 class="section-title">${esc(title)}</h2>
    <div class="section-body">
${body}
    </div>${tail}
  </section>`;

/** A row with something on the left and something on the right. */
const row = (left: string, right: string | null) =>
	`<div class="row"><span class="left">${left}</span>${
		right === null ? "" : `<span class="right">${right}</span>`
	}</div>`;

/** The classic template for a CV: one complete HTML document. */
export function classic(cv: Cv): string {
	const { header } = cv;

	const contact: string[] = [];
	const withIcon = (name: keyof typeof ICONS, value: string) =>
		`${icon(name)}${value}`;
	if (header.phone !== undefined) {
		contact.push(
			withIcon(
				"phone",
				isPlainPhone(header.phone)
					? `<a href="tel:${esc(header.phone.replace(/[\s().-]/g, ""))}">${esc(header.phone)}</a>`
					: esc(header.phone),
			),
		);
	}
	if (header.email !== undefined) {
		contact.push(
			withIcon(
				"email",
				isPlainAddress(header.email)
					? `<a href="mailto:${esc(header.email)}?subject=CV%20Contact">${esc(header.email)}</a>`
					: esc(header.email),
			),
		);
	}
	for (const line of ["linkedin", "github"] as const) {
		const value = header[line];
		if (value === undefined) continue;
		contact.push(
			withIcon(
				line,
				isWebLink(value)
					? `<a href="${esc(value)}">${esc(shown(value))}</a>`
					: esc(shown(value)),
			),
		);
	}
	// The location comes last, as plain text: the line pushes it to the right.
	if (header.location !== undefined) contact.push(esc(header.location));

	const parts: string[] = [];
	if (cv.summaries.length > 0) {
		parts.push(
			section(
				"Summary",
				cv.summaries
					.map((paragraph) => `    <p class="text">${esc(paragraph)}</p>`)
					.join("\n"),
			),
		);
	}

	if (cv.experiences.length > 0) {
		const folded = foldedCount(cv.experiences.length);
		const full = cv.experiences.slice(0, cv.experiences.length - folded);
		const earlier = cv.experiences.slice(cv.experiences.length - folded);
		const fullHtml = full
			.map((experience) => {
				const { role, company } = splitTitle(experience.title);
				const dates =
					experience.period === null
						? null
						: `<span class="strong">${esc(showPeriod(experience.period))}</span>`;
				return `    <article class="entry">
      ${row(`<span class="strong">${esc(company ?? role)}</span>`, dates)}${
				company === null ? "" : `\n      <p class="em">${esc(role)}</p>`
			}${
				experience.context === null
					? ""
					: `\n      <p class="context">${esc(experience.context)}</p>`
			}${bullets(experience.bullets)}
    </article>`;
			})
			.join("\n");
		// One row for each role title; the companies under it share the row.
		const roles = new Map<string, string[]>();
		for (const experience of earlier) {
			const { role, company } = splitTitle(experience.title);
			const where =
				company === null
					? experience.period === null
						? null
						: `<span>${esc(showPeriod(experience.period))}</span>`
					: `<span class="strong">${esc(company)}</span>${
							experience.period === null
								? ""
								: ` <span>(${esc(showPeriod(experience.period))})</span>`
						}`;
			roles.set(role, [
				...(roles.get(role) ?? []),
				...(where === null ? [] : [where]),
			]);
		}
		const earlierHtml =
			earlier.length === 0
				? ""
				: `\n    <h3 class="section-title sub-title earlier">Earlier experience</h3>
    <div class="earlier-rows">
${[...roles]
	.map(
		([role, where]) =>
			`      <div class="compact earlier-row"><span class="earlier-role">${esc(role)}</span><span class="earlier-where">${where.join("; ")}</span></div>`,
	)
	.join("\n")}
    </div>`;
		parts.push(section(cv.experienceTitle, fullHtml, earlierHtml));
	}

	if (cv.skills.length > 0) {
		parts.push(
			section(
				cv.skillsTitle,
				`    <p class="text">${esc(cv.skills.join(", "))}</p>`,
			),
		);
	}

	if (cv.projects.length > 0) {
		parts.push(
			section(
				cv.projectsTitle,
				cv.projects
					.map(
						(project) => `    <article class="entry">
      ${row(
				`<span class="strong">${esc(project.title)}</span>`,
				project.link === null
					? null
					: isWebLink(project.link)
						? `<a href="${esc(project.link)}">${esc(shown(project.link))}</a>`
						: esc(project.link),
			)}${project.text === null ? "" : `\n      <p class="context">${esc(project.text)}</p>`}${bullets(project.bullets)}
    </article>`,
					)
					.join("\n"),
			),
		);
	}

	if (header.languages !== undefined) {
		parts.push(
			section("Languages", `    <p class="text">${esc(header.languages)}</p>`),
		);
	}

	return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(header.name ?? "CV")}</title>
  <style>${STYLES}</style>
</head>
<body>
<div class="page">
  <header class="head">${
		header.name === undefined
			? ""
			: `\n    <h1 class="name">${esc(header.name)}</h1>`
	}${header.role === undefined ? "" : `\n    <p class="role">${esc(header.role)}</p>`}${
		contact.length === 0
			? ""
			: `\n    <ul class="contact">${contact.map((item) => `\n      <li>${item}</li>`).join("")}\n    </ul>`
	}
  </header>
${parts.join("\n")}
</div>
</body>
</html>
`;
}
