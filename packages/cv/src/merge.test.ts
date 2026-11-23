import { describe, expect, it } from "vitest";
import { merge, mergeDistances } from "./merge.ts";
import {
	CvConflictError,
	CvInputError,
	setItems as setItemsBy,
} from "./pool.ts";
import type { Author } from "./tables.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import {
	createVersion,
	deleteVersion,
	freezeVersion,
	getVersion,
	refreshVersion,
	removeVersionItem,
	reviewVersion,
	setVersionItems,
} from "./versions.ts";

const NOW = new Date("2026-11-23T10:00:00Z");
const LATER = new Date("2026-11-23T11:00:00Z");
const LATEST = new Date("2026-11-23T12:00:00Z");

describe.skipIf(!databaseUrl)("merging a version into another", () => {
	const state = useDatabase();

	/** A pool: a name, three skills, a job with two bullets and a second job with one. */
	async function seed() {
		const items = await setItemsBy(
			state.db,
			[
				{ kind: "header", title: "name", text: "Sam Rivers" },
				{ kind: "skill", title: "Go", weight: 9 },
				{ kind: "skill", title: "Rust", weight: 5 },
				{ kind: "skill", title: "Zig", weight: 3 },
				{ kind: "experience", title: "Engineer - Acme", period: "2020 to now" },
				{ kind: "experience", title: "Intern - Bolt", period: "2019" },
			],
			NOW,
			"yuri",
		);
		const [name, go, rust, zig, acme, bolt] = items.map(
			(i) => i.id,
		) as number[];
		const bullets = await setItemsBy(
			state.db,
			[
				{ kind: "bullet", parentId: acme, text: "Cut build time" },
				{ kind: "bullet", parentId: acme, text: "Ran on-call" },
				{ kind: "bullet", parentId: acme, text: "Mentored juniors" },
				{ kind: "bullet", parentId: bolt, text: "Wrote scripts" },
			],
			NOW,
			"yuri",
		);
		return {
			name: name as number,
			go: go as number,
			rust: rust as number,
			zig: zig as number,
			acme: acme as number,
			bolt: bolt as number,
			bullets: bullets.map((b) => b.id),
		};
	}

	/** "Main": the name, Go, Rust and the Acme job with its three bullets. */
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

	const fork = (fromVersionId: number, name: string, author: Author = "yuri") =>
		createVersion(state.db, { name, fromVersionId }, NOW, author);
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
	const mergeBy = (
		targetVersionId: number,
		sourceVersionId: number,
		author: Author = "yuri",
		dryRun = false,
		now = LATEST,
	) =>
		merge(state.db, { targetVersionId, sourceVersionId, dryRun }, now, author);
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
	const mergeRows = () =>
		state.client.unsafe(
			"select target_version_id, source_version_id, source_revision_id, target_revision_id from cv_merges order by id",
		);
	const revisionCount = async (id: number) => (await load(id)).revisions.length;
	const slugs = (version: Awaited<ReturnType<typeof load>>) =>
		version.items.map((i) => i.slug);

	describe("the merge base", () => {
		it("is the fork revision when a fork merges into its parent", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [
				{ id: "cut-build-time", text: "Cut build time by half" },
			]);
			const result = await mergeBy(parent.id, child.id);
			expect(result).toMatchObject({
				targetVersionId: parent.id,
				sourceVersionName: "Tailored",
				base: { kind: "fork", revisionNumber: 1, versionName: "Main" },
				revisionNumber: 2,
				counts: { reworded: 1, added: 0, removed: 0, moved: 0 },
				conflicts: 0,
				skipped: 0,
				entries: [
					{ slug: "cut-build-time", change: "reworded", conflict: false },
				],
			});
			const merged = await load(parent.id);
			expect(merged.revision).toMatchObject({
				number: 2,
				author: "yuri",
				note: "merge of Tailored r1",
			});
			expect(merged.pending).toBe(1);
			expect(entry(merged, "cut-build-time")).toMatchObject({
				text: "Cut build time by half",
				review: "pending",
				reason: "From Tailored.",
				change: "reworded",
				overridden: ["text"],
			});
			expect(entry(merged, "cut-build-time").before).toMatchObject({
				text: "Cut build time",
			});
			// The first revision is as it was.
			expect(entry(await load(parent.id, 1), "cut-build-time").text).toBe(
				"Cut build time",
			);
			const rows = await mergeRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				target_version_id: parent.id,
				source_version_id: child.id,
			});
		});

		it("is the fork revision when a parent merges into its fork, even after the parent was edited in place", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			// The parent's revision was forked from: editing it makes a new one.
			const edited = await edit(parent.id, [
				{ id: "ran-call", text: "Ran the on-call rota" },
			]);
			expect(edited.revisions.map((r) => r.number)).toEqual([1, 2]);
			const result = await mergeBy(child.id, parent.id);
			expect(result.base).toMatchObject({ kind: "fork", revisionNumber: 1 });
			expect(result.counts.reworded).toBe(1);
			expect(entry(await load(child.id), "ran-call")).toMatchObject({
				text: "Ran the on-call rota",
				review: "pending",
				reason: "From Main.",
			});
		});

		it("brings only what is new in a second merge", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(parent.id, [{ id: "ran-call", text: "Ran the rota" }]);
			await mergeBy(child.id, parent.id);
			await accept(child.id);
			await edit(parent.id, [
				{ id: "mentored-juniors", text: "Mentored four juniors" },
			]);
			const result = await mergeBy(child.id, parent.id);
			expect(result.base.kind).toBe("merge");
			expect(result.entries).toEqual([
				{ slug: "mentored-juniors", change: "reworded", conflict: false },
			]);
			// And nothing once it is in.
			await accept(child.id);
			const again = await mergeBy(child.id, parent.id);
			expect(again.entries).toEqual([]);
			expect(again.revisionNumber).toBeNull();
		});

		it("is the nearest common ancestor for two forks of one version", async () => {
			const { main: parent } = await main();
			const a = await fork(parent.id, "Fork A");
			const b = await fork(parent.id, "Fork B");
			await edit(a.id, [{ id: "ran-call", text: "Ran the rota" }]);
			const result = await mergeBy(b.id, a.id);
			expect(result.base).toMatchObject({
				kind: "ancestor",
				revisionNumber: 1,
				versionName: "Main",
			});
			expect(result.entries).toEqual([
				{ slug: "ran-call", change: "reworded", conflict: false },
			]);
		});

		it("is the revision of the grandparent a grandchild and a sibling branch share", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Child");
			const grandchild = await fork(child.id, "Grandchild");
			await edit(grandchild.id, [{ id: "ran-call", text: "Ran the rota" }]);
			// A grandchild into its grandparent: the chain reaches it through the child.
			const result = await mergeBy(parent.id, grandchild.id);
			expect(result.base.kind).toBe("ancestor");
			expect(result.counts.reworded).toBe(1);
		});

		it("is none for two versions made apart: every difference is the source's, entries only in the target are left alone", async () => {
			const ids = await seed();
			const target = await createVersion(
				state.db,
				{ name: "Target", itemIds: [ids.name, ids.go, ids.acme] },
				NOW,
				"yuri",
			);
			const source = await createVersion(
				state.db,
				{ name: "Source", itemIds: [ids.name, ids.go, ids.rust, ids.bolt] },
				NOW,
				"yuri",
			);
			await edit(source.id, [{ id: "skill-go", weight: 7 }]);
			const result = await mergeBy(target.id, source.id);
			expect(result.base).toEqual({
				kind: "none",
				revisionNumber: null,
				versionName: null,
			});
			// Go reworded, Rust and the Bolt job with its bullet added; the Acme job
			// (only in the target) is not proposed for removal.
			expect(result.entries.map((e) => `${e.slug} ${e.change}`).sort()).toEqual(
				[
					"intern-bolt added",
					"rust added",
					"skill-go reworded",
					"wrote-scripts added",
				].sort(),
			);
			const merged = await load(target.id);
			expect(slugs(merged)).toContain("engineer-acme");
			expect(entry(merged, "engineer-acme").review).toBeNull();
			expect(entry(merged, "skill-go").weight).toBe(7);
		});

		it("is none when the recorded revision no longer exists", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [{ id: "ran-call", text: "Ran the rota" }]);
			await mergeBy(parent.id, child.id);
			// The merge row's source revision goes with the version's revision: the
			// column is set to null by hand, as the foreign key would.
			await state.client.unsafe(
				"update cv_merges set source_revision_id = null",
			);
			const result = await mergeBy(parent.id, child.id, "yuri", true);
			expect(result.base.kind).toBe("none");
		});
	});

	describe("what it brings", () => {
		it("rewords: the source's text becomes the target's edit, where it differs from the pool", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [
				{ id: "cut-build-time", text: "Cut build time by half" },
				{ id: "name", title: "name", text: "Sam R." },
			]);
			const result = await mergeBy(parent.id, child.id);
			expect(result.counts.reworded).toBe(2);
			const merged = await load(parent.id);
			expect(entry(merged, "name")).toMatchObject({
				text: "Sam R.",
				overridden: ["text"],
				review: "pending",
			});
			// An edit back to the pool's text is no edit at all.
			await accept(parent.id);
			await edit(child.id, [{ id: "name", text: "Sam Rivers" }]);
			const back = await mergeBy(parent.id, child.id);
			expect(back.entries).toEqual([
				{ slug: "name", change: "reworded", conflict: false },
			]);
			expect(entry(await load(parent.id), "name")).toMatchObject({
				text: "Sam Rivers",
				overridden: [],
			});
		});

		it("adds: a pool entry, an entry that exists only in the source and the bullets of an added parent, in the source's place", async () => {
			const { ids, main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [
				{ itemId: ids.zig },
				{ kind: "skill", title: "Elixir", weight: 4, slug: "elixir-skill" },
				{ itemId: ids.bolt },
				{ itemId: ids.bullets[3] },
			]);
			const result = await mergeBy(parent.id, child.id);
			expect(result.counts.added).toBe(4);
			const merged = await load(parent.id);
			// The same order as the source has (skills by weight).
			expect(slugs(merged)).toEqual(slugs(await load(child.id)));
			for (const slug of [
				"zig",
				"elixir-skill",
				"intern-bolt",
				"wrote-scripts",
			]) {
				expect(entry(merged, slug)).toMatchObject({
					review: "pending",
					change: "added",
					reason: "From Tailored.",
				});
			}
			// The bullet is under its parent, and the entry keys follow the source's.
			const bolt = entry(merged, "intern-bolt");
			const bullet = entry(merged, "wrote-scripts");
			expect(bullet.parentId).toBe(bolt.id);
			const sourceVersion = await load(child.id);
			expect(bolt.entryKey).toBe(entry(sourceVersion, "intern-bolt").entryKey);
			expect(entry(merged, "elixir-skill").itemId).toBeNull();
		});

		it("adds an entry after the sibling it follows in the source", async () => {
			const { ids, main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			// A new bullet in the child, second under the job.
			await edit(child.id, [
				{
					kind: "bullet",
					parentId: "engineer-acme",
					text: "Wrote the docs",
					position: 1,
					slug: "wrote-docs",
				},
			]);
			await mergeBy(parent.id, child.id);
			const bulletsOf = async (id: number) =>
				(await load(id)).items
					.filter((i) => i.kind === "bullet")
					.map((i) => i.slug);
			expect(await bulletsOf(parent.id)).toEqual(await bulletsOf(child.id));
			expect(await bulletsOf(parent.id)).toContain("wrote-docs");
			expect(ids.zig).toBeGreaterThan(0);
		});

		it("removes: an entry the source removed is marked removed and pending, with its bullets", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await removeVersionItem(state.db, child.id, "rust", LATER, "yuri");
			await removeVersionItem(
				state.db,
				child.id,
				"engineer-acme",
				LATER,
				"yuri",
			);
			const result = await mergeBy(parent.id, child.id);
			expect(result.counts.removed).toBe(5);
			const merged = await load(parent.id);
			for (const slug of [
				"rust",
				"engineer-acme",
				"cut-build-time",
				"ran-call",
				"mentored-juniors",
			]) {
				expect(entry(merged, slug)).toMatchObject({
					removed: true,
					review: "pending",
					reason: "From Tailored.",
					change: "removed",
				});
			}
			expect(entry(merged, "skill-go").removed).toBe(false);
		});

		it("moves: an entry that changed its place among its siblings follows, and one already in place is left", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			// The last bullet first.
			await edit(child.id, [{ id: "mentored-juniors", position: -1 }]);
			const result = await mergeBy(parent.id, child.id);
			expect(result.entries).toEqual([
				{ slug: "mentored-juniors", change: "moved", conflict: false },
			]);
			const merged = await load(parent.id);
			expect(
				merged.items.filter((i) => i.kind === "bullet").map((i) => i.slug),
			).toEqual(["mentored-juniors", "cut-build-time", "ran-call"]);
			expect(entry(merged, "mentored-juniors")).toMatchObject({
				review: "pending",
				change: "moved",
			});
			expect(entry(merged, "cut-build-time").review).toBeNull();
			// Again: the target is already as the source has it.
			await accept(parent.id);
			const again = await mergeBy(parent.id, child.id, "yuri", true);
			expect(again.entries).toEqual([]);
		});

		it("leaves an entry the target lacks and the source only changed", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await removeVersionItem(state.db, parent.id, "rust", LATER, "yuri");
			await edit(child.id, [{ id: "rust", weight: 2 }]);
			const result = await mergeBy(parent.id, child.id, "yuri", true);
			expect(result.entries).toEqual([]);
		});
	});

	describe("when both sides changed an entry", () => {
		it("applies the incoming text as pending, says the target had its own, and a reject gives the target's back", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(parent.id, [{ id: "ran-call", text: "Ran the pager" }]);
			await edit(child.id, [{ id: "ran-call", text: "Ran the rota" }]);
			const result = await mergeBy(parent.id, child.id);
			expect(result.conflicts).toBe(1);
			expect(result.entries).toEqual([
				{ slug: "ran-call", change: "reworded", conflict: true },
			]);
			const merged = await load(parent.id);
			expect(entry(merged, "ran-call")).toMatchObject({
				text: "Ran the rota",
				reason: "From Tailored. This version had its own text.",
			});
			expect(entry(merged, "ran-call").before?.text).toBe("Ran the pager");
			const rejected = await reviewVersion(
				state.db,
				parent.id,
				{ decisions: [{ entry: "ran-call", decision: "reject" }] },
				LATEST,
				"yuri",
			);
			expect(entry(rejected as never, "ran-call")).toMatchObject({
				text: "Ran the pager",
				review: null,
			});
			expect(rejected?.pending).toBe(0);
		});

		it("is a conflict when the target changed another field of the entry: only what the source changed is applied", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(parent.id, [{ id: "engineer-acme", period: "2020 to 2026" }]);
			await edit(child.id, [{ id: "engineer-acme", title: "Lead - Acme" }]);
			const result = await mergeBy(parent.id, child.id);
			expect(result.conflicts).toBe(1);
			// Only what the source changed is applied: the target's period stays.
			const merged = await load(parent.id);
			expect(entry(merged, "engineer-acme")).toMatchObject({
				title: "Lead - Acme",
				period: "2020 to 2026",
			});
		});
	});

	describe("changes that wait for review", () => {
		it("refuse the merge while the source has some, and are brought once reviewed", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored", "claude");
			await edit(
				child.id,
				[
					{ id: "ran-call", text: "Ran the rota", reason: "posting" },
					{ id: "cut-build-time", text: "Cut build time by half" },
				],
				"claude",
			);
			await expect(mergeBy(parent.id, child.id)).rejects.toThrow(
				"Review the 2 changes waiting in Tailored first.",
			);
			await expect(mergeBy(parent.id, child.id)).rejects.toBeInstanceOf(
				CvConflictError,
			);
			expect(await revisionCount(parent.id)).toBe(1);
			expect(await mergeRows()).toEqual([]);
			// The dry run says the same, with nothing to merge.
			const dry = await mergeBy(parent.id, child.id, "yuri", true);
			expect(dry).toMatchObject({
				blocked: "Review the 2 changes waiting in Tailored first.",
				entries: [],
				revisionNumber: null,
			});
			// Yuri reviews one; the other still blocks.
			await reviewVersion(
				state.db,
				child.id,
				{ decisions: [{ entry: "cut-build-time", decision: "accept" }] },
				LATEST,
				"yuri",
			);
			await expect(mergeBy(parent.id, child.id)).rejects.toThrow(
				"Review the 1 change waiting in Tailored first.",
			);
			await accept(child.id);
			const result = await mergeBy(parent.id, child.id);
			expect(result.blocked).toBeNull();
			// Both travel: nothing was passed over.
			expect(result.entries.map((e) => e.slug).sort()).toEqual([
				"cut-build-time",
				"ran-call",
			]);
		});

		it("refuse the merge while the target has some, and the distances still count what would come", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(
				parent.id,
				[{ id: "ran-call", text: "Ran the pager" }],
				"claude",
			);
			await edit(child.id, [{ id: "cut-build-time", text: "Cut it in half" }]);
			await expect(mergeBy(parent.id, child.id)).rejects.toThrow(
				"Review the 1 change waiting in Main first.",
			);
			const dry = await mergeBy(parent.id, child.id, "yuri", true);
			expect(dry.blocked).toBe("Review the 1 change waiting in Main first.");
			expect((await mergeDistances(state.db)).get(child.id)).toEqual({
				behindParent: 1,
				aheadOfParent: 1,
			});
		});

		it("leave alone, and report, an entry the target dropped", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await removeVersionItem(state.db, parent.id, "rust", LATER, "yuri");
			await edit(child.id, [{ id: "rust", weight: 2 }]);
			const result = await mergeBy(parent.id, child.id, "yuri", true);
			expect(result.entries).toEqual([]);
			expect(result.skipped).toBe(1);
		});
	});

	describe("the base, in both directions", () => {
		it("does not bounce text back that was merged the other way", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [{ id: "ran-call", text: "Ran the rota" }]);
			await mergeBy(parent.id, child.id);
			await accept(parent.id);
			// The fork edits again, then pulls: the parent has nothing new, and its
			// older copy of the text must not be proposed over the newer one.
			await edit(child.id, [{ id: "ran-call", text: "Ran the rota daily" }]);
			const pull = await mergeBy(child.id, parent.id);
			expect(pull.entries).toEqual([]);
			expect(pull.base.kind).toBe("merge");
			expect(entry(await load(child.id), "ran-call").text).toBe(
				"Ran the rota daily",
			);
		});

		it("still brings a change the merged side never had", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			// The parent changes one entry, the fork another, and the fork goes in.
			await edit(parent.id, [{ id: "cut-build-time", text: "Cut it in half" }]);
			await edit(child.id, [{ id: "ran-call", text: "Ran the rota" }]);
			await mergeBy(parent.id, child.id);
			await accept(parent.id);
			// The fork has not seen the parent's own change yet.
			const pull = await mergeBy(child.id, parent.id);
			expect(pull.entries).toEqual([
				{ slug: "cut-build-time", change: "reworded", conflict: false },
			]);
		});

		it("brings only what is new in a pull, a merge back and another pull", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(parent.id, [{ id: "ran-call", text: "Ran the rota" }]);
			expect((await mergeBy(child.id, parent.id)).entries).toHaveLength(1);
			await accept(child.id);
			// Back: the parent has all of it already.
			const back = await mergeBy(parent.id, child.id, "yuri", true);
			expect(back.entries).toEqual([]);
			await edit(child.id, [{ id: "mentored-juniors", text: "Mentored four" }]);
			await edit(parent.id, [{ id: "cut-build-time", text: "Cut it in half" }]);
			const again = await mergeBy(parent.id, child.id);
			expect(again.entries.map((e) => e.slug)).toEqual(["mentored-juniors"]);
			await accept(parent.id);
			const pull = await mergeBy(child.id, parent.id);
			expect(pull.entries.map((e) => e.slug)).toEqual(["cut-build-time"]);
		});
	});

	describe("with no base", () => {
		it("makes every rewording a conflict, never a silent replacement", async () => {
			const { main: parent } = await main();
			const middle = await fork(parent.id, "Middle");
			const leaf = await fork(middle.id, "Leaf");
			await deleteVersion(state.db, middle.id);
			await edit(parent.id, [{ id: "ran-call", text: "Ran the rota" }]);
			const result = await mergeBy(leaf.id, parent.id);
			expect(result.base.kind).toBe("none");
			expect(result.entries).toEqual([
				{ slug: "ran-call", change: "reworded", conflict: true },
			]);
			expect(result.conflicts).toBe(1);
			expect(entry(await load(leaf.id), "ran-call")).toMatchObject({
				text: "Ran the rota",
				reason: "From Main. This version had its own text.",
			});
		});
	});

	describe("text that differs only by pool text", () => {
		it("is not brought, not counted as a change and reported apart", async () => {
			const { ids, main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await setItemsBy(
				state.db,
				[{ id: ids.bullets[1] as number, text: "Ran the on-call rota" }],
				LATER,
				"yuri",
			);
			await refreshVersion(state.db, parent.id, LATER, "yuri");
			const result = await mergeBy(child.id, parent.id);
			expect(result.entries).toEqual([]);
			expect(result.poolOnly).toBe(1);
			expect(result.message).toMatch(/only by pool text.*Update from pool/);
			expect(result.revisionNumber).toBeNull();
			// Nothing was written as an edit.
			expect(
				(await load(child.id)).items.every((i) => i.overridden.length === 0),
			).toBe(true);
		});

		it("counts the real changes and leaves the pool text of the same merge out", async () => {
			const { ids, main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await setItemsBy(
				state.db,
				[{ id: ids.bullets[1] as number, text: "Ran the on-call rota" }],
				LATER,
				"yuri",
			);
			await refreshVersion(state.db, parent.id, LATER, "yuri");
			await edit(parent.id, [{ id: "cut-build-time", text: "Cut it in half" }]);
			const result = await mergeBy(child.id, parent.id);
			expect(result.entries.map((e) => e.slug)).toEqual(["cut-build-time"]);
			expect(result.poolOnly).toBe(1);
			expect(entry(await load(child.id), "ran-call").text).toBe("Ran on-call");
		});

		it("takes a source that dropped its own edit: the target drops its edit too", async () => {
			const { main: parent } = await main();
			await edit(parent.id, [{ id: "ran-call", text: "Ran the rota" }]);
			const child = await fork(parent.id, "Tailored");
			// The source goes back to the pool's text (null removes the edit).
			await edit(parent.id, [{ id: "ran-call", text: null }]);
			const result = await mergeBy(child.id, parent.id);
			expect(result.entries).toEqual([
				{ slug: "ran-call", change: "reworded", conflict: false },
			]);
			expect(entry(await load(child.id), "ran-call")).toMatchObject({
				text: "Ran on-call",
				overridden: [],
			});
		});

		it("leaves the flag of an edit over changed pool text as it was", async () => {
			const { ids, main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [{ id: "ran-call", text: "Ran the rota" }]);
			await setItemsBy(
				state.db,
				[{ id: ids.bullets[1] as number, text: "Ran the on-call rota" }],
				LATER,
				"yuri",
			);
			await refreshVersion(state.db, child.id, LATER, "yuri");
			expect(entry(await load(child.id), "ran-call").baseChanged).toBe(true);
			await edit(parent.id, [{ id: "ran-call", text: "Ran the pager" }]);
			await mergeBy(child.id, parent.id);
			expect(entry(await load(child.id), "ran-call")).toMatchObject({
				text: "Ran the pager",
				baseChanged: true,
			});
		});
	});

	describe("a removed parent", () => {
		it("takes the target's own bullets with it, and its removal can be accepted", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await removeVersionItem(
				state.db,
				child.id,
				"engineer-acme",
				LATER,
				"yuri",
			);
			await edit(parent.id, [
				{ id: "ran-call", text: "Ran the pager" },
				{
					kind: "bullet",
					parentId: "engineer-acme",
					text: "Only here",
					slug: "only-here",
				},
			]);
			const result = await mergeBy(parent.id, child.id);
			expect(result.entries.map((e) => `${e.slug} ${e.change}`).sort()).toEqual(
				[
					"cut-build-time removed",
					"engineer-acme removed",
					"mentored-juniors removed",
					"only-here removed",
					"ran-call removed",
				],
			);
			const merged = await load(parent.id);
			expect(merged.items.filter((i) => i.removed)).toHaveLength(5);
			const accepted = await accept(parent.id);
			expect(accepted?.pending).toBe(0);
			expect(slugs(accepted as never)).toEqual(["name", "skill-go", "rust"]);
		});
	});

	describe("rejecting a moved entry", () => {
		it("puts it back in its old place when the ids and the positions disagree", async () => {
			// Bullets made so that their ids and their order disagree.
			const [job] = await setItemsBy(
				state.db,
				[{ kind: "experience", title: "Engineer - Acme" }],
				NOW,
				"yuri",
			);
			const made = await setItemsBy(
				state.db,
				[
					{ kind: "bullet", parentId: job?.id, text: "Third one", position: 2 },
					{
						kind: "bullet",
						parentId: job?.id,
						text: "Second one",
						position: 1,
					},
					{ kind: "bullet", parentId: job?.id, text: "First one", position: 0 },
					{
						kind: "bullet",
						parentId: job?.id,
						text: "Fourth one",
						position: 3,
					},
				],
				NOW,
				"yuri",
			);
			expect(made).toHaveLength(4);
			const parent = await createVersion(
				state.db,
				{ name: "Main", itemIds: [job?.id as number] },
				NOW,
				"yuri",
			);
			const order = async (id: number) =>
				(await load(id)).items
					.filter((i) => i.kind === "bullet")
					.map((i) => i.text);
			const before = await order(parent.id);
			expect(before).toEqual([
				"First one",
				"Second one",
				"Third one",
				"Fourth one",
			]);
			const child = await fork(parent.id, "Tailored");
			// The last one goes first; the others make room.
			await edit(child.id, [
				{ id: "fourth-one", position: 0 },
				{ id: "first-one", position: 1 },
				{ id: "second-one", position: 2 },
				{ id: "third-one", position: 3 },
			]);
			const result = await mergeBy(parent.id, child.id);
			expect(result.entries).toEqual([
				{ slug: "fourth-one", change: "moved", conflict: false },
			]);
			expect(await order(parent.id)).toEqual([
				"Fourth one",
				"First one",
				"Second one",
				"Third one",
			]);
			const rejected = await reviewVersion(
				state.db,
				parent.id,
				{ decisions: [{ entry: "fourth-one", decision: "reject" }] },
				LATEST,
				"yuri",
			);
			expect(rejected?.pending).toBe(0);
			expect(
				(rejected as never as Awaited<ReturnType<typeof load>>).items
					.filter((i) => i.kind === "bullet")
					.map((i) => i.text),
			).toEqual(before);
		});
	});

	describe("nothing to merge, and a dry run", () => {
		it("makes no revision and no row, and says so", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			const result = await mergeBy(parent.id, child.id);
			expect(result).toMatchObject({
				revisionNumber: null,
				entries: [],
				counts: { reworded: 0, added: 0, removed: 0, moved: 0 },
			});
			expect(result.message).toMatch(/Nothing to merge/);
			expect(await revisionCount(parent.id)).toBe(1);
			expect(await mergeRows()).toEqual([]);
		});

		it("reports the same entries without writing", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [
				{ id: "ran-call", text: "Ran the rota" },
				{ id: "mentored-juniors", position: -1 },
			]);
			await removeVersionItem(state.db, child.id, "rust", LATER, "yuri");
			const dry = await mergeBy(parent.id, child.id, "yuri", true);
			expect(dry.dryRun).toBe(true);
			expect(dry.revisionNumber).toBeNull();
			expect(await revisionCount(parent.id)).toBe(1);
			expect(await mergeRows()).toEqual([]);
			const real = await mergeBy(parent.id, child.id);
			expect(real.revisionNumber).toBe(2);
			expect(real.entries).toEqual(dry.entries);
			expect(real.counts).toEqual(dry.counts);
		});

		it("refuses a version merged into itself and a missing version", async () => {
			const { main: parent } = await main();
			await expect(mergeBy(parent.id, parent.id)).rejects.toBeInstanceOf(
				CvInputError,
			);
			await expect(mergeBy(parent.id, 999)).rejects.toThrow(
				/No CV version 999/,
			);
			await expect(mergeBy(999, parent.id)).rejects.toThrow(
				/No CV version 999/,
			);
		});
	});

	describe("the merged entries", () => {
		it("are given back exactly when each kind of change is rejected", async () => {
			const { ids, main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [
				{ id: "ran-call", text: "Ran the rota" },
				{ id: "mentored-juniors", position: -1 },
				{ itemId: ids.zig },
			]);
			await removeVersionItem(state.db, child.id, "rust", LATER, "yuri");
			const before = await load(parent.id);
			await mergeBy(parent.id, child.id);
			const pending = (await load(parent.id)).items.filter(
				(i) => i.review === "pending",
			);
			expect(pending.map((i) => `${i.slug} ${i.change}`).sort()).toEqual([
				"mentored-juniors moved",
				"ran-call reworded",
				"rust removed",
				"zig added",
			]);
			const rejected = await reviewVersion(
				state.db,
				parent.id,
				{
					decisions: pending.map((i) => ({
						entry: i.slug,
						decision: "reject" as const,
					})),
				},
				LATEST,
				"yuri",
			);
			expect(rejected?.pending).toBe(0);
			const strip = (v: Awaited<ReturnType<typeof load>>) =>
				v.items.map((i) => [i.slug, i.text, i.weight, i.removed, i.review]);
			expect(strip(rejected as never)).toEqual(strip(before));
		});

		it("are accepted into the target: a removal deletes the entry, and the others stay", async () => {
			const { ids, main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [
				{ id: "ran-call", text: "Ran the rota" },
				{ itemId: ids.zig },
			]);
			await removeVersionItem(state.db, child.id, "rust", LATER, "yuri");
			await mergeBy(parent.id, child.id);
			const accepted = await accept(parent.id);
			expect(accepted?.pending).toBe(0);
			expect(slugs(accepted as never)).not.toContain("rust");
			expect(slugs(accepted as never)).toContain("zig");
			expect(entry(accepted as never, "ran-call").text).toBe("Ran the rota");
		});

		it("keep a pending mark through Yuri's edit of another entry, and are accepted with his text when he rewrites one", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [
				{ id: "ran-call", text: "Ran the rota" },
				{ id: "cut-build-time", text: "Cut build time by half" },
			]);
			await mergeBy(parent.id, child.id);
			const edited = await edit(parent.id, [
				{ id: "name", text: "Sam R." },
				{ id: "ran-call", text: "Ran the rota and the pager" },
			]);
			expect(entry(edited, "cut-build-time")).toMatchObject({
				review: "pending",
				reason: "From Tailored.",
			});
			expect(entry(edited, "ran-call")).toMatchObject({
				review: null,
				text: "Ran the rota and the pager",
			});
			expect(edited.pending).toBe(1);
		});

		it("keep their marks when Claude edits the version after a merge by Yuri", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [{ id: "ran-call", text: "Ran the rota" }]);
			await mergeBy(parent.id, child.id);
			const edited = await edit(
				parent.id,
				[{ id: "skill-go", weight: 4, reason: "less Go" }],
				"claude",
			);
			expect(edited.revision.author).toBe("claude");
			expect(entry(edited, "ran-call")).toMatchObject({
				review: "pending",
				reason: "From Tailored.",
			});
			expect(edited.pending).toBe(2);
		});

		it("cannot be attached while they wait", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [{ id: "ran-call", text: "Ran the rota" }]);
			await mergeBy(parent.id, child.id);
			await expect(freezeVersion(state.db, parent.id, LATEST)).rejects.toThrow(
				CvConflictError,
			);
			await accept(parent.id);
			expect(await freezeVersion(state.db, parent.id, LATEST)).not.toBeNull();
		});

		it("are a merge by Claude's too: pending, in a revision of Claude's, accepted only by Yuri", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [{ id: "ran-call", text: "Ran the rota" }]);
			const result = await mergeBy(parent.id, child.id, "claude");
			expect(result.revisionNumber).toBe(2);
			const merged = await load(parent.id);
			expect(merged.revision).toMatchObject({ author: "claude", number: 2 });
			expect(entry(merged, "ran-call")).toMatchObject({
				review: "pending",
				reason: "From Tailored.",
			});
			await expect(freezeVersion(state.db, parent.id, LATEST)).rejects.toThrow(
				/pending|wait|Claude/,
			);
			// Claude can keep editing the same revision; the pending mark stays.
			const more = await edit(
				parent.id,
				[{ id: "cut-build-time", text: "Cut it by half", reason: "speed" }],
				"claude",
			);
			expect(more.revisions).toHaveLength(2);
			expect(more.pending).toBe(2);
			const accepted = await accept(parent.id);
			expect(accepted?.pending).toBe(0);
			expect(accepted?.revision.author).toBe("yuri");
		});

		it("survive the source being deleted: the review still works and the history keeps its note", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [{ id: "ran-call", text: "Ran the rota" }]);
			await mergeBy(parent.id, child.id);
			expect((await load(parent.id)).revisions.map((r) => r.merge)).toEqual([
				null,
				{
					sourceVersionId: child.id,
					sourceVersionName: "Tailored",
					sourceRevisionNumber: 1,
				},
			]);
			expect(await deleteVersion(state.db, child.id)).toBe(true);
			const after = await load(parent.id);
			expect(after.revisions.map((r) => r.merge)).toEqual([null, null]);
			expect(after.revision.note).toBe("merge of Tailored r1");
			expect(await mergeRows()).toEqual([]);
			const rejected = await reviewVersion(
				state.db,
				parent.id,
				{ decisions: [{ entry: "ran-call", decision: "reject" }] },
				LATEST,
				"yuri",
			);
			expect(entry(rejected as never, "ran-call").text).toBe("Ran on-call");
		});

		it("are in the history of the target, which names the source and its revision", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(child.id, [{ id: "ran-call", text: "Ran the rota" }]);
			await mergeBy(parent.id, child.id);
			await edit(child.id, [{ id: "mentored-juniors", text: "Mentored four" }]);
			await accept(parent.id);
			await mergeBy(
				parent.id,
				child.id,
				"yuri",
				false,
				new Date("2026-11-23T14:00:00Z"),
			);
			const merges = (await load(parent.id)).revisions.flatMap((r) =>
				r.merge === null ? [] : [r.merge.sourceRevisionNumber],
			);
			expect(merges).toEqual([1, 2]);
		});
	});

	describe("how far a fork is from its parent", () => {
		it("counts the changes each side would bring, for every version that has a parent", async () => {
			const { main: parent } = await main();
			const child = await fork(parent.id, "Tailored");
			await edit(parent.id, [
				{ id: "ran-call", text: "Ran the rota" },
				{ id: "mentored-juniors", text: "Mentored four" },
			]);
			await edit(child.id, [
				{ id: "cut-build-time", text: "Cut build time by half" },
			]);
			const distances = await mergeDistances(state.db);
			expect(distances.get(child.id)).toEqual({
				behindParent: 2,
				aheadOfParent: 1,
			});
			expect(distances.has(parent.id)).toBe(false);
			// The counts are what a dry run says.
			const dry = await mergeBy(child.id, parent.id, "yuri", true);
			expect(dry.entries).toHaveLength(2);
		});
	});
});
