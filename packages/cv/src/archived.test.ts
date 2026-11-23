import { describe, expect, it } from "vitest";
import { toCv } from "./cv.ts";
import { ARCHIVE_YAML, CV_YAML } from "./fixtures.ts";
import { importYaml } from "./import.ts";
import { merge } from "./merge.ts";
import { CvConflictError, setItems as setItemsBy } from "./pool.ts";
import { renderHtml, renderText } from "./render.ts";
import type { Author } from "./tables.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import {
	addRestOfPool,
	compareRevisions,
	createVersion,
	freezeVersion,
	getVersion,
	listVersions,
	refreshVersion,
	restoreRevision,
	reviewVersion,
	setVersionItems,
} from "./versions.ts";
import { exportYaml } from "./yaml.ts";

const NOW = new Date("2026-11-24T10:00:00Z");
const LATER = new Date("2026-11-24T11:00:00Z");
const LATEST = new Date("2026-11-24T12:00:00Z");

describe.skipIf(!databaseUrl)("archived entries of a version", () => {
	const state = useDatabase();

	const setItems = (
		items: Parameters<typeof setItemsBy>[1],
		author: Author = "yuri",
	) => setItemsBy(state.db, items, NOW, author);

	/** A pool: a name, two skills, a job with two bullets, a second job with one bullet, a project. */
	async function seed() {
		const [name, go, rust, acme, bolt] = (
			await setItems([
				{ kind: "header", title: "name", text: "Sam Rivers" },
				{ kind: "skill", title: "Go", weight: 9 },
				{ kind: "skill", title: "Rust", weight: 5 },
				{ kind: "experience", title: "Engineer - Acme", period: "2020 to now" },
				{ kind: "experience", title: "Intern - Bolt", period: "2019" },
			])
		).map((i) => i.id) as number[];
		const bullets = (
			await setItems([
				{ kind: "bullet", parentId: acme, text: "Cut build time" },
				{ kind: "bullet", parentId: acme, text: "Ran on-call" },
				{ kind: "bullet", parentId: bolt, text: "Wrote scripts" },
			])
		).map((i) => i.id);
		return {
			name: name as number,
			go: go as number,
			rust: rust as number,
			acme: acme as number,
			bolt: bolt as number,
			bullets,
		};
	}

	/** "Main": the name, Go, Rust and the Acme job with its bullets. */
	async function main() {
		const ids = await seed();
		const version = await createVersion(
			state.db,
			{ name: "Main", itemIds: [ids.name, ids.go, ids.rust, ids.acme] },
			NOW,
			"yuri",
		);
		return { ids, main: version };
	}

	const edit = async (
		versionId: number,
		items: Parameters<typeof setVersionItems>[2],
		author: Author = "yuri",
		now = LATER,
	) => {
		const result = await setVersionItems(
			state.db,
			versionId,
			items,
			now,
			author,
		);
		if (!result) throw new Error("no version");
		return result;
	};
	const load = async (id: number, revision?: number) => {
		const version = await getVersion(state.db, id, revision);
		if (!version) throw new Error("no version");
		return version;
	};
	const entry = (version: Awaited<ReturnType<typeof load>>, slug: string) => {
		const found = version.items.find((item) => item.slug === slug);
		if (!found) throw new Error(`No entry ${slug}`);
		return found;
	};
	const accept = (id: number) =>
		reviewVersion(state.db, id, { all: "accept" }, LATEST, "yuri");

	describe("the outputs", () => {
		it("leave out an archived entry, and the bullets of an archived parent, in every one", async () => {
			const { main: version } = await main();
			const all = await load(version.id);
			const before = renderText(toCv(all));
			expect(before).toContain("Rust");
			const archived = await edit(version.id, [
				{ id: "rust", archived: true },
				{ id: "engineer-acme", archived: true },
			]);
			// Still in the version, every entry, with its own setting.
			expect(archived.items.map((i) => [i.slug, i.archived])).toEqual([
				["name", false],
				["skill-go", false],
				["rust", true],
				["engineer-acme", true],
				["cut-build-time", false],
				["ran-call", false],
			]);
			const cv = toCv(archived);
			expect(cv.skills).toEqual(["Go"]);
			expect(cv.experiences).toEqual([]);
			const text = renderText(cv);
			expect(text).not.toMatch(/Rust|Acme|Cut build time|Ran on-call/);
			expect(renderHtml(cv)).not.toMatch(/Rust|Acme|Cut build time/);
			const yaml = exportYaml(archived);
			expect(yaml).not.toMatch(/Rust|Acme|Cut build time|Ran on-call/);
			expect(yaml).toContain("Go");
			// An archived bullet alone is left out of a shown parent.
			const bullet = await edit(version.id, [
				{ id: "engineer-acme", archived: false },
				{ id: "ran-call", archived: true },
			]);
			expect(toCv(bullet).experiences[0]?.bullets).toEqual(["Cut build time"]);
		});

		it("do not change for a pool entry that is archived by default", async () => {
			const { ids, main: version } = await main();
			await setItems([{ id: ids.rust, archived: true }]);
			const same = await load(version.id);
			expect(entry(same, "rust")).toMatchObject({
				archived: false,
				poolArchived: true,
			});
			expect(toCv(same).skills).toEqual(["Go", "Rust"]);
		});

		it("count shown and archived entries apart in the list", async () => {
			const { main: version } = await main();
			await edit(version.id, [{ id: "rust", archived: true }]);
			const [row] = await listVersions(state.db);
			expect(row).toMatchObject({ itemCount: 5, archivedCount: 1 });
		});
	});

	describe("every copy keeps the setting", () => {
		it("a fork, a restore, an update from the pool and the copy of a frozen revision", async () => {
			const { main: version } = await main();
			// Revision 1 has it shown; the fork pins it, so the toggle is revision 2.
			const first = await createVersion(
				state.db,
				{ name: "First", fromVersionId: version.id },
				NOW,
				"yuri",
			);
			expect(first.items).toHaveLength(6);
			await edit(version.id, [{ id: "rust", archived: true }]);
			const fork = await createVersion(
				state.db,
				{ name: "Fork", fromVersionId: version.id },
				NOW,
				"yuri",
			);
			expect(entry(fork, "rust").archived).toBe(true);
			// Toggled differently in each.
			await edit(fork.id, [{ id: "rust", archived: false }]);
			expect(entry(await load(version.id), "rust").archived).toBe(true);
			expect(entry(await load(fork.id), "rust").archived).toBe(false);
			await refreshVersion(state.db, version.id, LATER, "yuri");
			expect(entry(await load(version.id), "rust").archived).toBe(true);
			const restored = await restoreRevision(
				state.db,
				version.id,
				1,
				LATEST,
				"yuri",
			);
			// Revision 1 had it shown.
			expect(entry(restored as never, "rust").archived).toBe(false);
			const again = await restoreRevision(
				state.db,
				version.id,
				2,
				LATEST,
				"yuri",
			);
			expect(entry(again as never, "rust").archived).toBe(true);
			await freezeVersion(state.db, version.id, LATEST);
			const copied = await edit(version.id, [{ id: "name", text: "Sam R." }]);
			expect(entry(copied, "rust").archived).toBe(true);
			expect(copied.revisions.at(-1)?.note).toMatch(/copy of revision/);
		});
	});

	describe("changing it", () => {
		it("by Yuri applies at once and leaves a pending mark as it is", async () => {
			const { main: version } = await main();
			await edit(
				version.id,
				[{ id: "ran-call", text: "Ran the rota" }],
				"claude",
			);
			const toggled = await edit(version.id, [
				{ id: "ran-call", archived: true },
			]);
			expect(entry(toggled, "ran-call")).toMatchObject({
				archived: true,
				review: "pending",
				text: "Ran the rota",
			});
		});

		it("by Claude is a pending change with its reason, and reject puts the setting back", async () => {
			const { main: version } = await main();
			const edited = await edit(
				version.id,
				[
					{
						id: "rust",
						archived: true,
						reason: "the posting does not ask for Rust",
					},
				],
				"claude",
			);
			expect(entry(edited, "rust")).toMatchObject({
				archived: true,
				review: "pending",
				reason: "the posting does not ask for Rust",
				change: "archived",
			});
			expect(entry(edited, "rust").before?.archived).toBe(false);
			expect(edited.pending).toBe(1);
			// The version cannot be attached while it waits.
			await expect(
				freezeVersion(state.db, version.id, LATEST),
			).rejects.toBeInstanceOf(CvConflictError);
			const rejected = await reviewVersion(
				state.db,
				version.id,
				{ decisions: [{ entry: "rust", decision: "reject" }] },
				LATEST,
				"yuri",
			);
			expect(entry(rejected as never, "rust")).toMatchObject({
				archived: false,
				review: null,
			});
		});

		it("by Claude can be accepted, and a toggle back clears the mark", async () => {
			const { main: version } = await main();
			await edit(version.id, [{ id: "rust", archived: true }], "claude");
			const accepted = await accept(version.id);
			expect(entry(accepted as never, "rust")).toMatchObject({
				archived: true,
				review: null,
			});
			// Showing an archived entry is the other pending change.
			const shown = await edit(
				version.id,
				[{ id: "rust", archived: false }],
				"claude",
			);
			expect(entry(shown, "rust")).toMatchObject({
				archived: false,
				review: "pending",
				change: "shown",
			});
			// Back to what it was: no change.
			const back = await edit(
				version.id,
				[{ id: "rust", archived: true }],
				"claude",
			);
			expect(entry(back, "rust")).toMatchObject({ review: null, change: null });
			expect(back.pending).toBe(0);
		});

		it("is part of the comparison: its own change, and the text first when both differ", async () => {
			const { main: version } = await main();
			// Claude's edit makes revision 2.
			await edit(
				version.id,
				[
					{ id: "rust", archived: true },
					{ id: "ran-call", text: "Ran the rota", archived: true },
				],
				"claude",
			);
			const compared = await compareRevisions(state.db, version.id, {
				revision: 2,
				withRevision: 1,
			});
			const find = (slug: string) =>
				compared.entries.find((e) => e.slug === slug);
			expect(find("rust")?.change).toBe("archived");
			expect(find("ran-call")?.change).toBe("reworded");
			expect(find("ran-call")?.before?.archived).toBe(false);
			expect(compared.counts).toMatchObject({
				archived: 1,
				reworded: 1,
				shown: 0,
			});
			const reverse = await compareRevisions(state.db, version.id, {
				revision: 1,
				withRevision: 2,
			});
			expect(reverse.entries.find((e) => e.slug === "rust")?.change).toBe(
				"shown",
			);
		});

		it("starts as the pool item's flag when an entry is added one at a time, and can be given", async () => {
			const { ids, main: version } = await main();
			await setItems([{ id: ids.bolt, archived: true }]);
			const added = await edit(version.id, [{ itemId: ids.bolt }]);
			expect(entry(added, "intern-bolt").archived).toBe(true);
			const shown = await edit(version.id, [
				{ itemId: ids.bolt, archived: false },
			]);
			expect(entry(shown, "intern-bolt").archived).toBe(false);
			const own = await edit(version.id, [
				{ kind: "skill", title: "Elixir", weight: 3, archived: true },
			]);
			expect(entry(own, "elixir").archived).toBe(true);
		});
	});

	describe("merging it", () => {
		it("carries a toggle like any other change, and with no base says both may have changed it", async () => {
			const { main: version } = await main();
			const fork = await createVersion(
				state.db,
				{ name: "Fork", fromVersionId: version.id },
				NOW,
				"yuri",
			);
			await edit(fork.id, [{ id: "rust", archived: true }]);
			const result = await merge(
				state.db,
				{ targetVersionId: version.id, sourceVersionId: fork.id },
				LATEST,
				"yuri",
			);
			expect(result.entries).toEqual([
				{ slug: "rust", change: "archived", conflict: false },
			]);
			expect(result.counts.archived).toBe(1);
			const merged = await load(version.id);
			expect(entry(merged, "rust")).toMatchObject({
				archived: true,
				review: "pending",
				reason: "From Fork.",
				change: "archived",
			});
			// Reject gives the target's setting back.
			const rejected = await reviewVersion(
				state.db,
				version.id,
				{ decisions: [{ entry: "rust", decision: "reject" }] },
				LATEST,
				"yuri",
			);
			expect(entry(rejected as never, "rust").archived).toBe(false);
		});

		it("carries showing, together with a rewording, and is a conflict with no base", async () => {
			const { main: version } = await main();
			await edit(version.id, [{ id: "rust", archived: true }]);
			const fork = await createVersion(
				state.db,
				{ name: "Fork", fromVersionId: version.id },
				NOW,
				"yuri",
			);
			await edit(fork.id, [
				{ id: "rust", archived: false, title: "Rust lang" },
			]);
			const result = await merge(
				state.db,
				{ targetVersionId: version.id, sourceVersionId: fork.id },
				LATEST,
				"yuri",
			);
			expect(result.entries).toEqual([
				{ slug: "rust", change: "reworded", conflict: false },
			]);
			expect(entry(await load(version.id), "rust")).toMatchObject({
				archived: false,
				title: "Rust lang",
			});
			// Two versions made apart: the difference in the setting is a conflict.
			const a = await createVersion(
				state.db,
				{ name: "A", itemIds: [(await seedPoolIds()).go] },
				NOW,
				"yuri",
			);
			const b = await createVersion(
				state.db,
				{ name: "B", itemIds: [(await seedPoolIds()).go] },
				NOW,
				"yuri",
			);
			await edit(b.id, [{ id: "skill-go", archived: true }]);
			const apart = await merge(
				state.db,
				{ targetVersionId: a.id, sourceVersionId: b.id },
				LATEST,
				"yuri",
			);
			expect(apart.entries).toEqual([
				{ slug: "skill-go", change: "archived", conflict: true },
			]);
		});
	});

	/** The pool as it is, by name. */
	async function seedPoolIds() {
		const items = await setItems([]);
		void items;
		const rows = await state.client.unsafe(
			"select id, slug from cv_items order by id",
		);
		return { go: rows.find((r) => r.slug === "skill-go")?.id as number };
	}

	describe("bringing in the rest of the pool", () => {
		it("adds every entry the version lacks, archived, and the CV it generates does not change", async () => {
			const { main: version } = await main();
			const before = await load(version.id);
			const text = renderText(toCv(before));
			const html = renderHtml(toCv(before));
			const yaml = exportYaml(before);
			const done = await addRestOfPool(state.db, version.id, LATER, "yuri");
			expect(done?.added).toBe(2);
			const after = done?.version as Awaited<ReturnType<typeof load>>;
			expect(after.revision).toMatchObject({
				number: 2,
				note: "brought in the rest of the pool",
				author: "yuri",
			});
			expect(after.items.filter((i) => i.archived).map((i) => i.slug)).toEqual(
				["intern-bolt", "wrote-scripts"].length
					? ["intern-bolt", "wrote-scripts"]
					: [],
			);
			expect(renderText(toCv(after))).toBe(text);
			expect(renderHtml(toCv(after))).toBe(html);
			expect(exportYaml(after)).toBe(yaml);
			expect(after.pending).toBe(0);
		});

		it("puts a bullet under a parent the version already has, parents before bullets, in pool order", async () => {
			const { ids, main: version } = await main();
			// A new pool bullet of the job the version has, and a new job with a bullet.
			await setItems([
				{ kind: "bullet", parentId: ids.acme, text: "Wrote the docs" },
			]);
			const done = await addRestOfPool(state.db, version.id, LATER, "yuri");
			const after = done?.version as Awaited<ReturnType<typeof load>>;
			expect(after.items.map((i) => [i.slug, i.archived])).toEqual([
				["name", false],
				["skill-go", false],
				["rust", false],
				["engineer-acme", false],
				["cut-build-time", false],
				["ran-call", false],
				["wrote-docs", true],
				["intern-bolt", true],
				["wrote-scripts", true],
			]);
			const docs = entry(after, "wrote-docs");
			expect(docs.parentId).toBe(entry(after, "engineer-acme").id);
		});

		it("makes no revision when nothing is missing, and is a pending change by Claude", async () => {
			const { main: version } = await main();
			const first = await addRestOfPool(state.db, version.id, LATER, "claude");
			expect(first?.added).toBe(2);
			expect(first?.version.revision.author).toBe("claude");
			expect(first?.version.pending).toBe(2);
			expect(entry(first?.version as never, "intern-bolt")).toMatchObject({
				review: "pending",
				change: "added",
				archived: true,
			});
			const again = await addRestOfPool(state.db, version.id, LATEST, "claude");
			expect(again?.added).toBe(0);
			expect(again?.version.revisions).toHaveLength(2);
			expect(await addRestOfPool(state.db, 999, LATEST, "yuri")).toBeNull();
		});
	});

	describe("importing", () => {
		it("adds the new entries of a file archived in the version when asked", async () => {
			const first = await importYaml(
				state.db,
				CV_YAML,
				{ name: "Base", author: "yuri" },
				NOW,
			);
			const id = first.version?.id as number;
			const extra = CV_YAML.replace(
				'    - title: "Perl"',
				'    - title: "Zig"\n      weight: 6\n    - title: "Perl"',
			);
			const done = await importYaml(
				state.db,
				extra,
				{ target: "version", versionId: id, archived: true, author: "yuri" },
				LATER,
			);
			const zig = done.version?.items.find((i) => i.title === "Zig");
			expect(zig).toMatchObject({ archived: true });
			expect(toCv(done.version as never).skills).not.toContain("Zig");
			void ARCHIVE_YAML;
		});
	});
});
