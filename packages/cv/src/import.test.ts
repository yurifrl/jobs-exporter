import { describe, expect, it } from "vitest";
import { toCv } from "./cv.ts";
import { CV_YAML, EXTRAS_YAML } from "./fixtures.ts";
import { importYaml } from "./import.ts";
import { listItems, setItems as setItemsBy } from "./pool.ts";
import type { Author } from "./tables.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import {
	freezeVersion,
	getVersion,
	listVersions,
	setVersionItems,
} from "./versions.ts";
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
	const loadTo = (
		text: string,
		options: Omit<Parameters<typeof importYaml>[2], "author">,
		now = LATER,
		author: Author = "yuri",
	) => importYaml(state.db, text, { ...options, author }, now);
	const pool = (archived: "yes" | "no" | "all" = "all") =>
		listItems(state.db, { archived });

	describe("the CV shape", () => {
		it("adds the pieces to the pool and makes a version that picks them in file order", async () => {
			const { poolCreated, version } = await load(CV_YAML, "Sam CV");
			// 6 header lines, 1 summary, 6 skills, 4 experiences with 5 bullets,
			// 3 projects with 3 bullets.
			expect(poolCreated).toBe(6 + 1 + 6 + 4 + 5 + 3 + 3);
			expect(await pool()).toHaveLength(poolCreated);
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
			expect(second.poolCreated).toBe(0);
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
			expect(again.poolCreated).toBe(0);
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
			const { version, poolCreated } = await load(CV_YAML, "Sam CV", LATER);
			// Three pieces matched the pool, the rest was added.
			expect(poolCreated).toBe(6 + 1 + 6 + 4 + 5 + 3 + 3 - 3);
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

	describe("summaries, highlights and notes", () => {
		it("adds them to the pool, bullets under the experience with that title, notes on the new items", async () => {
			await load(CV_YAML, "Sam CV");
			const before = (await pool()).length;
			const done = await loadTo(EXTRAS_YAML, { target: "pool" });
			expect(done.version).toBeNull();
			// 1 summary, 1 highlight, 2 projects, 2 bullets under an existing
			// experience, 1 under another existing one, the intern with 1 bullet,
			// "Declined drafts" with 2 bullets.
			expect(done).toMatchObject({
				poolCreated: 1 + 1 + 2 + 2 + 1 + 2 + 3,
				poolReused: 2,
			});
			expect(await pool()).toHaveLength(before + done.poolCreated);
			expect(await listVersions(state.db)).toHaveLength(1);

			const all = await pool();
			const brightloom = all.filter(
				(i) => i.title === "Staff Platform Engineer - Brightloom",
			);
			// The experience the file names is the one the pool has: no copy.
			expect(brightloom).toHaveLength(1);
			expect(
				all.filter((i) => i.parentId === brightloom[0]?.id).map((i) => i.text),
			).toEqual([
				"Tech lead of the platform team: set direction, review designs and mentor",
				"Cut the deploy pipeline from 30 minutes to 6 with remote caching",
				'Wrote the "lamp-ctl" CLI used by 120 developers',
				"Built the lamp-ctl release pipeline: tags, notes and rollbacks",
				"Ran the incident review practice",
			]);
			const ran = all.find((i) => i.text?.startsWith("Ran the incident"));
			expect(ran?.note).toBe('Say "blameless" in the interview');
			expect(all.find((i) => i.title === "Notes")?.note).toBe(
				"Kept for a rainy day",
			);
			const intern = all.find((i) => i.title === "Intern - Nowhere Labs");
			expect(intern).toMatchObject({ kind: "experience", period: "2008" });
			expect(all.filter((i) => i.parentId === intern?.id)).toHaveLength(1);
			const holder = all.find((i) => i.title === "Declined drafts");
			expect(
				all
					.filter((i) => i.parentId === holder?.id)
					.map((d) => [d.text, d.note]),
			).toEqual([
				[
					"Led a security audit with a big consultancy",
					"Removed: not backed by notes",
				],
				["Improved things a lot", "Declined; too vague"],
			]);
			expect(all.find((i) => i.kind === "highlight")).toMatchObject({
				title: "Developer tooling",
			});
			expect(
				all.find((i) => i.kind === "summary" && i.title === "Staff Engineer"),
			).toBeDefined();
		});

		it("is idempotent, and archived brings in everything archived", async () => {
			const first = await loadTo(EXTRAS_YAML, {
				target: "pool",
				archived: true,
			});
			expect(first.poolCreated).toBeGreaterThan(0);
			const before = await pool();
			expect(before.every((i) => i.archived)).toBe(true);
			expect(await pool("no")).toEqual([]);
			const second = await loadTo(EXTRAS_YAML, { target: "pool" }, LATER);
			expect(second).toMatchObject({
				poolCreated: 0,
				poolReused: before.length,
			});
			expect(await pool()).toEqual(before);
		});

		it("with a new version: archived puts every entry of it in archived, the CV shows none, and the pool entries it reuses stay as they were", async () => {
			await load(CV_YAML, "Sam CV");
			const done = await loadTo(EXTRAS_YAML, {
				name: "Extras",
				archived: true,
			});
			const items = done.version?.items ?? [];
			expect(items.length).toBeGreaterThan(0);
			expect(items.every((i) => i.archived)).toBe(true);
			expect(done.version?.revision.number).toBe(1);
			const cv = toCv(done.version as NonNullable<typeof done.version>);
			expect(cv.experiences).toEqual([]);
			expect(cv.summaries).toEqual([]);
			// The experience the pool had is not archived there.
			expect(
				(await pool()).find(
					(i) => i.title === "Staff Platform Engineer - Brightloom",
				)?.archived,
			).toBe(false);
		});

		it("into a version: the new entries arrive archived, the generated CV is the same, and the file's own notes and summaries are added", async () => {
			const { version } = await load(CV_YAML, "Base");
			const id = version?.id as number;
			const before = toCv(version as NonNullable<typeof version>);
			const done = await loadTo(EXTRAS_YAML, {
				target: "version",
				versionId: id,
				archived: true,
				fileName: "cv_archive.yml",
			});
			expect(done).toMatchObject({ revision: 2, entriesChanged: 0 });
			const after = done.version as NonNullable<typeof done.version>;
			expect(after.revision.note).toBe("import of YAML (cv_archive.yml)");
			const added = after.items.filter(
				(i) => !(version?.items ?? []).some((old) => old.itemId === i.itemId),
			);
			expect(added).toHaveLength(done.entriesAdded);
			expect(added.every((i) => i.archived)).toBe(true);
			expect(added.map((i) => i.kind).sort()).toEqual(
				[
					"summary",
					"highlight",
					"project",
					"project",
					"bullet",
					"bullet",
					"bullet",
					"experience",
					"experience",
					"bullet",
					"bullet",
					"bullet",
				].sort(),
			);
			expect(toCv(after)).toEqual(before);
			expect(exportYaml(after)).toBe(
				exportYaml(version as NonNullable<typeof version>),
			);
		});

		it("round-trips with ids: summaries, highlights and notes read back as the same entries", async () => {
			const first = await loadTo(
				`${EXTRAS_YAML}\ncontent: The main summary.\n`,
				{ name: "Extras" },
			);
			const version = first.version as NonNullable<typeof first.version>;
			const notes = new Map(
				(await pool()).flatMap((i) =>
					i.note ? [[i.id, i.note] as const] : [],
				),
			);
			const text = exportYaml(version, { withIds: true, notes });
			expect(text).toContain("summaries:");
			expect(text).toContain("highlights:");
			expect(text).toContain("note: Kept for a rainy day");
			expect(text).toContain("note: Declined; too vague");
			const again = await loadTo(text, { name: "Again" }, LATER);
			expect(again.poolCreated).toBe(0);
			expect(again.entriesAdded).toBe(version.items.length - 0);
			// The default file is the one the site reads: no extras.
			const plain = exportYaml(version);
			expect(plain).not.toContain("summaries:");
			expect(plain).not.toContain("highlights:");
			expect(plain).not.toContain("note:");
		});

		it("refuses a file in the old archive layout, saying which key", async () => {
			await expect(
				loadTo("main_items:\n  - title: A\n    content: B\n", {
					target: "pool",
				}),
			).rejects.toThrow("file.main_items: unknown key");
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
			expect(again.poolCreated).toBe(6 + 1 + 6 + 4 + 5 + 3 + 3);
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

		it("reads an id on a summary, a highlight and a noted bullet", async () => {
			await load(
				"summaries:\n  - id: big-summary\n    content: Won.\nhighlights:\n  - id: big-win\n    title: Big win\nprevious:\n  items:\n    - title: Dev\n      contents:\n        - id: dev-one\n          text: One\n          note: Why\n",
				"Ids",
			);
			expect((await pool()).map((i) => i.slug)).toEqual(
				expect.arrayContaining(["big-summary", "big-win", "dev-one"]),
			);
			expect((await pool()).find((i) => i.slug === "dev-one")?.note).toBe(
				"Why",
			);
		});
	});

	describe("the target", () => {
		const SMALL = `title: Dev
proficiencies:
  title: Skills
  items:
    - id: go-skill
      title: Go
      weight: 5
    - id: rust-skill
      title: Rust
      weight: 4
`;
		const skills = (version: {
			items: { kind: string; title: string | null }[];
		}) => version.items.filter((i) => i.kind === "skill").map((i) => i.title);

		describe("newVersion", () => {
			it("makes an orphan version and counts what it did", async () => {
				const first = await load(CV_YAML, "One");
				const total = 6 + 1 + 6 + 4 + 5 + 3 + 3;
				expect(first).toMatchObject({
					poolCreated: total,
					poolReused: 0,
					entriesAdded: total,
					entriesChanged: 0,
					revision: 1,
				});
				expect(first.version).toMatchObject({
					fromVersionId: null,
					fromVersionName: null,
					fromRevisionNumber: null,
				});
				const second = await loadTo(CV_YAML, {
					name: "Two",
					target: "newVersion",
				});
				expect(second).toMatchObject({
					poolCreated: 0,
					poolReused: total,
					entriesAdded: total,
				});
				expect(second.version?.fromVersionId).toBeNull();
			});

			it("creates the new pool entries archived with archived, and leaves the existing ones", async () => {
				await setItems(
					state.db,
					[{ kind: "skill", title: "Go", weight: 5 }],
					NOW,
				);
				const done = await loadTo(CV_YAML, { name: "Old", archived: true });
				expect(done.poolReused).toBe(1);
				const all = await pool();
				expect(all.filter((i) => i.archived)).toHaveLength(done.poolCreated);
				expect(all.find((i) => i.title === "Go")?.archived).toBe(false);
				expect(
					done.version?.items.find((i) => i.title === "Kubernetes")?.archived,
				).toBe(true);
			});
		});

		describe("pool", () => {
			it("adds the pieces of a CV file to the pool only, with no name", async () => {
				const done = await loadTo(CV_YAML, { target: "pool" });
				expect(done).toMatchObject({
					poolCreated: 6 + 1 + 6 + 4 + 5 + 3 + 3,
					entriesAdded: 0,
					version: null,
					revision: null,
				});
				expect(await pool()).toHaveLength(done.poolCreated);
				expect(await listVersions(state.db)).toEqual([]);
				const bullet = (await pool()).find((i) =>
					i.text?.startsWith("Built the sync"),
				);
				expect(
					(await pool()).find((i) => i.id === bullet?.parentId)?.title,
				).toBe("Senior Software Engineer - Quillbyte");
			});

			it("takes the archived option", async () => {
				const done = await loadTo(CV_YAML, { target: "pool", archived: true });
				expect((await pool()).every((i) => i.archived)).toBe(true);
				expect(await pool("no")).toEqual([]);
				expect(done.poolCreated).toBeGreaterThan(0);
			});

			it("refuses a target that does not fit the other options", async () => {
				await expect(loadTo(SMALL, { target: "version" })).rejects.toThrow(
					"needs versionId",
				);
				await expect(
					loadTo(SMALL, { name: "x", target: "pool", versionId: 1 }),
				).rejects.toThrow("goes with target version");
				await expect(
					loadTo(SMALL, { target: "version", versionId: 999 }),
				).rejects.toThrow("No CV version 999");
			});
		});

		describe("version", () => {
			const into = async (
				text: string,
				versionId: number | undefined,
				extra: Partial<Parameters<typeof importYaml>[2]> = {},
				author: Author = "yuri",
			) =>
				loadTo(text, { target: "version", versionId, ...extra }, LATER, author);

			it("adds what the version lacks in the file's place, as one new revision with the note, and removes nothing", async () => {
				const { version } = await load(SMALL, "Base");
				const done = await into(
					SMALL.replace(
						"    - id: rust-skill",
						"    - title: Zig\n      weight: 6\n    - id: rust-skill",
					).replace(
						"    - id: go-skill",
						"    - title: Ada\n      weight: 2\n    - id: go-skill",
					),
					version?.id,
					{ fileName: "cv.yml" },
				);
				expect(done).toMatchObject({
					poolCreated: 2,
					poolReused: 3,
					entriesAdded: 2,
					entriesChanged: 0,
					revision: 2,
				});
				const after = done.version as NonNullable<typeof done.version>;
				expect(skills(after)).toEqual(["Ada", "Go", "Zig", "Rust"]);
				expect(after.revision).toMatchObject({
					number: 2,
					note: "import of YAML (cv.yml)",
					author: "yuri",
					frozen: false,
				});
				// The first revision is as it was.
				const first = await getVersion(state.db, version?.id as number, 1);
				expect(skills(first as NonNullable<typeof first>)).toEqual([
					"Go",
					"Rust",
				]);
				expect(after.items.every((i) => i.review === null)).toBe(true);

				// Another file that lacks entries the version has: nothing is removed.
				const fewer = await into(
					"title: Dev\nproficiencies:\n  items:\n    - id: go-skill\n      title: Go\n      weight: 5\n",
					version?.id,
				);
				expect(fewer.revision).toBeNull();
				expect(
					skills(fewer.version as NonNullable<typeof fewer.version>),
				).toEqual(["Ada", "Go", "Zig", "Rust"]);
			});

			it("makes no revision when the file adds and changes nothing, and none for the version's own export", async () => {
				const { version } = await load(CV_YAML, "Base");
				const exported = exportYaml(version as NonNullable<typeof version>, {
					withIds: true,
				});
				for (const text of [CV_YAML, exported]) {
					const done = await into(text, version?.id);
					expect(done).toMatchObject({
						poolCreated: 0,
						entriesAdded: 0,
						entriesChanged: 0,
						sectionTitlesSet: 0,
						revision: null,
					});
					expect(done.poolReused).toBeGreaterThan(0);
					expect(done.version?.revision.number).toBe(1);
				}
			});

			it("puts an added bullet between its siblings and an added experience with its bullets in its place", async () => {
				const { version } = await load(CV_YAML, "Base");
				const file = CV_YAML.replace(
					"        - Cut the deploy pipeline",
					"        - Mentored two new tech leads\n        - Cut the deploy pipeline",
				).replace(
					"    - title: Freelance Developer",
					"    - title: Intern - Nowhere Labs\n      period: 2008\n      contents:\n        - Wrote the lab inventory script\n    - title: Freelance Developer",
				);
				const done = await into(file, version?.id);
				expect(done).toMatchObject({ entriesAdded: 3, poolCreated: 3 });
				const items = done.version?.items ?? [];
				const staff = items.findIndex((i) => i.title?.startsWith("Staff"));
				expect(
					items.slice(staff + 1, staff + 5).map((i) => i.text?.slice(0, 12)),
				).toEqual([
					"Tech lead of",
					"Mentored two",
					"Cut the depl",
					'Wrote the "l',
				]);
				const titles = items
					.filter((i) => i.kind === "experience")
					.map((i) => i.title);
				expect(titles.slice(-3)).toEqual([
					"Software Engineer - Ink & Co",
					"Intern - Nowhere Labs",
					"Freelance Developer",
				]);
				const intern = items.find((i) => i.title?.startsWith("Intern"));
				expect(
					items.find((i) => i.text?.startsWith("Wrote the lab"))?.parentId,
				).toBe(intern?.id);
			});

			it("reuses a pool entry the file names by id or by content, and adds it to the version", async () => {
				const { version } = await load(SMALL, "Base");
				await setItems(
					state.db,
					[
						{ slug: "perl-skill", kind: "skill", title: "Perl", weight: 2 },
						{ kind: "skill", title: "Zig", weight: 6 },
					],
					NOW,
				);
				const before = (await pool()).length;
				const done = await into(
					"title: Dev\nproficiencies:\n  items:\n    - id: perl-skill\n      title: Perl\n      weight: 2\n    - title: Zig\n      weight: 6\n",
					version?.id,
				);
				expect(done).toMatchObject({
					poolCreated: 0,
					poolReused: 3,
					entriesAdded: 2,
				});
				expect(await pool()).toHaveLength(before);
				expect(
					skills(done.version as NonNullable<typeof done.version>),
				).toEqual(["Perl", "Zig", "Go", "Rust"]);
			});

			it("gives the file's content as an edit to an entry it names by id, and leaves the pool alone", async () => {
				const { version } = await load(SMALL, "Base");
				const done = await into(
					SMALL.replace("weight: 5", "weight: 9").replace(
						"title: Rust",
						"title: Rust Lang",
					),
					version?.id,
				);
				expect(done).toMatchObject({
					entriesChanged: 2,
					entriesAdded: 0,
					poolCreated: 0,
					revision: 2,
				});
				const items = done.version?.items ?? [];
				expect(items.find((i) => i.slug === "go-skill")).toMatchObject({
					weight: 9,
					overridden: ["weight"],
					base: { weight: 5 },
				});
				expect(items.find((i) => i.slug === "rust-skill")).toMatchObject({
					title: "Rust Lang",
					overridden: ["title"],
					base: { title: "Rust" },
				});
				expect((await pool()).find((i) => i.slug === "go-skill")?.weight).toBe(
					5,
				);
			});

			it("gives link, period and weight of an entry the file says again as an edit", async () => {
				const { version } = await load(CV_YAML, "Base");
				const done = await into(
					CV_YAML.replace(
						"period: 02/2024 Present",
						"period: 02/2024 to 06/2026",
					)
						.replace(
							"link: https://example.com/quill",
							"link: https://example.com/q2",
						)
						.replace(
							'title: "Go"\n      weight: 9',
							'title: "Go"\n      weight: 7',
						),
					version?.id,
				);
				expect(done).toMatchObject({ entriesChanged: 3, entriesAdded: 0 });
				const items = done.version?.items ?? [];
				expect(items.find((i) => i.title === "Go")).toMatchObject({
					weight: 7,
				});
				expect(items.find((i) => i.title === "Quill")).toMatchObject({
					link: "https://example.com/q2",
				});
				expect(items.find((i) => i.title?.startsWith("Staff"))).toMatchObject({
					period: "02/2024 to 06/2026",
					overridden: ["period"],
				});
			});

			it("changes an entry that exists only in the version, by its id", async () => {
				const { version } = await load(SMALL, "Base");
				await setVersionItems(
					state.db,
					version?.id as number,
					[{ kind: "skill", slug: "own-skill", title: "Own", weight: 3 }],
					LATER,
					"yuri",
				);
				const done = await into(
					"title: Dev\nproficiencies:\n  items:\n    - id: own-skill\n      title: Own\n      weight: 8\n",
					version?.id,
				);
				expect(done).toMatchObject({
					poolCreated: 0,
					entriesAdded: 0,
					entriesChanged: 1,
				});
				expect(
					done.version?.items.find((i) => i.slug === "own-skill"),
				).toMatchObject({
					itemId: null,
					weight: 8,
				});
			});

			it("is no error when an id of the file is taken by an entry of another kind: the new entry gets a generated one", async () => {
				const { version } = await load(SMALL, "Base");
				const done = await into(
					"title: Dev\nprevious:\n  items:\n    - id: go-skill\n      title: Go Team\n      period: 2020\n",
					version?.id,
				);
				expect(done).toMatchObject({ poolCreated: 1, entriesAdded: 1 });
				expect(
					done.version?.items.find((i) => i.title === "Go Team")?.slug,
				).toBe("go-team");
			});

			it("applies the section titles for Yuri only", async () => {
				const { version } = await load(SMALL, "Base");
				const file = SMALL.replace(
					"title: Skills",
					"title: Core Skills\n  min_weight: 2",
				);
				const byClaude = await into(file, version?.id, {}, "claude");
				expect(byClaude).toMatchObject({ sectionTitlesSet: 0, revision: null });
				expect(byClaude.version?.revision.skillsTitle).toBe("Skills");
				const byYuri = await into(file, version?.id);
				expect(byYuri).toMatchObject({ sectionTitlesSet: 2, revision: 2 });
				expect(byYuri.version?.revision).toMatchObject({
					skillsTitle: "Core Skills",
					skillsMinWeight: 2,
				});
				await expect(
					into(SMALL.replace("title: Skills", "min_weight: 11"), version?.id),
				).rejects.toThrow("whole number from 1 to 10");
			});

			it("copies a frozen revision, and a revision of Claude's, as usual", async () => {
				const { version } = await load(SMALL, "Base");
				await freezeVersion(state.db, version?.id as number, NOW);
				const add = SMALL.concat("    - title: Zig\n      weight: 6\n");
				const first = await into(add, version?.id);
				expect(first.version?.revision).toMatchObject({
					number: 2,
					frozen: false,
					author: "yuri",
					note: "import of YAML",
				});
				const frozen = await getVersion(state.db, version?.id as number, 1);
				expect(frozen?.revision.frozen).toBe(true);
				// Claude's import after Yuri's revision: a revision of Claude's.
				const second = await into(
					add.concat("    - title: Nim\n      weight: 4\n"),
					version?.id,
					{},
					"claude",
				);
				expect(second.version?.revision).toMatchObject({
					number: 3,
					author: "claude",
				});
			});

			it("marks what Claude adds or changes as pending with a reason, and leaves the rest", async () => {
				const { version } = await load(SMALL, "Base");
				const done = await into(
					SMALL.replace("weight: 5", "weight: 9").concat(
						"    - title: Zig\n      weight: 6\n",
					),
					version?.id,
					{},
					"claude",
				);
				expect(done).toMatchObject({
					entriesAdded: 1,
					entriesChanged: 1,
					revision: 2,
				});
				const items = done.version?.items ?? [];
				expect(items.find((i) => i.slug === "zig")).toMatchObject({
					review: "pending",
					reason: "Imported from YAML.",
					before: null,
				});
				expect(items.find((i) => i.slug === "go-skill")).toMatchObject({
					review: "pending",
					reason: "Imported from YAML.",
					weight: 9,
					change: expect.anything(),
				});
				expect(items.find((i) => i.slug === "rust-skill")?.review).toBeNull();
				expect(done.version?.pending).toBe(2);
				expect(done.version?.revision).toMatchObject({
					author: "claude",
					note: "import of YAML",
				});
			});

			it("writes nothing when the file is not valid", async () => {
				const { version } = await load(SMALL, "Base");
				const count = (await pool()).length;
				await expect(
					into(
						SMALL.concat(
							"    - title: Zig\n      weight: 6\n    - title: Nim\n      weight: 11\n",
						),
						version?.id,
					),
				).rejects.toThrow("from 1 to 10");
				expect(await pool()).toHaveLength(count);
				expect(
					(await getVersion(state.db, version?.id as number))?.revision.number,
				).toBe(1);
			});

			it("adds the new pool entries archived with archived", async () => {
				const { version } = await load(SMALL, "Base");
				const done = await into(
					SMALL.concat("    - title: Zig\n      weight: 6\n"),
					version?.id,
					{
						archived: true,
					},
				);
				expect(done.poolCreated).toBe(1);
				expect((await pool()).find((i) => i.title === "Zig")?.archived).toBe(
					true,
				);
				expect((await pool()).find((i) => i.title === "Go")?.archived).toBe(
					false,
				);
			});
		});
	});
});
