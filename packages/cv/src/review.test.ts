import { describe, expect, it } from "vitest";
import { toCv } from "./cv.ts";
import {
	CvConflictError,
	CvInputError,
	deleteItem,
	setItems as setItemsBy,
} from "./pool.ts";
import { renderText } from "./render.ts";
import type { Author } from "./tables.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import {
	createVersion,
	deleteVersion,
	freezeVersion,
	getVersion,
	removeVersionItem,
	restoreRevision,
	reviewVersion,
	setVersionItems,
	updateVersion,
} from "./versions.ts";
import { exportYaml } from "./yaml.ts";

// Most pool writes in these tests are Yuri's: the author goes last, "yuri" when not given.
const setItems = (
	db: Parameters<typeof setItemsBy>[0],
	inputs: Parameters<typeof setItemsBy>[1],
	now: Date,
	author: Author = "yuri",
) => setItemsBy(db, inputs, now, author);

const NOW = new Date("2026-11-22T10:00:00Z");
const LATER = new Date("2026-11-22T11:00:00Z");
const LATEST = new Date("2026-11-22T12:00:00Z");

describe.skipIf(!databaseUrl)("reviewing Claude's changes", () => {
	const state = useDatabase();

	/** A pool with a name, three skills and a job with two bullets. */
	async function seed() {
		const items = await setItems(
			state.db,
			[
				{ kind: "header", title: "name", text: "Sam Rivers" },
				{ kind: "skill", title: "Go", weight: 9 },
				{ kind: "skill", title: "Rust", weight: 5 },
				{ kind: "skill", title: "Zig", weight: 3 },
				{ kind: "experience", title: "Engineer - Acme", period: "2020 to now" },
			],
			NOW,
		);
		const [name, go, rust, zig, job] = items.map((item) => item.id);
		const bullets = await setItems(
			state.db,
			[
				{ kind: "bullet", parentId: job, text: "Cut build time" },
				{ kind: "bullet", parentId: job, text: "Ran on-call" },
			],
			NOW,
		);
		const [b1, b2] = bullets.map((item) => item.id);
		return {
			name: name as number,
			go: go as number,
			rust: rust as number,
			zig: zig as number,
			job: job as number,
			b1: b1 as number,
			b2: b2 as number,
		};
	}

	/** A version of Yuri's with the name, Go, Rust and the job with its bullets. */
	async function baseVersion() {
		const ids = await seed();
		const version = await createVersion(
			state.db,
			{ name: "Base", itemIds: [ids.name, ids.go, ids.rust, ids.job] },
			NOW,
			"yuri",
		);
		return { ids, version };
	}

	const edit = async (
		author: "yuri" | "claude",
		versionId: number,
		items: Parameters<typeof setVersionItems>[2],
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
	const claudeEdit = (
		versionId: number,
		items: Parameters<typeof setVersionItems>[2],
		now = LATER,
	) => edit("claude", versionId, items, now);
	const yuriEdit = (
		versionId: number,
		items: Parameters<typeof setVersionItems>[2],
		now = LATER,
	) => edit("yuri", versionId, items, now);
	const review = async (
		versionId: number,
		input: Parameters<typeof reviewVersion>[2],
		now = LATEST,
	) => {
		const result = await reviewVersion(state.db, versionId, input, now, "yuri");
		if (!result) throw new Error("no version");
		return result;
	};
	const entry = (
		version: NonNullable<Awaited<ReturnType<typeof getVersion>>>,
		slug: string,
	) => {
		const found = version.items.find((item) => item.slug === slug);
		if (!found) throw new Error(`No entry ${slug}`);
		return found;
	};
	/** The revision a revision was copied from, as the revision records it. */
	const baseOf = async (versionId: number, number: number) => {
		const [found] = await state.client.unsafe(
			`select review_base_revision_id as base from cv_revisions where version_id = ${versionId} and number = ${number}`,
		);
		return found?.base as number | null;
	};
	const revisionId = async (versionId: number, number: number) => {
		const [found] = await state.client.unsafe(
			`select id from cv_revisions where version_id = ${versionId} and number = ${number}`,
		);
		return found?.id as number;
	};

	describe("the review base", () => {
		it("is the revision a revision of Claude's was copied from, on every one, and none on Yuri's", async () => {
			const { version } = await baseVersion();
			expect(await baseOf(version.id, 1)).toBeNull();
			await claudeEdit(version.id, [{ id: "skill-go", weight: 4 }]);
			expect(await baseOf(version.id, 2)).toBe(await revisionId(version.id, 1));
			// In place again: the same.
			await claudeEdit(version.id, [{ id: "rust", weight: 2 }]);
			expect(await baseOf(version.id, 2)).toBe(await revisionId(version.id, 1));
			// Yuri's edit elsewhere copies the revision: his has none, and the pending
			// entries keep the revision they are compared with.
			const yuri = await yuriEdit(version.id, [{ id: "name", text: "Sam R." }]);
			expect(await baseOf(version.id, 3)).toBeNull();
			expect(entry(yuri, "skill-go")).toMatchObject({
				review: "pending",
				reviewBaseRevisionId: await revisionId(version.id, 1),
			});
			// Claude again: copied from Yuri's revision.
			await claudeEdit(version.id, [{ id: "name", text: "Sam Q." }]);
			expect(await baseOf(version.id, 4)).toBe(await revisionId(version.id, 3));
		});

		it("is the frozen revision a copy of Claude's was made from, and the one a version was copied from", async () => {
			const { version } = await baseVersion();
			await freezeVersion(state.db, version.id, NOW);
			await claudeEdit(version.id, [{ id: "skill-go", weight: 4 }]);
			expect(await baseOf(version.id, 2)).toBe(await revisionId(version.id, 1));
			const copy = await createVersion(
				state.db,
				{ name: "Tailored", fromVersionId: version.id },
				LATER,
				"claude",
			);
			expect(await baseOf(copy.id, 1)).toBe(await revisionId(version.id, 2));
			const byYuri = await createVersion(
				state.db,
				{ name: "Mine", fromVersionId: version.id },
				LATER,
				"yuri",
			);
			expect(await baseOf(byYuri.id, 1)).toBeNull();
		});

		it("is not set on a revision of Claude's that was not copied, so its next change makes one that is", async () => {
			const ids = await seed();
			const picked = await createVersion(
				state.db,
				{ name: "Picked", itemIds: [ids.go, ids.rust] },
				NOW,
				"claude",
			);
			expect(picked.pending).toBe(0);
			expect(await baseOf(picked.id, 1)).toBeNull();
			const edited = await claudeEdit(picked.id, [
				{ id: "skill-go", weight: 2 },
			]);
			expect(edited.revisions.map((r) => r.number)).toEqual([1, 2]);
			expect(await baseOf(picked.id, 2)).toBe(await revisionId(picked.id, 1));
			expect(edited.pending).toBe(1);
		});

		it("stays on the revision when the last pending entry is gone", async () => {
			const { version } = await baseVersion();
			await claudeEdit(version.id, [{ id: "skill-go", weight: 4 }]);
			// Back to what it was: no change, so nothing waits.
			const back = await claudeEdit(version.id, [
				{ id: "skill-go", weight: 9 },
			]);
			expect(back.pending).toBe(0);
			expect(entry(back, "skill-go")).toMatchObject({
				review: null,
				reason: null,
				reviewBaseRevisionId: null,
			});
			expect(await baseOf(version.id, 2)).toBe(await revisionId(version.id, 1));
		});
	});

	describe("Claude's changes", () => {
		it("mark a reworded entry pending with the reason, and show what it was", async () => {
			const { ids, version } = await baseVersion();
			const edited = await claudeEdit(version.id, [
				{
					id: "cut-build-time",
					text: "Cut build time by half",
					reason: "asks for speed",
				},
			]);
			expect(edited.pending).toBe(1);
			const bullet = entry(edited, "cut-build-time");
			expect(bullet).toMatchObject({
				review: "pending",
				reason: "asks for speed",
				removed: false,
				change: "reworded",
				text: "Cut build time by half",
				reviewBaseRevisionId: await revisionId(version.id, 1),
			});
			expect(bullet.before).toMatchObject({
				text: "Cut build time",
				weight: null,
				position: 0,
				parentKey: entry(edited, "engineer-acme").entryKey,
			});
			expect(bullet.itemId).toBe(ids.b1);
			expect(entry(edited, "skill-go")).toMatchObject({
				review: null,
				change: null,
				before: null,
			});
		});

		it("mark a moved entry, an added pool entry and an added entry of the version only", async () => {
			const { ids, version } = await baseVersion();
			const edited = await claudeEdit(version.id, [
				{ id: "ran-call", position: -1 },
				{ itemId: ids.zig, reason: "asks for Zig" },
				{ kind: "skill", title: "Elixir", weight: 4, reason: "posting" },
			]);
			expect(entry(edited, "ran-call")).toMatchObject({
				review: "pending",
				change: "moved",
			});
			expect(entry(edited, "zig")).toMatchObject({
				review: "pending",
				reason: "asks for Zig",
				change: "added",
				before: null,
			});
			expect(entry(edited, "elixir")).toMatchObject({
				review: "pending",
				change: "added",
			});
			expect(edited.pending).toBe(3);
		});

		it("mark a removal and the bullets of a removed parent; the render leaves them out", async () => {
			const { version } = await baseVersion();
			const removed = await removeVersionItem(
				state.db,
				version.id,
				"engineer-acme",
				LATER,
				"claude",
				"not relevant",
			);
			expect(removed?.items.map((i) => [i.slug, i.removed, i.review])).toEqual([
				["name", false, null],
				["skill-go", false, null],
				["rust", false, null],
				["engineer-acme", true, "pending"],
				["cut-build-time", true, "pending"],
				["ran-call", true, "pending"],
			]);
			expect(entry(removed as never, "engineer-acme")).toMatchObject({
				reason: "not relevant",
				change: "removed",
			});
			expect(removed?.pending).toBe(3);
			const cv = toCv(removed as never);
			expect(cv.experiences).toEqual([]);
			expect(renderText(cv)).not.toContain("Engineer - Acme");
			expect(exportYaml(removed as never)).not.toContain("Engineer");
			expect(removed?.items).toHaveLength(6);
		});

		it("delete an entry Claude added and still waits, instead of marking it removed", async () => {
			const { ids, version } = await baseVersion();
			await claudeEdit(version.id, [{ itemId: ids.zig }]);
			const gone = await removeVersionItem(
				state.db,
				version.id,
				"zig",
				LATEST,
				"claude",
			);
			expect(gone?.items.some((i) => i.slug === "zig")).toBe(false);
			expect(gone?.pending).toBe(0);
			const marked = await removeVersionItem(
				state.db,
				version.id,
				"rust",
				LATEST,
				"claude",
			);
			expect(entry(marked as never, "rust")).toMatchObject({
				removed: true,
				review: "pending",
			});
		});

		it("keep the reason only on Claude's own changes", async () => {
			const { version } = await baseVersion();
			const byYuri = await yuriEdit(version.id, [
				{ id: "skill-go", weight: 4, reason: "mine" },
			]);
			expect(entry(byYuri, "skill-go")).toMatchObject({
				reason: null,
				review: null,
			});
		});

		it("adding back an entry proposed for removal keeps it pending, with the edits sent with it", async () => {
			const { ids, version } = await baseVersion();
			await removeVersionItem(
				state.db,
				version.id,
				"rust",
				LATER,
				"claude",
				"no",
			);
			const back = await claudeEdit(version.id, [
				{ itemId: ids.rust, weight: 8, reason: "yes" },
			]);
			expect(entry(back, "rust")).toMatchObject({
				removed: false,
				review: "pending",
				weight: 8,
				change: "reworded",
			});
			// Added back as it was, it is no change at all.
			await removeVersionItem(state.db, version.id, "rust", LATEST, "claude");
			const same = await claudeEdit(
				version.id,
				[{ itemId: ids.rust, weight: 5 }],
				LATEST,
			);
			expect(entry(same, "rust")).toMatchObject({
				removed: false,
				review: null,
				reviewBaseRevisionId: null,
			});
		});

		it("an entry that is as its base again is no longer pending", async () => {
			const { version } = await baseVersion();
			await claudeEdit(version.id, [
				{ id: "cut-build-time", text: "Cut it", reason: "r" },
				{ id: "ran-call", position: -1 },
			]);
			const back = await claudeEdit(version.id, [
				{ id: "cut-build-time", text: "Cut build time" },
				{ id: "ran-call", position: 1 },
			]);
			expect(back.pending).toBe(0);
		});
	});

	describe("Yuri's edits", () => {
		it("accept a pending entry with his text, and keep an entry proposed for removal when he edits it", async () => {
			const { version } = await baseVersion();
			await claudeEdit(version.id, [
				{ id: "cut-build-time", text: "Cut it", reason: "why" },
			]);
			await removeVersionItem(
				state.db,
				version.id,
				"rust",
				LATER,
				"claude",
				"no",
			);
			const edited = await yuriEdit(version.id, [
				{ id: "cut-build-time", text: "Cut it, my way" },
				{ id: "rust", weight: 6 },
			]);
			expect(entry(edited, "cut-build-time")).toMatchObject({
				text: "Cut it, my way",
				review: null,
				reason: null,
				reviewBaseRevisionId: null,
				change: null,
			});
			expect(entry(edited, "rust")).toMatchObject({
				removed: false,
				review: null,
				weight: 6,
			});
			expect(edited.pending).toBe(0);
		});

		it("leave the mark when he only moves an entry or sends the value it has", async () => {
			const { version } = await baseVersion();
			await claudeEdit(version.id, [
				{ id: "cut-build-time", text: "Cut it", reason: "why" },
			]);
			await removeVersionItem(
				state.db,
				version.id,
				"rust",
				LATER,
				"claude",
				"no",
			);
			const edited = await yuriEdit(version.id, [
				{ id: "cut-build-time", position: 3 },
				{ id: "rust", position: 4 },
			]);
			expect(entry(edited, "cut-build-time")).toMatchObject({
				review: "pending",
				reason: "why",
			});
			expect(entry(edited, "rust")).toMatchObject({
				review: "pending",
				removed: true,
			});
			const same = await yuriEdit(version.id, [
				{ id: "cut-build-time", text: "Cut it" },
			]);
			expect(entry(same, "cut-build-time")).toMatchObject({
				review: "pending",
				reason: "why",
			});
			expect(same.pending).toBe(2);
		});

		it("delete the row when he removes an entry, pending or not", async () => {
			const { version } = await baseVersion();
			await claudeEdit(version.id, [{ id: "skill-go", weight: 2 }]);
			const removed = await removeVersionItem(
				state.db,
				version.id,
				"skill-go",
				LATEST,
				"yuri",
			);
			expect(removed?.items.some((i) => i.slug === "skill-go")).toBe(false);
			expect(removed?.pending).toBe(0);
			expect(removed?.revision.author).toBe("yuri");
		});
	});

	describe("cv.review", () => {
		/** Claude reworded, moved, added and removed one entry each. */
		async function proposal() {
			const { ids, version } = await baseVersion();
			const claude = await claudeEdit(version.id, [
				{ id: "cut-build-time", text: "Cut build time by half", reason: "r1" },
				{ id: "ran-call", position: -1, reason: "r2" },
				{ itemId: ids.zig, reason: "r3" },
			]);
			await removeVersionItem(
				state.db,
				version.id,
				"rust",
				LATER,
				"claude",
				"r4",
			);
			return { ids, version, claude };
		}

		it("accepts each kind of change", async () => {
			const { version } = await proposal();
			const done = await review(version.id, {
				decisions: [
					{ entry: "cut-build-time", decision: "accept" },
					{ entry: "ran-call", decision: "accept" },
					{ entry: "zig", decision: "accept" },
					{ entry: "rust", decision: "accept" },
				],
			});
			expect(done.pending).toBe(0);
			expect(entry(done, "cut-build-time")).toMatchObject({
				text: "Cut build time by half",
				review: null,
				reason: null,
				reviewBaseRevisionId: null,
			});
			expect(entry(done, "ran-call").position).toBe(-1);
			expect(entry(done, "zig").review).toBeNull();
			expect(done.items.some((i) => i.slug === "rust")).toBe(false);
		});

		it("rejects each kind of change, putting the entry back as it was", async () => {
			const { version } = await proposal();
			const before = await getVersion(state.db, version.id, 1);
			const done = await review(version.id, {
				decisions: [
					{ entry: "cut-build-time", decision: "reject" },
					{ entry: "ran-call", decision: "reject" },
					{ entry: "zig", decision: "reject" },
					{ entry: "rust", decision: "reject" },
				],
			});
			expect(done.pending).toBe(0);
			expect(done.items.some((i) => i.slug === "zig")).toBe(false);
			expect(entry(done, "rust")).toMatchObject({
				removed: false,
				review: null,
				reason: null,
			});
			const back = (v: typeof done) =>
				v.items.map((i) => [i.slug, i.text, i.position, i.overridden]);
			expect(back(done)).toEqual(back(before as typeof done));
		});

		it("rejects a reworded entry that exists only in the version", async () => {
			const ids = await seed();
			const version = await createVersion(
				state.db,
				{ name: "V", itemIds: [ids.job, ids.go] },
				NOW,
				"yuri",
			);
			const second = await yuriEdit(version.id, [
				{ kind: "experience", title: "Dev - Beta", period: "2018 to 2020" },
			]);
			const beta = entry(second, "dev-beta");
			await freezeVersion(state.db, version.id, LATER);
			const after = await claudeEdit(version.id, [
				{ id: beta.id, title: "Dev - Gamma", reason: "x" },
			]);
			expect(entry(after, "dev-beta")).toMatchObject({
				title: "Dev - Gamma",
				change: "reworded",
			});
			const done = await review(version.id, {
				decisions: [{ entry: "dev-beta", decision: "reject" }],
			});
			expect(entry(done, "dev-beta").title).toBe("Dev - Beta");
		});

		it("accepts all", async () => {
			const { version } = await proposal();
			const done = await review(version.id, { all: "accept" });
			expect(done.pending).toBe(0);
			expect(done.items.some((i) => i.removed)).toBe(false);
			expect(entry(done, "zig").review).toBeNull();
			const again = await review(version.id, { all: "accept" });
			expect(again.revisions).toHaveLength(done.revisions.length);
		});

		it("makes a revision of Yuri's on the first decision and leaves Claude's as it was", async () => {
			const { version } = await proposal();
			const first = await review(version.id, {
				decisions: [{ entry: "zig", decision: "accept" }],
			});
			expect(first.revisions.map((r) => [r.number, r.author])).toEqual([
				[1, "yuri"],
				[2, "claude"],
				[3, "yuri"],
			]);
			expect(first.revision.note).toBe("Yuri's edit of revision 2");
			expect(first.pending).toBe(3);
			const old = await getVersion(state.db, version.id, 2);
			expect(old?.pending).toBe(4);
			const second = await review(version.id, {
				decisions: [{ entry: "rust", decision: "reject" }],
			});
			expect(second.revisions).toHaveLength(3);
			expect(second.pending).toBe(2);
			// What is left still waits against revision 1.
			expect(entry(second, "ran-call").reviewBaseRevisionId).toBe(
				await revisionId(version.id, 1),
			);
		});

		it("approving all on a revision of Claude's with nothing pending makes a revision of Yuri's", async () => {
			const ids = await seed();
			const picked = await createVersion(
				state.db,
				{ name: "Picked", itemIds: [ids.go] },
				NOW,
				"claude",
			);
			await expect(freezeVersion(state.db, picked.id, LATER)).rejects.toThrow(
				/Claude made the newest revision/,
			);
			const approved = await review(picked.id, { all: "accept" });
			expect(approved.revisions.map((r) => [r.number, r.author])).toEqual([
				[1, "claude"],
				[2, "yuri"],
			]);
			expect(approved.revision.note).toBe("Yuri's edit of revision 1");
			const frozen = await freezeVersion(state.db, picked.id, LATEST);
			expect(frozen?.revision.frozen).toBe(true);
			// Yuri's revision: all again is no change.
			const again = await review(picked.id, { all: "accept" });
			expect(again.revisions).toHaveLength(2);
		});

		it("refuses an entry that does not wait, and one that is not there", async () => {
			const { version } = await proposal();
			await expect(
				review(version.id, {
					decisions: [{ entry: "skill-go", decision: "accept" }],
				}),
			).rejects.toThrow(CvInputError);
			await expect(
				review(version.id, {
					decisions: [{ entry: "nope-nope", decision: "accept" }],
				}),
			).rejects.toThrow(/No entry/);
			expect((await getVersion(state.db, version.id))?.revisions).toHaveLength(
				2,
			);
		});

		it("cannot reject once the review base is gone, and says to accept or edit", async () => {
			const { version } = await baseVersion();
			const copy = await createVersion(
				state.db,
				{ name: "Tailored", fromVersionId: version.id },
				LATER,
				"claude",
			);
			await claudeEdit(copy.id, [{ id: "skill-go", weight: 2 }]);
			await deleteVersion(state.db, version.id);
			await expect(
				review(copy.id, {
					decisions: [{ entry: "skill-go", decision: "reject" }],
				}),
			).rejects.toThrow(CvConflictError);
			await expect(
				review(copy.id, {
					decisions: [{ entry: "skill-go", decision: "reject" }],
				}),
			).rejects.toThrow(/accept them, or edit/);
			const accepted = await review(copy.id, { all: "accept" });
			expect(accepted.pending).toBe(0);
		});

		describe("after a partial review, each entry keeps its own base", () => {
			/**
			 * Claude r2 (from r1) changes X, Y and Z. Yuri accepts X, edits Y, adds W
			 * and leaves Z (r3). Claude changes X, Y and W again (r4, from r3).
			 */
			async function sequence() {
				const { version } = await baseVersion();
				await claudeEdit(version.id, [
					{ id: "skill-go", weight: 4, reason: "X" },
					{ id: "cut-build-time", text: "Y by Claude", reason: "Y" },
					{ id: "rust", weight: 2, reason: "Z" },
				]);
				await review(version.id, {
					decisions: [{ entry: "skill-go", decision: "accept" }],
				});
				await yuriEdit(version.id, [
					{ id: "cut-build-time", text: "Y by Yuri" },
					{ kind: "skill", title: "Elixir", weight: 3 },
				]);
				const r3 = await getVersion(state.db, version.id);
				expect(r3?.revision.number).toBe(3);
				expect(r3?.pending).toBe(1);
				const r4 = await claudeEdit(version.id, [
					{ id: "skill-go", weight: 7, reason: "X again" },
					{ id: "cut-build-time", text: "Y again", reason: "Y again" },
					{ id: "elixir", weight: 6, reason: "W" },
				]);
				return { version, r4 };
			}

			it("shows each against its own base", async () => {
				const { version, r4 } = await sequence();
				expect(r4.revision.number).toBe(4);
				const r1 = await revisionId(version.id, 1);
				const r3 = await revisionId(version.id, 3);
				expect(entry(r4, "skill-go")).toMatchObject({
					reviewBaseRevisionId: r3,
					change: "reworded",
				});
				expect(entry(r4, "skill-go").before?.weight).toBe(4);
				expect(entry(r4, "cut-build-time").before?.text).toBe("Y by Yuri");
				expect(entry(r4, "elixir")).toMatchObject({
					reviewBaseRevisionId: r3,
					change: "reworded",
				});
				expect(entry(r4, "rust")).toMatchObject({
					reviewBaseRevisionId: r1,
					change: "reworded",
				});
				expect(entry(r4, "rust").before?.weight).toBe(5);
				expect(r4.pending).toBe(4);
			});

			it("rejects each back to what it was then", async () => {
				const { version } = await sequence();
				const done = await review(version.id, {
					decisions: [
						{ entry: "cut-build-time", decision: "reject" },
						{ entry: "skill-go", decision: "reject" },
						{ entry: "elixir", decision: "reject" },
						{ entry: "rust", decision: "reject" },
					],
				});
				expect(entry(done, "cut-build-time").text).toBe("Y by Yuri");
				expect(entry(done, "skill-go").weight).toBe(4);
				// W is Yuri's: rejected, it is as in r3, not deleted.
				expect(entry(done, "elixir").weight).toBe(3);
				expect(entry(done, "rust").weight).toBe(5);
				expect(done.pending).toBe(0);
			});

			it("marks W removed when Claude removes it, instead of deleting it", async () => {
				const { version } = await sequence();
				const removed = await removeVersionItem(
					state.db,
					version.id,
					"elixir",
					LATEST,
					"claude",
				);
				expect(entry(removed as never, "elixir")).toMatchObject({
					removed: true,
					review: "pending",
				});
				const back = await review(version.id, {
					decisions: [{ entry: "elixir", decision: "reject" }],
				});
				expect(entry(back, "elixir")).toMatchObject({
					removed: false,
					weight: 3,
				});
			});
		});

		it("refuses to reject a parent Claude added when Yuri added bullets under it, and names them", async () => {
			const { version } = await baseVersion();
			await claudeEdit(version.id, [
				{ kind: "experience", title: "Dev - Beta", period: "2018" },
			]);
			await yuriEdit(version.id, [
				{ kind: "bullet", parentId: "dev-beta", text: "Yuri wrote this" },
			]);
			await expect(
				review(version.id, {
					decisions: [{ entry: "dev-beta", decision: "reject" }],
				}),
			).rejects.toThrow(/yuri-wrote/);
			await expect(
				review(version.id, {
					decisions: [{ entry: "dev-beta", decision: "reject" }],
				}),
			).rejects.toThrow(CvConflictError);
			// Accepting it is fine, and the bullet stays.
			const done = await review(version.id, {
				decisions: [{ entry: "dev-beta", decision: "accept" }],
			});
			expect(done.items.some((i) => i.slug === "yuri-wrote")).toBe(true);
		});

		it("rejects a parent Claude added together with its own bullets", async () => {
			const { version } = await baseVersion();
			await claudeEdit(version.id, [
				{ kind: "experience", title: "Dev - Beta", period: "2018" },
				{ kind: "bullet", parentId: "dev-beta", text: "Claude wrote this" },
			]);
			const done = await review(version.id, {
				decisions: [{ entry: "dev-beta", decision: "reject" }],
			});
			expect(done.items.some((i) => i.slug === "dev-beta")).toBe(false);
			expect(done.items.some((i) => i.slug === "claude-wrote")).toBe(false);
		});
	});

	describe("copies, attaching and restoring", () => {
		it("a copy of a version keeps each pending entry's own base, for either author", async () => {
			const { version } = await baseVersion();
			await claudeEdit(version.id, [
				{ id: "skill-go", weight: 4, reason: "r" },
			]);
			const r1 = await revisionId(version.id, 1);
			for (const author of ["claude", "yuri"] as const) {
				const copy = await createVersion(
					state.db,
					{ name: `Copy by ${author}`, fromVersionId: version.id },
					LATEST,
					author,
				);
				expect(entry(copy, "skill-go")).toMatchObject({
					review: "pending",
					reason: "r",
					reviewBaseRevisionId: r1,
					change: "reworded",
				});
				expect(copy.pending).toBe(1);
			}
		});

		it("a version with changes waiting is not frozen, and is after they are decided", async () => {
			const { version } = await baseVersion();
			await claudeEdit(version.id, [{ id: "skill-go", weight: 2 }]);
			await removeVersionItem(state.db, version.id, "rust", LATER, "claude");
			await expect(freezeVersion(state.db, version.id, LATEST)).rejects.toThrow(
				/2 changes wait for review/,
			);
			await review(version.id, { all: "accept" });
			const frozen = await freezeVersion(state.db, version.id, LATEST);
			expect(frozen?.revision.frozen).toBe(true);
		});

		it("restoring copies the revision exactly: marks, reasons, removals and bases come along", async () => {
			const { version } = await baseVersion();
			await claudeEdit(version.id, [
				{ id: "skill-go", weight: 2, reason: "r" },
			]);
			await removeVersionItem(
				state.db,
				version.id,
				"rust",
				LATER,
				"claude",
				"no",
			);
			await yuriEdit(version.id, [{ id: "name", text: "Sam R." }]);
			const restored = await restoreRevision(
				state.db,
				version.id,
				2,
				LATEST,
				"yuri",
			);
			expect(restored?.revision).toMatchObject({ number: 4, author: "yuri" });
			expect(restored?.pending).toBe(2);
			expect(entry(restored as never, "skill-go")).toMatchObject({
				weight: 2,
				review: "pending",
				reason: "r",
				reviewBaseRevisionId: await revisionId(version.id, 1),
			});
			expect(entry(restored as never, "rust")).toMatchObject({
				removed: true,
				review: "pending",
				reason: "no",
			});
			expect(entry(restored as never, "name").text).toBe("Sam Rivers");
			// As by Claude: a revision of Claude's, copied from the one restored.
			const byClaude = await restoreRevision(
				state.db,
				version.id,
				2,
				LATEST,
				"claude",
			);
			expect(byClaude?.pending).toBe(2);
			expect(await baseOf(version.id, 5)).toBe(await revisionId(version.id, 2));
		});
	});

	it("keeps its marks when the pool item is deleted, and updateVersion takes a brief", async () => {
		const { ids, version } = await baseVersion();
		await claudeEdit(version.id, [{ id: "skill-go", weight: 2 }]);
		await deleteItem(state.db, ids.go);
		const after = await getVersion(state.db, version.id);
		expect(entry(after as never, "skill-go")).toMatchObject({
			review: "pending",
			itemId: null,
		});
		const briefed = await updateVersion(
			state.db,
			version.id,
			{ brief: "  Wants Go and Rust.  " },
			LATEST,
			"claude",
		);
		expect(briefed?.brief).toBe("Wants Go and Rust.");
		expect(briefed?.revisions).toHaveLength(2);
		const cleared = await updateVersion(
			state.db,
			version.id,
			{ brief: null },
			LATEST,
			"claude",
		);
		expect(cleared?.brief).toBeNull();
		const made = await createVersion(
			state.db,
			{ name: "Briefed", itemIds: [ids.rust], brief: "Gaps: Zig." },
			NOW,
			"claude",
		);
		expect(made.brief).toBe("Gaps: Zig.");
	});

	it("does not let Claude change the section titles or the minimum skill weight", async () => {
		const { version } = await baseVersion();
		for (const changes of [
			{ skillsTitle: "Stack" },
			{ projectsTitle: "Work" },
			{ experienceTitle: "Jobs" },
			{ skillsMinWeight: 4 },
		]) {
			await expect(
				updateVersion(state.db, version.id, changes, LATER, "claude"),
			).rejects.toThrow(/Only Yuri changes the section titles/);
		}
		const allowed = await updateVersion(
			state.db,
			version.id,
			{ name: "Renamed", submissionId: 3, brief: "b" },
			LATER,
			"claude",
		);
		expect(allowed).toMatchObject({
			name: "Renamed",
			submissionId: 3,
			brief: "b",
		});
		expect(allowed?.revisions).toHaveLength(1);
		const byYuri = await updateVersion(
			state.db,
			version.id,
			{ skillsTitle: "Stack" },
			LATER,
			"yuri",
		);
		expect(byYuri?.revision.skillsTitle).toBe("Stack");
	});
});
