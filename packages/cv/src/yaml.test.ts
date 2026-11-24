import { describe, expect, it } from "vitest";
import { CV_YAML, EXTRAS_YAML } from "./fixtures.ts";
import { exportYaml, parseCvYaml, YamlError, type YamlSource } from "./yaml.ts";

describe("reading the file", () => {
	const file = parseCvYaml(CV_YAML);

	it("reads the header, the summary and the section settings", () => {
		expect(file.header).toEqual([
			{ line: "role", text: "Platform Engineer" },
			{ line: "location", text: "Nowhere Land" },
			{ line: "phone", text: "+1 555 0100" },
			{ line: "email", text: "sam@example.com" },
			{ line: "linkedin", text: "https://www.linkedin.com/in/sam-rivers" },
			{ line: "github", text: "https://github.com/sam-rivers" },
			{ line: "languages", text: "English (fluent), Portuguese (native)" },
		]);
		expect(file.summary).toMatch(/^Platform engineer with ten years/);
		expect(file).toMatchObject({
			skillsTitle: "Skills",
			skillsMinWeight: 3,
			projectsTitle: "Projects",
			experienceTitle: "Professional Experience",
		});
	});

	it("reads skills, projects and experiences in file order", () => {
		expect(file.skills.map((s) => [s.title, s.weight])).toEqual([
			["Kubernetes", 9],
			["Go", 9],
			["Developer Experience", 10],
			["Terraform", 5],
			["Perl", 2],
			["Rust", 3],
		]);
		expect(file.projects).toEqual([
			{
				title: "Anvil CLI",
				link: "https://github.com/sam-rivers/anvil",
				text: "A command line tool that forges build plans.",
				bullets: [
					{ text: "Parses a plan file: YAML in, a task graph out" },
					{ text: "Runs tasks in parallel with a shared cache" },
				],
			},
			{
				title: "dotfiles",
				link: null,
				text: "My shell setup, kept in a repo.",
				bullets: [],
			},
			{
				title: "Quill",
				link: "https://example.com/quill",
				text: null,
				bullets: [{ text: "Tiny text editor for the terminal" }],
			},
		]);
		expect(file.experiences.map((e) => [e.title, e.period])).toEqual([
			["Staff Platform Engineer - Brightloom", "02/2024 Present"],
			["Senior Software Engineer - Quillbyte", "11/2020 to 02/2024"],
			["Software Engineer - Ink & Co", "2011 to 02/2017"],
			["Freelance Developer", "2009 to 2011"],
		]);
		expect(file.experiences[0]?.bullets).toEqual([
			{
				text: "Tech lead of the platform team: set direction, review designs and mentor",
			},
			{
				text: "Cut the deploy pipeline from 30 minutes to 6 with remote caching",
			},
			{ text: 'Wrote the "lamp-ctl" CLI used by 120 developers' },
		]);
		expect(file.experiences[2]?.context).toBeNull();
	});

	it("reads an id on every kind of piece, and on a bullet written as a mapping", () => {
		const parsed = parseCvYaml(`name: Sam
content: One.
ids:
  name: sam-name
  content: sam-summary
proficiencies:
  items:
    - id: go-skill
      title: Go
      weight: 8
projects:
  items:
    - id: anvil-cli
      title: Anvil
      contents:
        - id: anvil-parser
          text: Parses plans
        - Plain bullet
previous:
  items:
    - id: dev-acme
      title: Dev - Acme
      contents:
        - id: shipped-it
          text: Shipped it
`);
		expect(parsed.header).toEqual([
			{ line: "name", text: "Sam", id: "sam-name" },
		]);
		expect(parsed.summaryId).toBe("sam-summary");
		expect(parsed.skills[0]?.id).toBe("go-skill");
		expect(parsed.projects[0]).toMatchObject({
			id: "anvil-cli",
			bullets: [
				{ id: "anvil-parser", text: "Parses plans" },
				{ text: "Plain bullet" },
			],
		});
		expect(parsed.experiences[0]).toMatchObject({
			id: "dev-acme",
			bullets: [{ id: "shipped-it", text: "Shipped it" }],
		});
	});

	it("reads an id and a note on summaries, highlights, notes and bullets", () => {
		const parsed = parseCvYaml(`summaries:
  - id: short-summary
    content: Short.
    note: For a startup
highlights:
  - id: big-win
    title: Big win
    content: Won.
projects:
  items:
    - title: Tool
      note: Side project
      contents:
        - id: tool-one
          text: One
          note: Say more
previous:
  items:
    - title: Dev
      note: Check the dates
      contents:
        - text: Two
          note: Cut it
        - Three
`);
		expect(parsed.summaries).toEqual([
			{
				id: "short-summary",
				title: null,
				text: "Short.",
				note: "For a startup",
			},
		]);
		expect(parsed.highlights).toEqual([
			{ id: "big-win", title: "Big win", text: "Won." },
		]);
		expect(parsed.projects[0]).toMatchObject({
			note: "Side project",
			bullets: [{ id: "tool-one", text: "One", note: "Say more" }],
		});
		expect(parsed.experiences[0]).toMatchObject({
			note: "Check the dates",
			bullets: [{ text: "Two", note: "Cut it" }, { text: "Three" }],
		});
		// No summaries, highlights or notes: nothing of the kind.
		const plain = parseCvYaml(CV_YAML);
		expect(plain.summaries).toEqual([]);
		expect(plain.highlights).toEqual([]);
	});

	it("takes a number as text, and reads a name", () => {
		const parsed = parseCvYaml(
			"name: Sam Rivers\nprevious:\n  items:\n    - title: Dev\n      period: 2020\n",
		);
		expect(parsed).toMatchObject({
			header: [{ line: "name", text: "Sam Rivers" }],
			experiences: [{ title: "Dev", period: "2020" }],
		});
	});
});

describe("reading the extras", () => {
	const file = parseCvYaml(EXTRAS_YAML);

	it("reads summaries, highlights, projects with a description and no bullets, and bullets with notes", () => {
		expect(file.summary).toBeNull();
		expect(file.summaries).toEqual([
			{
				title: "Staff Engineer",
				text: "Staff engineer across product and platform, with an eye on cost.",
			},
		]);
		expect(file.highlights).toEqual([
			{
				title: "Developer tooling",
				text: "Open-source author of Anvil CLI, a build planner.",
			},
		]);
		expect(file.experiences.map((e) => [e.title, e.bullets.length])).toEqual([
			["Staff Platform Engineer - Brightloom", 2],
			["Senior Software Engineer - Quillbyte", 1],
			["Intern - Nowhere Labs", 1],
			["Declined drafts", 2],
		]);
		expect(file.projects.map((p) => [p.title, p.text, p.note])).toEqual([
			["Tiny Forge", "A toy build system.", undefined],
			["Notes", "Private notes tooling.", "Kept for a rainy day"],
		]);
		expect(file.experiences[3]?.bullets).toEqual([
			{
				text: "Led a security audit with a big consultancy",
				note: "Removed: not backed by notes",
			},
			{ text: "Improved things a lot", note: "Declined; too vague" },
		]);
	});
});

describe("refusing a file", () => {
	const bad: [string, string][] = [
		["title: [", "not valid YAML"],
		["- a\n- b\n", "mapping at the top level"],
		["hello: world\n", "file.hello: unknown key"],
		// The keys of the old archive file are not part of the format.
		["title: x\nbullets: []\n", "file.bullets: unknown key"],
		["main_items:\n  - title: A\n", "file.main_items: unknown key"],
		["declined_drafts: []\n", "file.declined_drafts: unknown key"],
		["title: x\nproficiences: {}\n", "file.proficiences: unknown key"],
		[
			"proficiencies:\n  items:\n    - title: Go\n      weight: high\n",
			"proficiencies.items[0].weight: expected a whole number",
		],
		[
			"proficiencies:\n  items:\n    - title: Go\n      wieght: 3\n",
			"proficiencies.items[0].wieght: unknown key",
		],
		[
			"previous:\n  items:\n    - period: 2020\n",
			"previous.items[0].title: expected text",
		],
		[
			"previous:\n  items:\n    - title: A\n      contents: nope\n",
			"previous.items[0].contents: expected a list",
		],
		["projects:\n  items:\n    - link: x\n", "projects.items[0].title"],
		["summaries:\n  - title: A\n", "summaries[0].content: expected text"],
		["highlights:\n  - content: A\n", "highlights[0].title: expected text"],
		[
			"previous:\n  items:\n    - title: A\n      contents:\n        - text: B\n          why: x\n",
			"contents[0].why: unknown key",
		],
		["title: a\ntitle: b\n", "not valid YAML"],
	];
	for (const [source, message] of bad) {
		it(`refuses ${JSON.stringify(source.slice(0, 30))}`, () => {
			expect(() => parseCvYaml(source)).toThrow(message);
			expect(() => parseCvYaml(source)).toThrow(YamlError);
		});
	}
});

describe("tags", () => {
	const withTags = `name: Sam
content: One.
ids:
  name: header-name
  content: summary-one
tags:
  name: [Identity]
  content: [intro, "Short Form"]
proficiencies:
  items:
    - id: skill-go
      title: Go
      weight: 8
      tags: [backend]
previous:
  items:
    - id: dev-acme
      title: Dev - Acme
      tags: [leadership]
      contents:
        - id: cut-build
          text: Cut the build time
          tags: [sre, "perf"]
        - plain bullet
projects:
  items:
    - id: tool
      title: Tool
      tags: [oss]
highlights:
  - id: win
    title: A win
    tags: [award]
`;

	it("are read on every kind of piece, a bullet written as a mapping included", () => {
		const file = parseCvYaml(withTags);
		expect(file.header[0]).toMatchObject({ line: "name", tags: ["Identity"] });
		expect(file.summaryTags).toEqual(["intro", "Short Form"]);
		expect(file.skills[0]?.tags).toEqual(["backend"]);
		expect(file.experiences[0]?.tags).toEqual(["leadership"]);
		expect(file.experiences[0]?.bullets[0]?.tags).toEqual(["sre", "perf"]);
		expect(file.experiences[0]?.bullets[1]?.tags).toBeUndefined();
		expect(file.projects[0]?.tags).toEqual(["oss"]);
		expect(file.highlights[0]?.tags).toEqual(["award"]);
	});

	it("are refused when they are not a list of texts", () => {
		expect(() => parseCvYaml("name: Sam\ntags:\n  bogus: [a]\n")).toThrow(
			YamlError,
		);
		expect(() =>
			parseCvYaml(
				"previous:\n  items:\n    - title: A - B\n      tags: oops\n",
			),
		).toThrow(YamlError);
	});
});

describe("writing the file", () => {
	const settings = {
		skillsTitle: "Skills",
		skillsMinWeight: 2,
		projectsTitle: "Projects",
		experienceTitle: "Experience",
	};
	type Item = YamlSource["items"][number];
	let next = 0;
	const item = (kind: Item["kind"], fields: Partial<Item> = {}): Item => ({
		id: ++next,
		slug: `${kind}-${next}`,
		parentId: null,
		kind,
		title: null,
		text: null,
		link: null,
		period: null,
		weight: null,
		note: null,
		pending: null,
		...fields,
	});
	const source = (items: Item[]): YamlSource => ({ ...settings, items });

	it("writes what the CV has and leaves out what it does not", () => {
		const job = item("experience", {
			title: "Dev - Acme",
			period: "2020 to now",
			text: "Context",
		});
		const items = [
			item("header", { title: "name", text: "Sam" }),
			item("header", { title: "role", text: "Engineer" }),
			item("header", { title: "phone", text: "+1 555 0100" }),
			item("summary", { text: "One." }),
			item("summary", { text: "Two." }),
			item("skill", { title: "Go", weight: 8 }),
			job,
			item("bullet", { parentId: job.id, text: "Did a thing" }),
			item("project", { title: "Tool" }),
		];
		expect(exportYaml(source(items))).toBe(`name: Sam
title: Engineer
phone: +1 555 0100
content: |-
  One.

  Two.
proficiencies:
  title: Skills
  min_weight: 2
  items:
    - title: Go
      weight: 8
projects:
  title: Projects
  items:
    - title: Tool
previous:
  title: Experience
  items:
    - title: Dev - Acme
      period: 2020 to now
      context: Context
      contents:
        - Did a thing
`);
	});

	it("reads a phone back", () => {
		const text = exportYaml(
			source([item("header", { title: "phone", text: "+1 555 0100" })]),
		);
		expect(parseCvYaml(text).header).toEqual([
			{ line: "phone", text: "+1 555 0100" },
		]);
	});

	it("leaves out what Claude proposes to remove, and keeps what it added", () => {
		const job = item("experience", { title: "Dev - Acme" });
		const items = [
			item("summary", { text: "Kept." }),
			item("summary", { text: "Proposed away.", pending: "removed" }),
			item("summary", { text: "Proposed in.", pending: "added" }),
			item("skill", { title: "Go", weight: 8, pending: "removed" }),
			job,
			item("bullet", { parentId: job.id, text: "Gone", pending: "removed" }),
			item("bullet", { parentId: job.id, text: "Here" }),
		];
		const text = exportYaml(source(items));
		expect(text).toContain("Kept.");
		expect(text).toContain("Proposed in.");
		expect(text).not.toContain("Proposed away.");
		expect(text).not.toContain("Go");
		expect(text).not.toContain("Gone");
		expect(text).toContain("Here");
	});

	it("writes an id on each entry when asked, and the plain file otherwise", () => {
		const job = item("experience", { slug: "dev-acme", title: "Dev - Acme" });
		const items = [
			item("header", { slug: "sam-name", title: "name", text: "Sam" }),
			item("header", { slug: "sam-role", title: "role", text: "Engineer" }),
			item("summary", { slug: "sam-summary", text: "One." }),
			item("skill", { slug: "go-skill", title: "Go", weight: 8 }),
			job,
			item("bullet", {
				slug: "did-thing",
				parentId: job.id,
				text: "Did a thing",
			}),
		];
		const withIds = exportYaml(source(items), { withIds: true });
		expect(withIds).toBe(`name: Sam
title: Engineer
content: One.
ids:
  name: sam-name
  title: sam-role
  content: sam-summary
proficiencies:
  title: Skills
  min_weight: 2
  items:
    - id: go-skill
      title: Go
      weight: 8
previous:
  title: Experience
  items:
    - id: dev-acme
      title: Dev - Acme
      contents:
        - id: did-thing
          text: Did a thing
`);
		expect(exportYaml(source(items))).not.toContain("id:");
		// What was written reads back, ids included.
		const parsed = parseCvYaml(withIds);
		expect(parsed.experiences[0]?.bullets).toEqual([
			{ id: "did-thing", text: "Did a thing" },
		]);
	});

	it("writes the summaries after the first, highlights and notes only with ids", () => {
		const job = item("experience", {
			slug: "dev-acme",
			title: "Dev - Acme",
			note: "Check the dates",
		});
		const items = [
			item("summary", { slug: "main-summary", text: "One." }),
			item("summary", { slug: "second-summary", title: "Short", text: "Two." }),
			item("highlight", { slug: "big-win", title: "Big win", text: "Won." }),
			job,
			item("bullet", {
				slug: "did-thing",
				parentId: job.id,
				text: "Did a thing",
				note: "Say more",
			}),
			item("bullet", { slug: "plain", parentId: job.id, text: "Plain" }),
		];
		expect(exportYaml(source(items))).toBe(`content: |-
  One.

  Two.
previous:
  title: Experience
  items:
    - title: Dev - Acme
      contents:
        - Did a thing
        - Plain
`);
		expect(exportYaml(source(items), { withIds: true })).toBe(`content: One.
summaries:
  - id: second-summary
    title: Short
    content: Two.
ids:
  content: main-summary
previous:
  title: Experience
  items:
    - id: dev-acme
      title: Dev - Acme
      note: Check the dates
      contents:
        - id: did-thing
          text: Did a thing
          note: Say more
        - id: plain
          text: Plain
highlights:
  - id: big-win
    title: Big win
    content: Won.
`);
		// A CV with none of these writes no such keys with ids.
		const bare = source([
			item("summary", { slug: "sam-summary", text: "One." }),
			item("skill", { slug: "go-skill", title: "Go", weight: 8 }),
		]);
		const withIds = exportYaml(bare, { withIds: true });
		expect(withIds).not.toContain("summaries:");
		expect(withIds).not.toContain("highlights:");
		expect(withIds).not.toContain("note:");
	});

	it("writes an empty CV as nothing", () => {
		expect(exportYaml(source([]))).toBe("{}\n");
	});
});
