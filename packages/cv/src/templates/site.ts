// The first template: the CV page of the site `yurifrl.dev/cv`, ported by
// hand from the Jekyll page `pages/resume/index.html` and `_sass/_cv.scss` of
// the site repository, with the base styles it depends on. One HTML document
// with the stylesheet inlined, no outside file, every value escaped. The
// Jekyll template is not run.

import { type Cv, showPeriod, splitTitle } from "../cv.ts";

const ICONS = {
	location:
		"M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z",
	phone:
		"M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24c1.12.37 2.33.57 3.57.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02l-2.2 2.2z",
	email:
		"M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z",
	linkedin:
		"M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zM8.3 18.3H5.7V9.8h2.6v8.5zM7 8.6a1.5 1.5 0 1 1 0-3.1 1.5 1.5 0 0 1 0 3.1zm11.3 9.7h-2.6v-4.1c0-1 0-2.300-1.400-2.300s-1.600 1.100-1.600 2.200v4.200h-2.600V9.800h2.500v1.200a2.800 2.800 0 0 1 2.500-1.400c2.700 0 3.200 1.800 3.200 4.100v4.600z",
	github:
		"M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.1-1.46-1.1-1.46-.9-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.9 1.52 2.34 1.08 2.91.83.09-.65.35-1.08.63-1.33-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02a9.56 9.56 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2z",
} as const;

// The site's reset, body, link, list and wrapper styles that the CV page
// depends on, then `_cv.scss` as plain CSS (`$br` is 600px). The site loads
// the Inconsolata web font; this page stands alone, so it falls back to the
// system's monospace fonts.
const STYLES = `
html, body, div, span, h1, h2, h3, p, a, ul, li, article, button, footer, header, section {
  margin: 0;
  padding: 0;
  border: 0;
  font-size: 1em;
  font: inherit;
  vertical-align: baseline;
}
a { text-decoration: none; }
article, footer, header, section { display: block; }
body {
  line-height: 1;
  color: #272727;
  background: #FFFFFF;
  font-family: 'Inconsolata', ui-monospace, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace;
  font-size: 100%;
  font-weight: 400;
}
p { font-size: 1em; line-height: 150%; }
a, button { color: #1A0DAB; text-decoration: none; }
a:hover, button:hover {
  color: #1A0DAB;
  padding-bottom: 1px;
  border-bottom: 1px solid #1A0DAB;
}
ul { list-style: none; }
ul li { padding: 5px; padding-left: 10px; }
@media screen and (max-width: 600px) {
  ul li { padding: 10px 0 10px 0; }
}
.wrapper { max-width: 950px; margin: auto; padding: 60px 30px 60px 30px; }
@media screen and (max-width: 600px) {
  .wrapper { padding: 20px; }
}
@media print {
  .wrapper { margin-top: 0px; padding: 0px 0px 0px 0px; }
}

.cv { line-height: 1.3; color: #000; }
.cv p { font-size: 1em; line-height: 1.3; }
.cv a, .cv a:visited, .cv a:hover { color: inherit; }
.cv .cv-header { text-align: center; margin-bottom: 1.5rem; }
.cv .name { font-size: 2.3em; font-weight: 700; line-height: 1.1; margin: 0; }
.cv .role { font-size: 1.45em; font-style: italic; margin: 0.15em 0 0.8em; }
.cv .contact {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.3em 1.6em;
}
.cv .contact li { display: inline-flex; align-items: center; gap: 0.4em; padding: 0; }
.cv .contact svg { width: 1.05em; height: 1.05em; fill: currentColor; flex: none; }
.cv .cv-section { margin: 0 0 1.4rem; }
.cv .section-title {
  font-size: 1.3em;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  border-bottom: 2px solid #000;
  padding-bottom: 0.1em;
  margin: 0 0 0.6rem;
  break-after: avoid;
}
.cv .entry { margin: 0 0 0.9rem; }
.cv .entry-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 1em;
  break-after: avoid;
}
.cv .entry-title { font-size: 1em; font-weight: 700; margin: 0; }
.cv .entry-meta { white-space: nowrap; text-align: right; }
.cv .entry-sub { font-style: italic; break-after: avoid; }
.cv .entry-context { font-size: 0.95em; color: #444; break-after: avoid; }
.cv .bullets { list-style: disc outside; padding-left: 1.1em; margin: 0.15em 0 0; }
.cv .bullets li { display: list-item; padding: 0; margin: 0.15em 0; }
.cv footer { margin-top: 2rem; }
@media screen and (max-width: 600px) {
  .cv .entry-head { display: block; }
  .cv .entry-meta { display: block; text-align: left; white-space: normal; }
}
@media print {
  .cv { max-width: none; font-size: 10.5pt; }
  .cv .no-print { display: none; }
  .cv .cv-section { margin-bottom: 0.9rem; }
  .cv footer { margin-top: 1rem; }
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
 * comma that could add a recipient or a header. Duplicated from the mail
 * package on purpose: packages do not import each other.
 */
const isPlainAddress = (value: string) =>
	/^[^\s@<>,;"()[\]?&=#%/\\]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(
		value,
	);

/** A phone number of digits, spaces, `+`, `-`, dots and parentheses only. */
const isPlainPhone = (value: string) =>
	/^\+?[\d\s().-]{5,}$/.test(value) && /\d{4}/.test(value.replace(/\D/g, ""));

const icon = (name: keyof typeof ICONS) =>
	`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

/** `https://` and `www.` are not shown, as on the site. */
const shown = (link: string) =>
	link.replaceAll("https://", "").replaceAll("www.", "");

const bullets = (items: string[]) =>
	items.length === 0
		? ""
		: `\n      <ul class="bullets">${items.map((item) => `\n        <li>${esc(item)}</li>`).join("")}\n      </ul>`;

const section = (title: string, body: string) =>
	`
  <section class="cv-section">
    <h2 class="section-title">${esc(title)}</h2>
${body}
  </section>`;

/** The site's CV page for a CV: one complete HTML document. */
export function site(cv: Cv): string {
	const { header } = cv;

	const contact: string[] = [];
	if (header.location !== undefined) {
		contact.push(`${icon("location")}\n        ${esc(header.location)}`);
	}
	if (header.phone !== undefined) {
		contact.push(
			`${icon("phone")}\n        ${
				isPlainPhone(header.phone)
					? `<a href="tel:${esc(header.phone.replace(/[\s().-]/g, ""))}">${esc(header.phone)}</a>`
					: esc(header.phone)
			}`,
		);
	}
	if (header.email !== undefined) {
		contact.push(
			`${icon("email")}\n        ${
				isPlainAddress(header.email)
					? `<a href="mailto:${esc(header.email)}?subject=CV%20Contact">${esc(header.email)}</a>`
					: esc(header.email)
			}`,
		);
	}
	for (const line of ["linkedin", "github"] as const) {
		const value = header[line];
		if (value === undefined) continue;
		contact.push(
			`${icon(line)}\n        ${
				isWebLink(value)
					? `<a href="${esc(value)}">${esc(shown(value))}</a>`
					: esc(shown(value))
			}`,
		);
	}

	const parts: string[] = [];
	if (cv.summaries.length > 0) {
		parts.push(
			section(
				"Summary",
				cv.summaries
					.map((paragraph) => `    <p>${esc(paragraph)}</p>`)
					.join("\n"),
			),
		);
	}
	if (cv.skills.length > 0) {
		parts.push(
			section(cv.skillsTitle, `    <p>${esc(cv.skills.join(", "))}</p>`),
		);
	}
	if (header.languages !== undefined) {
		parts.push(section("Languages", `    <p>${esc(header.languages)}</p>`));
	}
	if (cv.experiences.length > 0) {
		parts.push(
			section(
				cv.experienceTitle,
				cv.experiences
					.map((experience) => {
						const { role, company } = splitTitle(experience.title);
						return `    <article class="entry">
      <div class="entry-head">
        <h3 class="entry-title">${esc(role)}</h3>${
					experience.period === null
						? ""
						: `\n        <span class="entry-meta">${esc(showPeriod(experience.period))}</span>`
				}
      </div>${company === null ? "" : `\n      <p class="entry-sub">${esc(company)}</p>`}${
				experience.context === null
					? ""
					: `\n      <p class="entry-context">${esc(experience.context)}</p>`
			}${bullets(experience.bullets)}
    </article>`;
					})
					.join("\n"),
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
      <div class="entry-head">
        <h3 class="entry-title">${esc(project.title)}</h3>${
					project.link === null
						? ""
						: isWebLink(project.link)
							? `\n        <a class="entry-meta" href="${esc(project.link)}">${esc(project.link.replaceAll("https://", ""))}</a>`
							: `\n        <span class="entry-meta">${esc(project.link)}</span>`
				}
      </div>${project.text === null ? "" : `\n      <p>${esc(project.text)}</p>`}${bullets(project.bullets)}
    </article>`,
					)
					.join("\n"),
			),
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
<div class="wrapper">
<div class="cv">
  <header class="cv-header">${
		header.name === undefined
			? ""
			: `\n    <h1 class="name">${esc(header.name)}</h1>`
	}${header.role === undefined ? "" : `\n    <p class="role">${esc(header.role)}</p>`}${
		contact.length === 0
			? ""
			: `\n    <ul class="contact">${contact.map((item) => `\n      <li>\n        ${item}\n      </li>`).join("")}\n    </ul>`
	}
  </header>
${parts.join("\n")}

  <footer>
    <button class="no-print" onclick="window.print()">PDF</button>
  </footer>
</div>
</div>
</body>
</html>
`;
}
