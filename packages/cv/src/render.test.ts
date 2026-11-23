import { describe, expect, it } from "vitest";
import type { Cv } from "./cv.ts";
import { renderHtml, renderText } from "./render.ts";

/** An invented CV that exercises every part of the page. */
const cv: Cv = {
	header: {
		name: "Sam Rivers",
		role: "Platform Engineer",
		location: "Nowhere Land",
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

	it("shows the header: name, role, and the four contact lines with their icons", () => {
		expect(html).toContain('<h1 class="name">Sam Rivers</h1>');
		expect(html).toContain('<p class="role">Platform Engineer</p>');
		expect(html.match(/<svg /g)).toHaveLength(4);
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

describe("the plain text render", () => {
	it("renders the same content as text", () => {
		expect(renderText(cv)).toBe(`Sam Rivers
Platform Engineer

Nowhere Land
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
