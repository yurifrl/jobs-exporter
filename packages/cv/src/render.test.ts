import { describe, expect, it } from "vitest";
import type { Cv } from "./cv.ts";
import { renderHtml, renderText } from "./render.ts";

/** An invented CV that exercises every part of the page. */
const cv: Cv = {
	header: {
		name: "Sam Rivers",
		role: "Platform Engineer",
		location: "Nowhere Land",
		phone: "+1 (555) 010-0199",
		email: "sam@example.com",
		linkedin: "https://www.linkedin.com/in/sam-rivers",
		github: "https://github.com/sam-rivers",
		languages: "English (fluent), Portuguese (native)",
	},
	summaries: ["Builds platforms.", "Second paragraph."],
	skillsTitle: "Skills",
	skills: ["Developer Experience", "Kubernetes", "Go"],
	experienceTitle: "Professional Experience",
	experiences: [
		{
			title: "Staff Platform Engineer - Brightloom",
			period: "11/2022 to Present",
			context: "A made-up maker of lamps.",
			bullets: ["Cut the pipeline from 30 to 6 minutes", "Wrote lamp-ctl"],
		},
		{
			title: "Freelance Developer",
			period: "02/2024 Present",
			context: null,
			bullets: [],
		},
	],
	projectsTitle: "Projects",
	projects: [
		{
			title: "Anvil CLI",
			link: "https://github.com/sam-rivers/anvil",
			text: "A build planner.",
			bullets: ["Parses plans"],
		},
		{ title: "dotfiles", link: null, text: null, bullets: [] },
	],
};

describe("the site template", () => {
	const html = renderHtml(cv);

	it("is one complete document with the stylesheet inlined and no outside file", () => {
		expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
		expect(html).toContain("<style>");
		expect(html).toContain("<title>Sam Rivers</title>");
		expect(html).not.toMatch(/<link\b/);
		expect(html).not.toMatch(/<script\b/);
		expect(html).not.toMatch(/\bsrc=/);
		expect(html).not.toMatch(/https?:\/\/[^"'\s<]*\.(css|js)\b/);
	});

	it("shows the header: name, role, and the five contact lines with their icons", () => {
		expect(html).toContain('<h1 class="name">Sam Rivers</h1>');
		expect(html).toContain('<p class="role">Platform Engineer</p>');
		expect(html.match(/<svg /g)).toHaveLength(5);
		expect(html).toContain('<a href="tel:+15550100199">+1 (555) 010-0199</a>');
		expect(html.indexOf("tel:")).toBeLessThan(html.indexOf("mailto:"));
		expect(html).toContain(
			'<a href="mailto:sam@example.com?subject=CV%20Contact">sam@example.com</a>',
		);
		expect(html).toContain(
			'<a href="https://www.linkedin.com/in/sam-rivers">linkedin.com/in/sam-rivers</a>',
		);
		expect(html).toContain(
			'<a href="https://github.com/sam-rivers">github.com/sam-rivers</a>',
		);
	});

	it("shows the sections in the site's order, with the section titles", () => {
		const titles = [
			...html.matchAll(/<h2 class="section-title">(.*?)<\/h2>/g),
		].map((m) => m[1]);
		expect(titles).toEqual([
			"Summary",
			"Skills",
			"Languages",
			"Professional Experience",
			"Projects",
		]);
		expect(html).toContain("<p>Builds platforms.</p>");
		expect(html).toContain("<p>Second paragraph.</p>");
		expect(html).toContain("<p>Developer Experience, Kubernetes, Go</p>");
		expect(html).toContain("<p>English (fluent), Portuguese (native)</p>");
	});

	it("splits Role - Company, turns ' to ' into an en dash and leaves other periods alone", () => {
		expect(html).toContain(
			'<h3 class="entry-title">Staff Platform Engineer</h3>',
		);
		expect(html).toContain('<p class="entry-sub">Brightloom</p>');
		expect(html).toContain('<span class="entry-meta">11/2022 – Present</span>');
		expect(html).toContain('<span class="entry-meta">02/2024 Present</span>');
		expect(html).toContain('<h3 class="entry-title">Freelance Developer</h3>');
		expect(html.match(/class="entry-sub"/g)).toHaveLength(1);
		expect(html).toContain(
			'<p class="entry-context">A made-up maker of lamps.</p>',
		);
		expect(html).toContain("<li>Cut the pipeline from 30 to 6 minutes</li>");
	});

	it("shows a project's link without https://, and a project without one", () => {
		expect(html).toContain(
			'<a class="entry-meta" href="https://github.com/sam-rivers/anvil">github.com/sam-rivers/anvil</a>',
		);
		expect(html).toContain('<h3 class="entry-title">dotfiles</h3>');
		expect(html).toContain("<p>A build planner.</p>");
	});

	it("has the print button and the print styles", () => {
		expect(html).toContain(
			'<button class="no-print" onclick="window.print()">PDF</button>',
		);
		expect(html).toContain("@media print");
	});

	it("leaves out the sections and lines the CV does not have", () => {
		const bare = renderHtml({
			...cv,
			header: { name: "Sam" },
			summaries: [],
			skills: [],
			experiences: [],
			projects: [],
		});
		expect(bare).not.toContain("<h2");
		expect(bare).not.toContain("<svg");
		expect(bare).not.toContain('class="role"');
		expect(bare).not.toContain('class="contact"');
		const unnamed = renderHtml({ ...cv, header: {} });
		expect(unnamed).toContain("<title>CV</title>");
		expect(unnamed).not.toContain('class="name"');
	});

	it("links the phone only when it is a plain number, else shows it as text", () => {
		for (const phone of ["call me", 'x"><b>1234567', "12"]) {
			const out = renderHtml({ ...cv, header: { ...cv.header, phone } });
			expect(out, phone).not.toContain("tel:");
			expect(out, phone).not.toContain("<b>");
		}
	});

	it("links the email as mailto only when it is one address, else shows it as text", () => {
		for (const email of [
			"a@b.co?bcc=x@y.zz",
			"a@b.co?bcc=x.yz",
			"a@b.co&cc=someone",
			"a@b.co#frag",
			"a@b.co, c@d.co",
			"not an address",
			"sam@localhost",
		]) {
			const html = renderHtml({ ...cv, header: { ...cv.header, email } });
			expect(html, email).not.toContain("mailto:");
			expect(html, email).toContain(email.replace("&", "&amp;"));
		}
		const ok = renderHtml({
			...cv,
			header: { ...cv.header, email: "Sam.O'Neil+cv@mail.example.com" },
		});
		expect(ok).toContain(
			`<a href="mailto:Sam.O&#39;Neil+cv@mail.example.com?subject=CV%20Contact">`,
		);
	});

	it("escapes every value, and makes a link only of an http or https address", () => {
		const evil = renderHtml({
			...cv,
			header: {
				name: "<script>alert(1)</script>",
				email: 'a"><img src=x onerror=1>@example.com',
				linkedin: "javascript:alert(1)",
				github: 'https://example.com/"><b>',
			},
			summaries: ["<b>bold</b> & more"],
			skills: ["<i>x</i>"],
			experiences: [
				{
					title: "<u>Role</u> - Co & Co",
					period: "<p>",
					context: "<p>",
					bullets: ["<img src=x>"],
				},
			],
			projects: [
				{
					title: "<p>",
					link: "javascript:alert(2)",
					text: "'quoted'",
					bullets: [],
				},
			],
		});
		expect(evil).not.toMatch(/<script\b/);
		expect(evil).not.toContain("<img");
		expect(evil).not.toContain("<b>");
		expect(evil).not.toContain('href="javascript:');
		expect(evil).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(evil).toContain("&lt;b&gt;bold&lt;/b&gt; &amp; more");
		expect(evil).toContain("Co &amp; Co");
		expect(evil).toContain("&#39;quoted&#39;");
		expect(evil).toContain("&quot;&gt;&lt;img");
		// The github link only: the email is not an address, so it is text.
		expect(evil.match(/<a /g)).toHaveLength(1);
	});
});

/** The invented CV with `n` experiences, the newest first. */
const withExperiences = (n: number): Cv => ({
	...cv,
	experiences: Array.from({ length: n }, (_, i) => ({
		title: `Role ${i + 1} - Company ${i + 1}`,
		period: `0${(i % 9) + 1}/20${10 + i} to 0${(i % 9) + 1}/20${11 + i}`,
		context: `Context ${i + 1}.`,
		bullets: [`Bullet ${i + 1}`],
	})),
});

describe("the classic template", () => {
	const html = renderHtml(cv, "classic");

	it("is picked by name, and is another document than the site's", () => {
		expect(html).not.toBe(renderHtml(cv));
		expect(html).toContain('class="page"');
		expect(renderHtml(cv, "site")).toBe(renderHtml(cv));
	});

	it("is one complete document: inline stylesheet, system fonts, nothing from outside", () => {
		expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
		expect(html).toContain("<style>");
		expect(html).toContain("<title>Sam Rivers</title>");
		expect(html).toContain("Georgia");
		expect(html).not.toMatch(/<link\b/);
		expect(html).not.toMatch(/<script\b/);
		expect(html).not.toMatch(/<img\b/);
		expect(html).not.toMatch(/\bsrc=/);
		expect(html).not.toMatch(/@import|url\(/);
		expect(html).not.toContain("onclick");
	});

	it("centres the name with the role under it and puts the contacts on one line", () => {
		expect(html).toContain('<h1 class="name">Sam Rivers</h1>');
		expect(html).toContain('<p class="role">Platform Engineer</p>');
		expect(html.match(/<ul class="contact">/g)).toHaveLength(1);
		const items = [
			...html.matchAll(/<ul class="contact">([\s\S]*?)<\/ul>/g),
		][0]?.[1]?.match(/<li>/g);
		expect(items).toHaveLength(5);
		const contact = html.slice(html.indexOf('<ul class="contact">'));
		const order = [
			"tel:",
			"mailto:",
			"linkedin.com/in",
			"github.com/sam",
			"Nowhere Land",
		].map((part) => contact.indexOf(part));
		expect(order).toEqual([...order].sort((a, b) => a - b));
		expect(order.every((at) => at >= 0)).toBe(true);
		expect(html).toContain(
			'<a href="https://www.linkedin.com/in/sam-rivers">linkedin.com/in/sam-rivers</a>',
		);
	});

	it("has the sections: summary, experience, skills, projects, languages", () => {
		const titles = [
			...html.matchAll(/<h2 class="section-title">(.*?)<\/h2>/g),
		].map((m) => m[1]);
		expect(titles).toEqual([
			"Summary",
			"Professional Experience",
			"Skills",
			"Projects",
			"Languages",
		]);
		expect(html).toContain(
			'<p class="text">Developer Experience, Kubernetes, Go</p>',
		);
		expect(html).toContain(
			'<p class="text">English (fluent), Portuguese (native)</p>',
		);
		expect(html).toContain("small-caps");
	});

	it("puts the company and the dates in bold on one row, the role in italic under it", () => {
		expect(html).toContain(
			'<div class="row"><span class="left"><span class="strong">Brightloom</span></span><span class="right"><span class="strong">11/2022 – Present</span></span></div>',
		);
		expect(html).toContain('<p class="em">Staff Platform Engineer</p>');
		expect(html).toContain('<p class="context">A made-up maker of lamps.</p>');
		expect(html).toContain("<li>Cut the pipeline from 30 to 6 minutes</li>");
		// Without a company the role is the bold line, and there is no italic line.
		expect(html).toContain('<span class="strong">Freelance Developer</span>');
		expect(html.match(/class="em"/g)).toHaveLength(1);
	});

	it("shows a project with its link, and one without", () => {
		expect(html).toContain('<span class="strong">Anvil CLI</span>');
		expect(html).toContain(
			'<a href="https://github.com/sam-rivers/anvil">github.com/sam-rivers/anvil</a>',
		);
		expect(html).toContain('<span class="strong">dotfiles</span>');
		expect(html).toContain("<li>Parses plans</li>");
	});

	it("folds the oldest experiences from four on: none under four, two for four or five, three from six", () => {
		const cases: [number, number][] = [
			[1, 0],
			[3, 0],
			[4, 2],
			[5, 2],
			[6, 3],
			[7, 3],
		];
		for (const [n, folded] of cases) {
			const out = renderHtml(withExperiences(n), "classic");
			const experience = out.slice(
				out.indexOf("Professional Experience"),
				out.indexOf("</section>", out.indexOf("Professional Experience")),
			);
			expect(
				experience.match(/<article class="entry">/g) ?? [],
				`${n} experiences`,
			).toHaveLength(n - folded);
			expect(
				out.match(/class="compact earlier-row"/g) ?? [],
				`${n} experiences`,
			).toHaveLength(folded);
			expect(out.includes("Earlier experience")).toBe(folded > 0);
		}
	});

	it("puts the companies of one role title on one row, separated by semicolons", () => {
		const base = withExperiences(5);
		const same: Cv = {
			...base,
			experiences: base.experiences.map((experience, index) =>
				index >= 3
					? { ...experience, title: `Shared Role - Company ${index}` }
					: experience,
			),
		};
		const out = renderHtml(same, "classic");
		expect(out.match(/class="compact earlier-row"/g)).toHaveLength(1);
		expect(out).toContain(
			'<span class="strong">Company 3</span> <span>(04/2013 – 04/2014)</span>; <span class="strong">Company 4</span>',
		);
	});

	it("spreads the contact line with an icon before each contact and the location as plain text", () => {
		const list = html.slice(
			html.indexOf('<ul class="contact">'),
			html.indexOf("</ul>", html.indexOf('<ul class="contact">')),
		);
		expect(list.match(/<svg /g)).toHaveLength(4);
		expect(list).toContain("<li>Nowhere Land</li>");
		expect(list).not.toContain("|");
		expect(html).toContain("justify-content: space-between");
	});

	it("shows the folded ones as role, then company and dates, with no context or bullets", () => {
		const out = renderHtml(withExperiences(5), "classic");
		const from = out.indexOf("sub-title earlier");
		const earlier = out.slice(from, out.indexOf("</section>", from));
		expect(earlier).toContain(
			'<span class="earlier-role">Role 4</span><span class="earlier-where"><span class="strong">Company 4</span> <span>(04/2013 – 04/2014)</span></span>',
		);
		expect(earlier).toContain("Role 5");
		expect(earlier).not.toContain("<li>");
		expect(earlier).not.toContain("Context 4");
		// The newer ones stay in full, in order, before the block.
		const before = out.slice(0, out.indexOf("sub-title earlier"));
		expect(before).toContain("<li>Bullet 1</li>");
		expect(before).toContain("<li>Bullet 3</li>");
		expect(before).not.toContain("Bullet 4");
	});

	it("leaves out the sections and lines the CV does not have, and renders a bare name", () => {
		const bare = renderHtml(
			{
				...cv,
				header: { name: "Sam" },
				summaries: [],
				skills: [],
				experiences: [],
				projects: [],
			},
			"classic",
		);
		expect(bare).toContain('<h1 class="name">Sam</h1>');
		expect(bare).not.toContain("<h2");
		expect(bare).not.toContain('class="role"');
		expect(bare).not.toContain('class="contact"');
		const unnamed = renderHtml({ ...cv, header: {} }, "classic");
		expect(unnamed).toContain("<title>CV</title>");
		expect(unnamed).not.toContain('class="name"');
	});

	it("links phone and email only when they are plain, and escapes every value", () => {
		const evil = renderHtml(
			{
				...cv,
				header: {
					name: "<script>alert(1)</script>",
					phone: "<b>call</b>",
					email: 'a"><img src=x onerror=1>@example.com',
					linkedin: "javascript:alert(1)",
					github: 'https://example.com/"><b>',
				},
				summaries: ["<b>bold</b> & more"],
				skills: ["<i>x</i>"],
				experiences: [
					{
						title: "<u>Role</u> - Co & Co",
						period: "<p>",
						context: "<p>",
						bullets: ["<img src=x>"],
					},
				],
				projects: [
					{
						title: "<p>",
						link: "javascript:alert(2)",
						text: "'quoted'",
						bullets: [],
					},
				],
			},
			"classic",
		);
		expect(evil).not.toMatch(/<script\b/);
		expect(evil).not.toContain("<img");
		expect(evil).not.toContain("<b>");
		expect(evil).not.toContain("<u>");
		expect(evil).not.toContain("tel:");
		expect(evil).not.toContain("mailto:");
		expect(evil).not.toContain('href="javascript:');
		expect(evil).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(evil).toContain("Co &amp; Co");
		expect(evil).toContain("&#39;quoted&#39;");
		// The github link only.
		expect(evil.match(/<a /g)).toHaveLength(1);
	});
});

describe("the plain text render", () => {
	it("renders the same content as text", () => {
		expect(renderText(cv)).toBe(`Sam Rivers
Platform Engineer

Nowhere Land
+1 (555) 010-0199
sam@example.com
linkedin.com/in/sam-rivers
github.com/sam-rivers

SUMMARY
Builds platforms.
Second paragraph.

SKILLS
Developer Experience, Kubernetes, Go

LANGUAGES
English (fluent), Portuguese (native)

PROFESSIONAL EXPERIENCE
Staff Platform Engineer, Brightloom (11/2022 – Present)
A made-up maker of lamps.
- Cut the pipeline from 30 to 6 minutes
- Wrote lamp-ctl

Freelance Developer (02/2024 Present)

PROJECTS
Anvil CLI (https://github.com/sam-rivers/anvil)
A build planner.
- Parses plans

dotfiles
`);
	});

	it("is just a newline for an empty CV, and has no HTML in it", () => {
		const empty: Cv = {
			header: {},
			summaries: [],
			skillsTitle: "Skills",
			skills: [],
			experienceTitle: "Professional Experience",
			experiences: [],
			projectsTitle: "Projects",
			projects: [],
		};
		expect(renderText(empty)).toBe("\n");
		expect(renderText({ ...cv, summaries: ["<b>x</b>"] })).toContain(
			"<b>x</b>",
		);
	});
});
