import { describe, expect, it } from "vitest";
import { toCv } from "./cv.ts";
import { CV_YAML, EXTRAS_YAML } from "./fixtures.ts";
import { importYaml } from "./import.ts";
import {
	CvConflictError,
	CvInputError,
	CvNotFoundError,
	type ItemInput,
	type LibraryItem,
	listItems,
	setItems,
} from "./library.ts";
import type { Author } from "./tables.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import {
	createVersion,
	getVersion,
	listVersions,
	type StoredVersion,
	setPicks,
} from "./versions.ts";
import { exportYaml, parseCvYaml, YamlError } from "./yaml.ts";

const NOW = new Date("2026-11-22T10:00:00Z");
const LATER = new Date("2026-11-22T11:00:00Z");

describe.skipIf(!databaseUrl)("importing a YAML file against Postgres", () => {
	const state = useDatabase();

	const run = (
		text: string,
		options: Parameters<typeof importYaml>[2],
		now = NOW,
	) => importYaml(state.db, text, options, now);
	const mk = async (items: ItemInput[], author: Author = "user") =>
		(await setItems(state.db, items, NOW, author)) as LibraryItem[];
	const titles = (version: StoredVersion | null, kind: string) =>
		version?.items.filter((i) => i.kind === kind).map((i) => i.title ?? i.text);
	const slugsOf = async (id: number) =>
		(await getVersion(state.db, id))?.items.map((i) => i.slug);

	describe("tags", () => {
		const TAGGED = `name: Sam
ids:
  name: header-name
proficiencies:
  items:
    - id: skill-go
      title: Go
      weight: 8
      tags: [Backend, lang]
previous:
  items:
    - id: dev-acme
      title: Dev - Acme
      contents:
        - id: cut-build
          text: Cut the build time
          tags: [sre, "Short Form"]
`;
		const tagsBySlug = async () =>
			Object.fromEntries(
				(await listItems(state.db)).map((i) => [i.slug, i.tags]),
			);

		it("are created with the items, normalised, for the user and for Claude", async () => {
			await run(TAGGED, { name: "Tagged", author: "user" });
			expect(await tagsBySlug()).toMatchObject({
				"skill-go": ["backend", "lang"],
				"cut-build": ["short-form", "sre"],
				"dev-acme": [],
			});
			await run(TAGGED, { name: "Tagged by Claude", author: "claude" });
			expect((await tagsBySlug())["skill-go"]).toEqual(["backend", "lang"]);
		});

		it("are added to an existing item's own, and importing again adds nothing", async () => {
			const [go] = await mk([
				{
					kind: "skill",
					slug: "skill-go",
					title: "Go",
					weight: 8,
					tags: ["old"],
				},
			]);
			const library = await run(TAGGED, { target: "library", author: "user" });
			expect((await tagsBySlug())["skill-go"]).toEqual([
				"backend",
				"lang",
				"old",
			]);
			expect(library.itemsCreated).toBe(3);
			const again = await run(TAGGED, { target: "library", author: "user" });
			expect(again).toMatchObject({ itemsCreated: 0, conflicts: [] });
			expect((await tagsBySlug())["skill-go"]).toEqual([
				"backend",
				"lang",
				"old",
			]);
			expect(go?.id).toBeDefined();
		});

		it("refuse a malformed tag by name, and take v2 as any other tag", async () => {
			await expect(
				run(
					'name: Sam\nproficiencies:\n  items:\n    - title: Go\n      weight: 3\n      tags: ["bad_tag"]\n',
					{ name: "X", author: "user" },
				),
			).rejects.toThrow(/"bad_tag" is not a valid tag/);
			expect(await listItems(state.db)).toEqual([]);
			await run(
				"proficiencies:\n  items:\n    - id: skill-go\n      title: Go\n      weight: 3\n      tags: [v2]\n",
				{ target: "library", author: "user" },
			);
			expect((await tagsBySlug())["skill-go"]).toEqual(["v2"]);
		});

		it("round-trip: the export with ids reads back as the same tags", async () => {
			const { version } = await run(TAGGED, { name: "Tagged", author: "user" });
			const text = exportYaml(version as StoredVersion, { withIds: true });
			expect(text).toContain("tags:");
			await state.client.unsafe(
				"truncate cv_item_tags, cv_picks, cv_versions, cv_items restart identity cascade",
			);
			await run(text, { name: "Again", author: "user" });
			expect(await tagsBySlug()).toMatchObject({
				"skill-go": ["backend", "lang"],
				"cut-build": ["short-form", "sre"],
			});
		});
	});

	describe("as a new CV", () => {
		it("creates the pieces and picks them all in the file's order, with the section settings", async () => {
			const result = await run(CV_YAML, { name: "Main", author: "user" });
			const { version } = result;
			expect(version).toMatchObject({
				name: "Main",
				createdBy: "user",
				fromVersionId: null,
				needsApproval: false,
				skillsTitle: "Skills",
				skillsMinWeight: 3,
				projectsTitle: "Projects",
				experienceTitle: "Professional Experience",
			});
			expect(result).toMatchObject({
				itemsReused: 0,
				conflicts: [],
				sectionTitlesSet: 4,
			});
			expect(result.itemsCreated).toBe(version?.items.length);
			expect(result.picksAdded).toBe(version?.items.length);
			expect(version?.items.every((i) => i.pending === null)).toBe(true);
			expect(version?.items.every((i) => i.contentBy === "user")).toBe(true);

			// Every kind, in file order inside its kind.
			expect(titles(version, "header")).toEqual([
				"role",
				"location",
				"phone",
				"email",
				"linkedin",
				"github",
				"languages",
			]);
			expect(titles(version, "skill")).toEqual([
				"Kubernetes",
				"Go",
				"Developer Experience",
				"Terraform",
				"Perl",
				"Rust",
			]);
			expect(titles(version, "experience")).toEqual([
				"Staff Platform Engineer - Brightloom",
				"Senior Software Engineer - Quillbyte",
				"Software Engineer - Ink & Co",
				"Freelance Developer",
			]);
			expect(titles(version, "project")).toEqual([
				"Anvil CLI",
				"dotfiles",
				"Quill",
			]);

			// Bullets under their experience, in file order.
			const first = version?.items.find((i) => i.kind === "experience");
			const bullets = version?.items.filter((i) => i.parentId === first?.id);
			expect(bullets?.map((b) => b.text)).toEqual([
				"Tech lead of the platform team: set direction, review designs and mentor",
				"Cut the deploy pipeline from 30 minutes to 6 with remote caching",
				'Wrote the "lamp-ctl" CLI used by 120 developers',
			]);

			// What the file says is what the CV shows.
			const cv = toCv(version as StoredVersion);
			expect(cv.header.phone).toBe("+1 555 0100");
			expect(cv.skills).toEqual([
				"Developer Experience",
				"Kubernetes",
				"Go",
				"Terraform",
				"Rust",
			]);
			expect(cv.experiences).toHaveLength(4);
			expect(cv.projects[0]?.bullets).toHaveLength(2);
		});

		it("finds an item by id, else by content, else by title for a piece with no description, and creates the rest", async () => {
			const [go, ownId, freelance, rust] = await mk([
				{ kind: "skill", title: "Go", weight: 9 },
				{ kind: "skill", title: "Golang", weight: 9, slug: "kube-skill" },
				{
					kind: "experience",
					title: "Freelance Developer",
					text: "A context the file does not give.",
				},
				{ kind: "skill", title: "Rust", weight: 3 },
			]);
			const file = `proficiencies:
  items:
    - id: kube-skill
      title: Golang
      weight: 9
    - title: Go
      weight: 9
    - title: Rust
      weight: 3
    - title: Zig
      weight: 4
previous:
  items:
    - title: Freelance Developer
      period: 2009 to 2011
`;
			const before = (await listItems(state.db)).length;
			const result = await run(file, { name: "Main", author: "user" });
			expect(result).toMatchObject({ itemsCreated: 1, itemsReused: 4 });
			expect((await listItems(state.db)).length).toBe(before + 1);
			expect(result.version?.items.map((i) => i.id)).toEqual([
				// Library order within a kind: the order of the file.
				ownId?.id,
				go?.id,
				rust?.id,
				result.version?.items[3]?.id,
				freelance?.id,
			]);
			expect(result.version?.items[3]?.title).toBe("Zig");
		});

		it("picks in the file's order even when the library has the items in another", async () => {
			await mk([
				{ kind: "skill", title: "Rust", weight: 3 },
				{ kind: "skill", title: "Go", weight: 9 },
			]);
			const result = await run(
				"proficiencies:\n  items:\n    - title: Go\n      weight: 9\n    - title: Rust\n      weight: 3\n",
				{ name: "Main", author: "user" },
			);
			expect(titles(result.version, "skill")).toEqual(["Go", "Rust"]);
		});

		it("adds nothing the second time", async () => {
			const first = await run(CV_YAML, { name: "Main", author: "user" });
			const library = (await listItems(state.db)).length;
			const second = await run(CV_YAML, { name: "Again", author: "user" });
			expect(second).toMatchObject({
				itemsCreated: 0,
				itemsReused: first.itemsCreated,
				picksAdded: first.picksAdded,
			});
			expect((await listItems(state.db)).length).toBe(library);
			expect(second.version?.items.map((i) => i.id)).toEqual(
				first.version?.items.map((i) => i.id),
			);
			const names = (await listVersions(state.db)).map((v) => v.name);
			expect(names).toEqual(["Again", "Main"]);
		});

		it("keeps the id, the notes, the highlights and the extra summaries of a file that has them", async () => {
			const result = await run(EXTRAS_YAML, { name: "Extras", author: "user" });
			expect(
				result.version?.items
					.filter((i) => i.kind === "summary")
					.map((i) => [i.title, i.text]),
			).toEqual([
				[
					"Staff Engineer",
					"Staff engineer across product and platform, with an eye on cost.",
				],
			]);
			expect(titles(result.version, "highlight")).toEqual([
				"Developer tooling",
			]);
			const notes = (await listItems(state.db))
				.filter((i) => i.note)
				.map((i) => [i.title ?? i.text, i.note]);
			expect(notes).toContainEqual(["Notes", "Kept for a rainy day"]);
			expect(notes).toContainEqual([
				"Improved things a lot",
				"Declined; too vague",
			]);
		});

		it("skips a piece whose id names an item that says something else, reports it, and imports the rest", async () => {
			const [summary] = await mk([
				{ kind: "summary", text: "The old words.", slug: "main-summary" },
			]);
			const file =
				"content: The new words.\nids:\n  content: main-summary\nproficiencies:\n  items:\n    - title: Go\n      weight: 5\n";
			const result = await run(file, { name: "Main", author: "user" });
			expect(result.conflicts).toEqual([
				{ id: "main-summary", reason: expect.stringContaining("main-summary") },
			]);
			expect(result).toMatchObject({ itemsCreated: 1, picksAdded: 1 });
			expect(result.version?.items.map((i) => i.title)).toEqual(["Go"]);
			const original = (await listItems(state.db)).find(
				(i) => i.id === summary?.id,
			);
			expect(original?.text).toBe("The old words.");
			expect(await listItems(state.db)).toHaveLength(2);
		});

		it("skips the bullets of a skipped experience too", async () => {
			await mk([
				{
					kind: "experience",
					title: "Dev - Acme",
					period: "2020",
					text: "Old context",
					slug: "dev-acme",
				},
			]);
			const result = await run(
				"previous:\n  items:\n    - id: dev-acme\n      title: Dev - Acme\n      context: New context\n      contents:\n        - Did a thing\n",
				{ name: "Main", author: "user" },
			);
			expect(result.conflicts.map((c) => c.id)).toEqual(["dev-acme"]);
			expect(result.version?.items).toEqual([]);
			expect(await listItems(state.db, { kind: "bullet" })).toEqual([]);
		});

		it("is Claude's: the picks are marked with a reason, the CV needs approval, the items are theirs", async () => {
			const result = await run(CV_YAML, {
				name: "Proposal",
				author: "claude",
				fileName: "cv.yml",
			});
			const { version } = result;
			expect(version).toMatchObject({
				createdBy: "claude",
				needsApproval: true,
				pending: version?.items.length,
			});
			expect(
				version?.items.every(
					(i) =>
						i.pending === "added" &&
						i.reason === "Imported from YAML (cv.yml)." &&
						i.contentBy === "claude",
				),
			).toBe(true);
			// The marks are in file order too.
			expect(titles(version, "skill")?.[0]).toBe("Kubernetes");
		});

		it("never changes an existing item's text for Claude: the piece is a conflict", async () => {
			const [summary] = await mk([
				{ kind: "summary", text: "The old words.", slug: "main-summary" },
			]);
			const result = await run(
				"content: Claude's words.\nids:\n  content: main-summary\n",
				{ name: "Proposal", author: "claude" },
			);
			expect(result.conflicts).toHaveLength(1);
			expect(result.version?.items).toEqual([]);
			const original = (await listItems(state.db)).find(
				(i) => i.id === summary?.id,
			);
			expect(original).toMatchObject({
				text: "The old words.",
				contentBy: "user",
			});
		});

		it("is refused without a name, with a taken name, or for bad YAML, and stores nothing", async () => {
			await expect(run(CV_YAML, { author: "user" })).rejects.toThrow(
				CvInputError,
			);
			await expect(run(CV_YAML, { name: " ", author: "user" })).rejects.toThrow(
				/name is required/,
			);
			await expect(
				run("title: [", { name: "Main", author: "user" }),
			).rejects.toThrow(YamlError);
			await createVersion(state.db, { name: "Taken" }, NOW, "user");
			await expect(
				run(CV_YAML, { name: "Taken", author: "user" }),
			).rejects.toThrow(CvConflictError);
			expect(await listItems(state.db)).toEqual([]);
			await expect(
				run(CV_YAML, { name: "X", versionId: 1, author: "user" }),
			).rejects.toThrow(/goes with target version/);
		});
	});

	describe("into a CV", () => {
		const skillsFile = (titles: string[]) =>
			`proficiencies:\n  items:\n${titles.map((t) => `    - title: ${t}\n      weight: 5\n`).join("")}`;

		it("picks what the CV lacks after the piece before it in the file, and unpicks nothing", async () => {
			const [go, java, rust] = await mk([
				{ kind: "skill", title: "Go", weight: 5 },
				{ kind: "skill", title: "Java", weight: 5 },
				{ kind: "skill", title: "Rust", weight: 5 },
			]);
			const cv = await createVersion(
				state.db,
				{ name: "Main", itemIds: [go?.id as number, java?.id as number] },
				NOW,
				"user",
			);
			const result = await run(
				skillsFile(["Go", "Rust"]),
				{ target: "version", versionId: cv.id, author: "user" },
				LATER,
			);
			expect(result).toMatchObject({
				itemsCreated: 0,
				itemsReused: 2,
				picksAdded: 1,
			});
			// After Go as the file says, not after Java (the library's order);
			// Java stays.
			expect(result.version?.items.map((i) => i.id)).toEqual([
				go?.id,
				rust?.id,
				java?.id,
			]);
			expect(result.version?.items.every((i) => i.pending === null)).toBe(true);

			// The same file again changes nothing.
			const again = await run(skillsFile(["Go", "Rust"]), {
				target: "version",
				versionId: cv.id,
				author: "user",
			});
			expect(again).toMatchObject({ itemsCreated: 0, picksAdded: 0 });
		});

		it("creates what the library lacks, bullets under their experience, and sets the section titles the file has", async () => {
			const cv = await createVersion(state.db, { name: "Main" }, NOW, "user");
			const result = await run(CV_YAML, {
				target: "version",
				versionId: cv.id,
				author: "user",
			});
			expect(result.itemsCreated).toBe(result.picksAdded);
			expect(result.version?.skillsMinWeight).toBe(3);
			expect(result.sectionTitlesSet).toBe(1);
			const first = result.version?.items.find((i) => i.kind === "experience");
			expect(
				result.version?.items.filter((i) => i.parentId === first?.id),
			).toHaveLength(3);
			expect(titles(result.version, "skill")).toHaveLength(6);
		});

		it("skips a piece whose id says something else, unpicks nothing, and picks what the CV lacks", async () => {
			const [summary] = await mk([
				{ kind: "summary", text: "The old words.", slug: "main-summary" },
			]);
			const cv = await createVersion(
				state.db,
				{ name: "Main", itemIds: [summary?.id as number] },
				NOW,
				"user",
			);
			const file =
				"content: new words.\nids:\n  content: main-summary\nproficiencies:\n  items:\n    - id: skill-go\n      title: Go\n      weight: 5\n";
			const result = await run(file, {
				target: "version",
				versionId: cv.id,
				author: "user",
			});
			expect(result).toMatchObject({
				itemsCreated: 1,
				picksAdded: 1,
				conflicts: [{ id: "main-summary" }],
			});
			expect(
				result.version?.items.map((i) => [
					i.slug,
					i.text ?? i.title,
					i.pending,
				]),
			).toEqual([
				["main-summary", "The old words.", null],
				["skill-go", "Go", null],
			]);
			expect(result.version?.needsApproval).toBe(false);
			const again = await run(file, {
				target: "version",
				versionId: cv.id,
				author: "user",
			});
			expect(again).toMatchObject({
				itemsCreated: 0,
				picksAdded: 0,
				conflicts: [{ id: "main-summary" }],
			});
			expect(await slugsOf(cv.id)).toEqual(["main-summary", "skill-go"]);
		});

		it("is marked for Claude: the picks it adds are added, a conflict leaves the old text and the pick", async () => {
			const [summary] = await mk([
				{ kind: "summary", text: "The old words.", slug: "main-summary" },
				{ kind: "skill", title: "Go", weight: 5 },
			]);
			const cv = await createVersion(
				state.db,
				{ name: "Main", itemIds: [summary?.id as number] },
				NOW,
				"user",
			);
			const file = `content: new words.
ids:
  content: main-summary
proficiencies:
  items:
    - title: Go
      weight: 5
`;
			const result = await run(file, {
				target: "version",
				versionId: cv.id,
				author: "claude",
				fileName: "cv.yml",
			});
			expect(result.version?.needsApproval).toBe(true);
			expect(result.conflicts).toHaveLength(1);
			expect(
				result.version?.items.map((i) => [i.slug, i.pending, i.reason]),
			).toEqual([
				["main-summary", null, null],
				[expect.any(String), "added", "Imported from YAML (cv.yml)."],
			]);
			expect(
				(await listItems(state.db)).find((i) => i.id === summary?.id),
			).toMatchObject({ text: "The old words.", contentBy: "user" });
			const again = await run(file, {
				target: "version",
				versionId: cv.id,
				author: "claude",
			});
			expect(again).toMatchObject({ itemsCreated: 0, picksAdded: 0 });
		});

		it("is refused without a CV, for a CV that does not exist, or for bad YAML", async () => {
			await expect(
				run(CV_YAML, { target: "version", author: "user" }),
			).rejects.toThrow(/needs versionId/);
			await expect(
				run(CV_YAML, { target: "version", versionId: 999, author: "user" }),
			).rejects.toThrow(CvNotFoundError);
			const cv = await createVersion(state.db, { name: "Main" }, NOW, "user");
			await expect(
				run("hello: world", {
					target: "version",
					versionId: cv.id,
					author: "user",
				}),
			).rejects.toThrow(YamlError);
			expect(await slugsOf(cv.id)).toEqual([]);
		});
	});

	describe("into the library only", () => {
		it("adds the pieces and no CV, and nothing the second time", async () => {
			const result = await run(CV_YAML, { target: "library", author: "user" });
			expect(result.version).toBeNull();
			expect(result).toMatchObject({
				itemsReused: 0,
				picksAdded: 0,
				sectionTitlesSet: 0,
			});
			const library = await listItems(state.db);
			expect(library).toHaveLength(result.itemsCreated);
			expect(library.every((i) => i.usedIn.length === 0)).toBe(true);
			expect(await listVersions(state.db)).toEqual([]);

			const again = await run(CV_YAML, { target: "library", author: "user" });
			expect(again).toMatchObject({
				itemsCreated: 0,
				itemsReused: result.itemsCreated,
			});
			expect(await listItems(state.db)).toHaveLength(library.length);
		});

		it("makes Claude's items Claude's, and reports an item that exists with other text as a conflict", async () => {
			await mk([{ kind: "summary", text: "Mine.", slug: "main-summary" }]);
			const result = await run(
				"content: Claude's take.\nids:\n  content: main-summary\nproficiencies:\n  items:\n    - title: Go\n      weight: 5\n",
				{ target: "library", author: "claude" },
			);
			expect(result).toMatchObject({
				itemsCreated: 1,
				conflicts: [{ id: "main-summary" }],
			});
			const library = await listItems(state.db);
			expect(library.find((i) => i.slug === "main-summary")).toMatchObject({
				text: "Mine.",
				contentBy: "user",
			});
			expect(library.find((i) => i.title === "Go")?.contentBy).toBe("claude");
			const byUser = await run(
				"content: Alex's take.\nids:\n  content: main-summary\n",
				{ target: "library", author: "user" },
			);
			expect(byUser.conflicts).toHaveLength(1);
			expect(
				(await listItems(state.db)).find((i) => i.slug === "main-summary")
					?.text,
			).toBe("Mine.");
		});

		it("is refused with a versionId", async () => {
			await expect(
				run(CV_YAML, { target: "library", versionId: 1, author: "user" }),
			).rejects.toThrow(/goes with target version/);
		});
	});

	describe("and exporting", () => {
		it("writes the same file for the same content", async () => {
			const first = await run(CV_YAML, { name: "A", author: "user" });
			const text = exportYaml(first.version as StoredVersion);
			expect(parseCvYaml(text)).toEqual(parseCvYaml(CV_YAML));

			const second = await run(text, { name: "B", author: "user" });
			expect(second.itemsCreated).toBe(0);
			expect(exportYaml(second.version as StoredVersion)).toBe(text);

			// With ids it reads back as the same items.
			const withIds = exportYaml(first.version as StoredVersion, {
				withIds: true,
			});
			const third = await run(withIds, { name: "C", author: "user" });
			expect(third).toMatchObject({ itemsCreated: 0, conflicts: [] });
			expect(third.version?.items.map((i) => i.id)).toEqual(
				first.version?.items.map((i) => i.id),
			);
			expect(
				exportYaml(third.version as StoredVersion, { withIds: true }),
			).toBe(withIds);
		});

		it("round-trips a CV with a pending removal by leaving it out", async () => {
			const first = await run(CV_YAML, { name: "A", author: "user" });
			const go = first.version?.items.find((i) => i.title === "Go");
			await setPicks(
				state.db,
				first.version?.id as number,
				{ remove: [go?.id as number], reason: "x" },
				LATER,
				"claude",
			);
			const text = exportYaml(
				(await getVersion(
					state.db,
					first.version?.id as number,
				)) as StoredVersion,
			);
			expect(parseCvYaml(text).skills.map((s) => s.title)).not.toContain("Go");
		});
	});
});
