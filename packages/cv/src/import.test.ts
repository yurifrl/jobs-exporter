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
	const mk = async (items: ItemInput[], author: Author = "yuri") =>
		(await setItems(state.db, items, NOW, author)) as LibraryItem[];
	const titles = (version: StoredVersion | null, kind: string) =>
		version?.items.filter((i) => i.kind === kind).map((i) => i.title ?? i.text);
	const slugsOf = async (id: number) =>
		(await getVersion(state.db, id))?.items.map((i) => i.slug);

	describe("as a new CV", () => {
		it("creates the pieces and picks them all in the file's order, with the section settings", async () => {
			const result = await run(CV_YAML, { name: "Main", author: "yuri" });
			const { version } = result;
			expect(version).toMatchObject({
				name: "Main",
				createdBy: "yuri",
				fromVersionId: null,
				needsApproval: false,
				skillsTitle: "Skills",
				skillsMinWeight: 3,
				projectsTitle: "Projects",
				experienceTitle: "Professional Experience",
			});
			expect(result).toMatchObject({
				itemsReused: 0,
				versionsMade: 0,
				picksSwapped: 0,
				sectionTitlesSet: 4,
			});
			expect(result.itemsCreated).toBe(version?.items.length);
			expect(result.picksAdded).toBe(version?.items.length);
			expect(version?.items.every((i) => i.pending === null)).toBe(true);
			expect(version?.items.every((i) => i.contentBy === "yuri")).toBe(true);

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
			const result = await run(file, { name: "Main", author: "yuri" });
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
				{ name: "Main", author: "yuri" },
			);
			expect(titles(result.version, "skill")).toEqual(["Go", "Rust"]);
		});

		it("adds nothing the second time", async () => {
			const first = await run(CV_YAML, { name: "Main", author: "yuri" });
			const library = (await listItems(state.db)).length;
			const second = await run(CV_YAML, { name: "Again", author: "yuri" });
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
			const result = await run(EXTRAS_YAML, { name: "Extras", author: "yuri" });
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

		it("makes a new wording of an item whose id says something else, and picks it", async () => {
			const [summary] = await mk([
				{ kind: "summary", text: "The old words.", slug: "main-summary" },
			]);
			const result = await run(
				"content: The new words.\nids:\n  content: main-summary\n",
				{ name: "Main", author: "yuri" },
			);
			expect(result).toMatchObject({ itemsCreated: 1, versionsMade: 1 });
			expect(result.version?.items).toHaveLength(1);
			expect(result.version?.items[0]).toMatchObject({
				slug: "main-summary-v2",
				text: "The new words.",
				versionOf: { id: summary?.id, slug: "main-summary" },
			});
			const original = (await listItems(state.db)).find(
				(i) => i.id === summary?.id,
			);
			expect(original?.text).toBe("The old words.");
		});

		it("is Claude's: the picks are marked with a reason, the CV needs approval, the items are his", async () => {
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

		it("never changes an existing item's text for Claude: it makes a new version", async () => {
			const [summary] = await mk([
				{ kind: "summary", text: "The old words.", slug: "main-summary" },
			]);
			const result = await run(
				"content: Claude's words.\nids:\n  content: main-summary\n",
				{ name: "Proposal", author: "claude" },
			);
			expect(result.version?.items[0]).toMatchObject({
				slug: "main-summary-v2",
				contentBy: "claude",
				pending: "added",
			});
			const original = (await listItems(state.db)).find(
				(i) => i.id === summary?.id,
			);
			expect(original).toMatchObject({
				text: "The old words.",
				contentBy: "yuri",
			});
		});

		it("is refused without a name, with a taken name, or for bad YAML, and stores nothing", async () => {
			await expect(run(CV_YAML, { author: "yuri" })).rejects.toThrow(
				CvInputError,
			);
			await expect(run(CV_YAML, { name: " ", author: "yuri" })).rejects.toThrow(
				/name is required/,
			);
			await expect(
				run("title: [", { name: "Main", author: "yuri" }),
			).rejects.toThrow(YamlError);
			await createVersion(state.db, { name: "Taken" }, NOW, "yuri");
			await expect(
				run(CV_YAML, { name: "Taken", author: "yuri" }),
			).rejects.toThrow(CvConflictError);
			expect(await listItems(state.db)).toEqual([]);
			await expect(
				run(CV_YAML, { name: "X", versionId: 1, author: "yuri" }),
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
				"yuri",
			);
			const result = await run(
				skillsFile(["Go", "Rust"]),
				{ target: "version", versionId: cv.id, author: "yuri" },
				LATER,
			);
			expect(result).toMatchObject({
				itemsCreated: 0,
				itemsReused: 2,
				picksAdded: 1,
				picksSwapped: 0,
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
				author: "yuri",
			});
			expect(again).toMatchObject({ itemsCreated: 0, picksAdded: 0 });
		});

		it("creates what the library lacks, bullets under their experience, and sets the section titles the file has", async () => {
			const cv = await createVersion(state.db, { name: "Main" }, NOW, "yuri");
			const result = await run(CV_YAML, {
				target: "version",
				versionId: cv.id,
				author: "yuri",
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

		it("makes a new wording and swaps the pick, for Yuri without marks", async () => {
			const [summary] = await mk([
				{ kind: "summary", text: "The old words.", slug: "main-summary" },
			]);
			const cv = await createVersion(
				state.db,
				{ name: "Main", itemIds: [summary?.id as number] },
				NOW,
				"yuri",
			);
			const file = "content: The new words.\nids:\n  content: main-summary\n";
			const result = await run(file, {
				target: "version",
				versionId: cv.id,
				author: "yuri",
			});
			expect(result).toMatchObject({
				itemsCreated: 1,
				versionsMade: 1,
				picksSwapped: 1,
				picksAdded: 0,
			});
			expect(
				result.version?.items.map((i) => [i.slug, i.text, i.pending]),
			).toEqual([["main-summary-v2", "The new words.", null]]);
			expect(result.version?.needsApproval).toBe(false);
			expect(
				(await listItems(state.db)).find((i) => i.id === summary?.id)?.text,
			).toBe("The old words.");

			// The same file again: no second version, nothing changes.
			const again = await run(file, {
				target: "version",
				versionId: cv.id,
				author: "yuri",
			});
			expect(again).toMatchObject({
				itemsCreated: 0,
				versionsMade: 0,
				picksSwapped: 0,
				picksAdded: 0,
			});
			expect(await slugsOf(cv.id)).toEqual(["main-summary-v2"]);
		});

		it("is marked for Claude: the old pick removed, the new one added, the old text untouched", async () => {
			const [summary] = await mk([
				{ kind: "summary", text: "The old words.", slug: "main-summary" },
				{ kind: "skill", title: "Go", weight: 5 },
			]);
			const cv = await createVersion(
				state.db,
				{ name: "Main", itemIds: [summary?.id as number] },
				NOW,
				"yuri",
			);
			const file = `content: The new words.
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
			expect(
				result.version?.items.map((i) => [i.slug, i.pending, i.reason]),
			).toEqual([
				["main-summary", "removed", "Imported from YAML (cv.yml)."],
				["main-summary-v2", "added", "Imported from YAML (cv.yml)."],
				[expect.any(String), "added", "Imported from YAML (cv.yml)."],
			]);
			expect(
				(await listItems(state.db)).find((i) => i.id === summary?.id),
			).toMatchObject({ text: "The old words.", contentBy: "yuri" });

			// Again: nothing new.
			const again = await run(file, {
				target: "version",
				versionId: cv.id,
				author: "claude",
			});
			expect(again).toMatchObject({
				itemsCreated: 0,
				versionsMade: 0,
				picksSwapped: 0,
				picksAdded: 0,
			});
		});

		it("is refused without a CV, for a CV that does not exist, or for bad YAML", async () => {
			await expect(
				run(CV_YAML, { target: "version", author: "yuri" }),
			).rejects.toThrow(/needs versionId/);
			await expect(
				run(CV_YAML, { target: "version", versionId: 999, author: "yuri" }),
			).rejects.toThrow(CvNotFoundError);
			const cv = await createVersion(state.db, { name: "Main" }, NOW, "yuri");
			await expect(
				run("hello: world", {
					target: "version",
					versionId: cv.id,
					author: "yuri",
				}),
			).rejects.toThrow(YamlError);
			expect(await slugsOf(cv.id)).toEqual([]);
		});
	});

	describe("into the library only", () => {
		it("adds the pieces and no CV, and nothing the second time", async () => {
			const result = await run(CV_YAML, { target: "library", author: "yuri" });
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

			const again = await run(CV_YAML, { target: "library", author: "yuri" });
			expect(again).toMatchObject({
				itemsCreated: 0,
				itemsReused: result.itemsCreated,
			});
			expect(await listItems(state.db)).toHaveLength(library.length);
		});

		it("makes Claude's items Claude's, and never changes an item that exists", async () => {
			await mk([{ kind: "summary", text: "Mine.", slug: "main-summary" }]);
			const result = await run(
				"content: Claude's take.\nids:\n  content: main-summary\nproficiencies:\n  items:\n    - title: Go\n      weight: 5\n",
				{ target: "library", author: "claude" },
			);
			expect(result).toMatchObject({ itemsCreated: 2, versionsMade: 1 });
			const library = await listItems(state.db);
			expect(library.find((i) => i.slug === "main-summary")).toMatchObject({
				text: "Mine.",
				contentBy: "yuri",
			});
			expect(library.find((i) => i.slug === "main-summary-v2")).toMatchObject({
				text: "Claude's take.",
				contentBy: "claude",
			});
			expect(library.find((i) => i.title === "Go")?.contentBy).toBe("claude");
		});

		it("is refused with a versionId", async () => {
			await expect(
				run(CV_YAML, { target: "library", versionId: 1, author: "yuri" }),
			).rejects.toThrow(/goes with target version/);
		});
	});

	describe("and exporting", () => {
		it("writes the same file for the same content", async () => {
			const first = await run(CV_YAML, { name: "A", author: "yuri" });
			const text = exportYaml(first.version as StoredVersion);
			expect(parseCvYaml(text)).toEqual(parseCvYaml(CV_YAML));

			const second = await run(text, { name: "B", author: "yuri" });
			expect(second.itemsCreated).toBe(0);
			expect(exportYaml(second.version as StoredVersion)).toBe(text);

			// With ids it reads back as the same items.
			const withIds = exportYaml(first.version as StoredVersion, {
				withIds: true,
			});
			const third = await run(withIds, { name: "C", author: "yuri" });
			expect(third).toMatchObject({ itemsCreated: 0, versionsMade: 0 });
			expect(third.version?.items.map((i) => i.id)).toEqual(
				first.version?.items.map((i) => i.id),
			);
			expect(
				exportYaml(third.version as StoredVersion, { withIds: true }),
			).toBe(withIds);
		});

		it("round-trips a CV with a pending removal by leaving it out", async () => {
			const first = await run(CV_YAML, { name: "A", author: "yuri" });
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
