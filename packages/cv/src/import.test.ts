import { describe, expect, it } from "vitest";
import { toCv } from "./cv.ts";
import { ARCHIVE_YAML, CV_YAML } from "./fixtures.ts";
import { importYaml } from "./import.ts";
import { listItems, setItems as setItemsBy } from "./pool.ts";
import type { Author } from "./tables.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import { getVersion, listVersions } from "./versions.ts";
import { exportYaml, parseCvYaml } from "./yaml.ts";

// Most pool writes in these tests are Yuri's: the author goes last, "yuri" when not given.
const setItems = (
	db: Parameters<typeof setItemsBy>[0],
	inputs: Parameters<typeof setItemsBy>[1],
	now: Date,
	author: Author = "yuri",
) => setItemsBy(db, inputs, now, author);

const NOW = new Date("2026-11-22T10:00:00Z");
const LATER = new Date("2026-11-22T11:00:00Z");

describe.skipIf(!databaseUrl)("importing YAML against Postgres", () => {
	const state = useDatabase();
	const load = (text: string, name?: string, now = NOW) =>
		importYaml(state.db, text, { name, author: "yuri" }, now);
	const pool = (archived: "yes" | "no" | "all" = "all") =>
		listItems(state.db, { archived });

	describe("the CV shape", () => {
		it("adds the pieces to the pool and makes a version that picks them in file order", async () => {
			const { itemsAdded, version } = await load(CV_YAML, "Sam CV");
			// 6 header lines, 1 summary, 6 skills, 4 experiences with 5 bullets,
			// 3 projects with 3 bullets.
			expect(itemsAdded).toBe(6 + 1 + 6 + 4 + 5 + 3 + 3);
			expect(await pool()).toHaveLength(itemsAdded);
			expect(version).toMatchObject({
				name: "Sam CV",
				revision: {
					number: 1,
					frozen: false,
					skillsTitle: "Skills",
					skillsMinWeight: 3,
					projectsTitle: "Projects",
					experienceTitle: "Professional Experience",
				},
			});
			const items = version?.items ?? [];
			expect(items.map((i) => i.kind)).toEqual([
				...Array(6).fill("header"),
				"summary",
				...Array(6).fill("skill"),
				// experiences, each followed by its bullets
				"experience",
				...Array(3).fill("bullet"),
				"experience",
				"bullet",
				"experience",
				"bullet",
				"experience",
				// projects
				"project",
				"bullet",
				"bullet",
				"project",
				"project",
				"bullet",
			]);
			expect(
				items.filter((i) => i.kind === "skill").map((i) => i.title),
			).toEqual([
				"Kubernetes",
				"Go",
				"Developer Experience",
				"Terraform",
				"Perl",
				"Rust",
			]);
			expect(
				items.every((i) => i.itemId !== null && i.overridden.length === 0),
			).toBe(true);
			const staff = items.find((i) => i.title?.startsWith("Staff"));
			expect(staff).toMatchObject({
				period: "02/2024 Present",
				text: "A made-up maker of lamps, with a made-up platform team.",
			});
		});

		it("is idempotent for the pool: a second import adds nothing and makes another version", async () => {
			const first = await load(CV_YAML, "One");
			const before = await pool();
			const second = await load(CV_YAML, "Two", LATER);
			expect(second.itemsAdded).toBe(0);
			// The same items, now in two versions.
			expect(await pool()).toEqual(
				before.map((item) => ({ ...item, usedIn: item.usedIn + 1 })),
			);
			expect(second.version?.items.map((i) => i.itemId)).toEqual(
				first.version?.items.map((i) => i.itemId),
			);
			expect((await listVersions(state.db)).map((v) => v.name).sort()).toEqual([
				"One",
				"Two",
			]);
		});

		it("round-trips: the export of the version reads back as the file", async () => {
			const { version } = await load(CV_YAML, "Sam CV");
			const text = exportYaml(version as NonNullable<typeof version>);
			expect(parseCvYaml(text)).toEqual(parseCvYaml(CV_YAML));
			// And importing the export again is no change to the pool.
			const again = await load(text, "Round trip", LATER);
			expect(again.itemsAdded).toBe(0);
		});

		it("keeps the file's link, period and weight as edits where the pool differs", async () => {
			await setItems(
				state.db,
				[
					{ kind: "skill", title: "Go", weight: 5 },
					{
						kind: "experience",
						title: "Staff Platform Engineer - Brightloom",
						text: "A made-up maker of lamps, with a made-up platform team.",
						period: "2024 to Present",
					},
					{
						kind: "project",
						title: "Quill",
						link: "https://old.example.com/quill",
					},
				],
				NOW,
			);
			const { version, itemsAdded } = await load(CV_YAML, "Sam CV", LATER);
			// Three pieces matched the pool, the rest was added.
			expect(itemsAdded).toBe(6 + 1 + 6 + 4 + 5 + 3 + 3 - 3);
			const items = version?.items ?? [];
			expect(items.find((i) => i.title === "Go")).toMatchObject({
				weight: 9,
				overridden: ["weight"],
				base: { weight: 5 },
			});
			expect(items.find((i) => i.title?.startsWith("Staff"))).toMatchObject({
				period: "02/2024 Present",
				overridden: ["period"],
				base: { period: "2024 to Present" },
			});
			// "Quill" in the pool has no description; the file's has none either,
			// so they match and the link differs.
			expect(items.find((i) => i.title === "Quill")).toMatchObject({
				link: "https://example.com/quill",
				overridden: ["link"],
			});
			expect(parseCvYaml(exportYaml(version as never))).toEqual(
				parseCvYaml(CV_YAML),
			);
		});

		it("needs a name, refuses a taken one, and writes nothing when it refuses", async () => {
			await expect(load(CV_YAML)).rejects.toThrow("A name is required");
			await expect(load(CV_YAML, "  ")).rejects.toThrow("A name is required");
			expect(await pool()).toEqual([]);
			await load(CV_YAML, "Taken");
			const count = (await pool()).length;
			await expect(
				load(`${CV_YAML}\n# changed\nname: Someone Else\n`, "Taken", LATER),
			).rejects.toThrow("already named");
			expect(await pool()).toHaveLength(count);
		});

		it("writes nothing when a piece is not valid", async () => {
			await expect(
				load(
					"proficiencies:\n  items:\n    - title: Go\n      weight: 4\n    - title: Rust\n      weight: 11\n",
					"X",
				),
			).rejects.toThrow("from 1 to 10");
			expect(await pool()).toEqual([]);
			expect(await listVersions(state.db)).toEqual([]);
		});

		it("makes the CV the render reads: skills by weight, highest first, ties in file order, those under the minimum left out", async () => {
			const { version } = await load(CV_YAML, "Sam CV");
			const cv = toCv(version as NonNullable<typeof version>);
			expect(cv.skills).toEqual([
				"Developer Experience",
				"Kubernetes",
				"Go",
				"Terraform",
				"Rust",
			]);
			expect(cv.experiences.map((e) => e.bullets.length)).toEqual([3, 1, 1, 0]);
			expect(cv.projects.map((p) => p.bullets.length)).toEqual([2, 0, 1]);
			expect(cv.header.name).toBeUndefined();
			expect(cv.summaries).toHaveLength(1);
		});
	});

	describe("the archive shape", () => {
		it("adds to the pool only: highlights, bullets under their experience, projects, declined drafts archived", async () => {
			await load(CV_YAML, "Sam CV");
			const before = (await pool()).length;
			const { itemsAdded, version } = await load(
				ARCHIVE_YAML,
				"ignored",
				LATER,
			);
			expect(version).toBeNull();
			// 1 summary, 1 highlight, 3 bullets under existing experiences + 1 new
			// experience with 1 bullet, 2 projects, the holder + 2 drafts.
			expect(itemsAdded).toBe(1 + 1 + 3 + 1 + 1 + 2 + 1 + 2);
			expect(await pool()).toHaveLength(before + itemsAdded);
			expect(await listVersions(state.db)).toHaveLength(1);

			const all = await pool();
			const brightloom = all.find(
				(i) => i.title === "Staff Platform Engineer - Brightloom",
			);
			const underIt = all.filter((i) => i.parentId === brightloom?.id);
			expect(underIt.map((i) => i.text)).toEqual([
				"Tech lead of the platform team: set direction, review designs and mentor",
				"Cut the deploy pipeline from 30 minutes to 6 with remote caching",
				'Wrote the "lamp-ctl" CLI used by 120 developers',
				"Built the lamp-ctl release pipeline: tags, notes and rollbacks",
				"Ran the incident review practice",
			]);
			const intern = all.find((i) => i.title === "Intern - Nowhere Labs");
			expect(intern).toMatchObject({ kind: "experience", archived: false });
			expect(all.filter((i) => i.parentId === intern?.id)).toHaveLength(1);

			const holder = all.find((i) => i.title === "Declined drafts");
			expect(holder).toMatchObject({ kind: "experience", archived: true });
			const drafts = all.filter((i) => i.parentId === holder?.id);
			expect(drafts.map((d) => [d.text, d.note, d.archived])).toEqual([
				[
					"Led a security audit with a big consultancy",
					"Removed: not backed by notes",
					true,
				],
				["Improved things a lot", "Declined; too vague", true],
			]);
			expect(all.find((i) => i.kind === "highlight")).toMatchObject({
				title: "Developer tooling",
			});
			expect(
				all.find((i) => i.kind === "summary" && i.title === "Staff Engineer"),
			).toBeDefined();
		});

		it("is idempotent, and hides the archived items by default", async () => {
			const first = await load(ARCHIVE_YAML);
			expect(first.itemsAdded).toBeGreaterThan(0);
			const before = await pool();
			const second = await load(ARCHIVE_YAML, undefined, LATER);
			expect(second.itemsAdded).toBe(0);
			expect(await pool()).toEqual(before);
			const visible = await pool("no");
			expect(visible.some((i) => i.title === "Declined drafts")).toBe(false);
			expect(visible.some((i) => i.note !== null)).toBe(false);
		});

		it("creates an experience for a role the pool does not have, once", async () => {
			await load(ARCHIVE_YAML);
			const experiences = (await pool()).filter((i) => i.kind === "experience");
			expect(experiences.map((i) => i.title).sort()).toEqual([
				"Declined drafts",
				"Intern - Nowhere Labs",
				"Senior Software Engineer - Quillbyte",
				"Staff Platform Engineer - Brightloom",
			]);
		});
	});

	it("reads back a version after an import", async () => {
		const { version } = await load(CV_YAML, "Sam CV");
		expect(await getVersion(state.db, version?.id as number)).toEqual(version);
	});

	describe("readable ids", () => {
		it("gives the pieces of a file without ids generated ones", async () => {
			const { version } = await load(CV_YAML, "Sam CV");
			const slugs = (version?.items ?? []).map((i) => i.slug);
			expect(new Set(slugs).size).toBe(slugs.length);
			expect(slugs).toContain("skill-go");
			expect(slugs).toContain("kubernetes");
			expect(slugs).toContain("staff-platform-engineer");
			expect(slugs).toContain("anvil-cli");
			expect(slugs).toContain("parses-plan-file-yaml");
			expect((await pool()).map((i) => i.slug).sort()).toEqual(
				[...slugs].sort(),
			);
		});

		it("reads the ids of a file with them, and writes them back with withIds", async () => {
			const { version } = await load(CV_YAML, "Sam CV");
			const withIds = exportYaml(version as NonNullable<typeof version>, {
				withIds: true,
			});
			expect(withIds).toContain("id: kubernetes");
			// The same text, with ids, into an empty pool: the ids are kept.
			await state.client.unsafe(
				"truncate cv_revision_items, cv_revisions, cv_versions, cv_items restart identity cascade",
			);
			const again = await load(withIds, "With ids", LATER);
			expect(again.itemsAdded).toBe(6 + 1 + 6 + 4 + 5 + 3 + 3);
			expect((again.version?.items ?? []).map((i) => i.slug)).toEqual(
				(version?.items ?? []).map((i) => i.slug),
			);
			expect(exportYaml(again.version as never, { withIds: true })).toBe(
				withIds,
			);
			// Without the option the file is the plain one.
			expect(parseCvYaml(exportYaml(again.version as never))).toEqual(
				parseCvYaml(CV_YAML),
			);
		});

		it("uses the id of a new piece, and gives a generated one when it is taken", async () => {
			await load(
				"title: Dev\nproficiencies:\n  items:\n    - id: my-go\n      title: Go\n      weight: 9\n",
				"One",
			);
			expect((await pool()).map((i) => i.slug)).toContain("my-go");
			// An id the pool has is not worth failing the import for: the new item
			// gets a generated one, and so does one an entry of a version has.
			const taken = await load(
				"title: Dev\nproficiencies:\n  items:\n    - id: my-go\n      title: Rust\n      weight: 4\n",
				"Two",
				LATER,
			);
			expect(taken.version?.items.find((i) => i.title === "Rust")?.slug).toBe(
				"rust",
			);
			await state.client.unsafe(
				"update cv_revision_items set slug = 'kept-id' where base_title = 'Rust'",
			);
			const entryId = await load(
				"title: Dev\nproficiencies:\n  items:\n    - id: kept-id\n      title: Zig\n      weight: 4\n",
				"Four",
				LATER,
			);
			expect(entryId.version?.items.find((i) => i.title === "Zig")?.slug).toBe(
				"zig",
			);
			// A piece that is in the pool already keeps the pool's id.
			const same = await load(
				"title: Dev\nproficiencies:\n  items:\n    - id: other-go\n      title: Go\n      weight: 9\n",
				"Three",
				LATER,
			);
			expect(same.version?.items.find((i) => i.title === "Go")?.slug).toBe(
				"my-go",
			);
		});

		it("reads an id in the archive shape too", async () => {
			await load(
				"main_items:\n  - id: big-win\n    title: Big win\n    content: Won.\nbullets:\n  - role: Dev\n    items:\n      - id: dev-one\n        text: One\n",
			);
			expect((await pool()).map((i) => i.slug)).toEqual(
				expect.arrayContaining(["big-win", "dev-one"]),
			);
		});
	});
});
