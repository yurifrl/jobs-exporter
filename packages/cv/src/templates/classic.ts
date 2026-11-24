// The second template, `classic`: a one-column serif CV in the style of a
// printed resume. The name is centred, with the role under it and one contact
// line; each section has a small-caps heading over a hairline; an experience
// has the company and the dates in bold on one row, then the role in italic.
// With four or more experiences the oldest ones are folded into a compact
// "Earlier experience" block. One HTML document with the stylesheet inlined,
// system fonts only, no script, no outside file, every value escaped.

import { type Cv, showPeriod, splitTitle } from "../cv.ts";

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
.name { font-size: 2.1em; font-weight: 700; line-height: 1.15; letter-spacing: 0.01em; }
.role { color: #666; font-size: 1.1em; margin-top: 0.1em; }
.contact {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  margin-top: 0.5em;
  font-size: 0.92em;
}
.contact li + li::before { content: "|"; color: #999; margin: 0 0.7em; }
.section { margin-top: 1em; }
.section-title {
  font-size: 1em;
  font-weight: 700;
  font-variant: small-caps;
  letter-spacing: 0.08em;
  border-bottom: 0.5px solid #222;
  padding-bottom: 0.1em;
  margin-bottom: 0.5em;
  break-after: avoid;
}
.sub-title { font-variant: small-caps; letter-spacing: 0.05em; margin: 0.7em 0 0.3em; break-after: avoid; }
.row { display: flex; justify-content: space-between; align-items: baseline; gap: 1em; }
.row .left { text-align: left; }
.row .right { text-align: right; white-space: nowrap; }
.entry { margin-bottom: 0.7em; break-inside: avoid; }
.strong { font-weight: 700; }
.em { font-style: italic; }
.context { margin-top: 0.15em; }
.bullets { margin: 0.25em 0 0 1.4em; text-align: justify; }
.bullets li { display: list-item; list-style: disc outside; margin: 0.12em 0; }
.compact { margin: 0.1em 0; }
.text { text-align: justify; }
.text + .text { margin-top: 0.4em; }
@media screen and (max-width: 600px) {
  .page { padding: 20px; }
  .row { display: block; }
  .row .right { text-align: left; white-space: normal; }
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

const section = (title: string, body: string) =>
	`
  <section class="section">
    <h2 class="section-title">${esc(title)}</h2>
${body}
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
	if (header.phone !== undefined) {
		contact.push(
			isPlainPhone(header.phone)
				? `<a href="tel:${esc(header.phone.replace(/[\s().-]/g, ""))}">${esc(header.phone)}</a>`
				: esc(header.phone),
		);
	}
	if (header.email !== undefined) {
		contact.push(
			isPlainAddress(header.email)
				? `<a href="mailto:${esc(header.email)}?subject=CV%20Contact">${esc(header.email)}</a>`
				: esc(header.email),
		);
	}
	for (const line of ["linkedin", "github"] as const) {
		const value = header[line];
		if (value === undefined) continue;
		contact.push(
			isWebLink(value)
				? `<a href="${esc(value)}">${esc(shown(value))}</a>`
				: esc(shown(value)),
		);
	}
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
		const earlierHtml =
			earlier.length === 0
				? ""
				: `\n    <div class="earlier">
      <h3 class="sub-title">Earlier experience</h3>
${earlier
	.map((experience) => {
		const { role, company } = splitTitle(experience.title);
		const right = [
			company === null ? null : esc(company),
			experience.period === null ? null : esc(showPeriod(experience.period)),
		].filter((part) => part !== null);
		return `      <div class="compact">${row(esc(role), right.length === 0 ? null : right.join(", "))}</div>`;
	})
	.join("\n")}
    </div>`;
		parts.push(section(cv.experienceTitle, `${fullHtml}${earlierHtml}`));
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
