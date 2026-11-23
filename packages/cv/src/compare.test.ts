import { describe, expect, it } from "vitest";
import {
	CvInputError,
	CvNotFoundError,
	listItems,
	setItems as setItemsBy,
} from "./pool.ts";
import type { Author } from "./tables.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import {
	compareRevisions,
	createVersion,
	freezeVersion,
	getVersion,
	listVersions,
	refreshVersion,
	removeVersionItem,
	setVersionItems,
} from "./versions.ts";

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

describe.skipIf(!databaseUrl)(
	"comparing revisions and listing versions",
	() => {
		const state = useDatabase();

		async function seed() {
			const items = await setItems(
				state.db,
				[
					{ kind: "skill", title: "Go", weight: 9 },
					{ kind: "skill", title: "Rust", weight: 5 },
					{ kind: "skill", title: "Zig", weight: 3 },
					{
						kind: "experience",
						title: "Engineer - Acme",
						period: "2020 to now",
					},
					{ kind: "summary", text: "Platform engineer." },
				],
				NOW,
			);
			const [go, rust, zig, job, summary] = items.map((i) => i.id) as number[];
			const [b1, b2, b3] = (
				await setItems(
					state.db,
					[
						{ kind: "bullet", parentId: job, text: "Cut build time" },
						{ kind: "bullet", parentId: job, text: "Ran on-call" },
						{ kind: "bullet", parentId: job, text: "Wrote docs" },
					],
					NOW,
				)
			).map((i) => i.id) as number[];
			return {
				go: go as number,
				rust: rust as number,
				zig: zig as number,
				job: job as number,
				summary: summary as number,
				b1: b1 as number,
				b2: b2 as number,
				b3: b3 as number,
			};
		}

		const make = (
			name: string,
			itemIds: number[],
			author: "yuri" | "claude" = "yuri",
		) => createVersion(state.db, { name, itemIds }, NOW, author);
		const edit = async (
			versionId: number,
			items: Parameters<typeof setVersionItems>[2],
			author: "yuri" | "claude" = "yuri",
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
		const changes = (entries: { slug: string; change: string | null }[]) =>
			entries.filter((e) => e.change !== null).map((e) => [e.slug, e.change]);

		describe("compareRevisions", () => {
			it("compares the newest revision with the one before it, kind of change by kind", async () => {
				const ids = await seed();
				const version = await make("V", [ids.go, ids.rust, ids.job]);
				await freezeVersion(state.db, version.id, NOW);
				await edit(version.id, [
					{ id: "cut-build-time", text: "Cut build time by half" },
					{ id: "ran-call", position: -1 },
					{ itemId: ids.zig },
					{ kind: "skill", title: "Elixir", weight: 2 },
				]);
				await removeVersionItem(state.db, version.id, "rust", LATEST, "yuri");

				const result = await compareRevisions(state.db, version.id);
				expect(result.shown.revision.number).toBe(2);
				expect(result.other.revision.number).toBe(1);
				expect(changes(result.entries)).toEqual([
					["rust", "removed"],
					["zig", "added"],
					["elixir", "added"],
					["ran-call", "moved"],
					["cut-build-time", "reworded"],
				]);
				expect(result.counts).toEqual({
					added: 2,
					removed: 1,
					reworded: 1,
					moved: 1,
					fromPool: 0,
					editKept: 0,
					archived: 0,
					shown: 0,
				});
				const reworded = result.entries.find(
					(e) => e.slug === "cut-build-time",
				);
				expect(reworded?.before).toMatchObject({
					text: "Cut build time",
					position: 0,
					base: { text: "Cut build time" },
				});
				expect(result.entries.find((e) => e.slug === "zig")?.before).toBeNull();
			});

			it("puts an entry only the other side has after the sibling it followed", async () => {
				const ids = await seed();
				const version = await make("V", [ids.go, ids.rust, ids.zig, ids.job]);
				await freezeVersion(state.db, version.id, NOW);
				await removeVersionItem(state.db, version.id, "rust", LATER, "yuri");
				await removeVersionItem(
					state.db,
					version.id,
					"ran-call",
					LATER,
					"yuri",
				);
				const result = await compareRevisions(state.db, version.id);
				expect(result.entries.map((e) => [e.slug, e.change])).toEqual([
					["skill-go", null],
					["rust", "removed"],
					["zig", null],
					["engineer-acme", null],
					["cut-build-time", null],
					["ran-call", "removed"],
					["wrote-docs", null],
				]);
				// The other side's entry, with its values.
				expect(result.entries.find((e) => e.slug === "rust")).toMatchObject({
					title: "Rust",
					before: { title: "Rust" },
				});
			});

			it("puts a removed experience with its bullets where it was", async () => {
				const ids = await seed();
				const version = await make("V", [ids.go, ids.job, ids.summary]);
				await freezeVersion(state.db, version.id, NOW);
				await removeVersionItem(
					state.db,
					version.id,
					"engineer-acme",
					LATER,
					"yuri",
				);
				const result = await compareRevisions(state.db, version.id);
				expect(result.entries.map((e) => [e.slug, e.change])).toEqual([
					["platform-engineer", null],
					["skill-go", null],
					["engineer-acme", "removed"],
					["cut-build-time", "removed"],
					["ran-call", "removed"],
					["wrote-docs", "removed"],
				]);
			});

			it("shows what the pool changed as fromPool, and an edit it did not take as editKept", async () => {
				const ids = await seed();
				const version = await make("V", [ids.go, ids.rust, ids.job]);
				await edit(version.id, [{ id: "ran-call", text: "Led on-call" }]);
				await freezeVersion(state.db, version.id, NOW);
				await setItems(
					state.db,
					[
						{ id: ids.b1, text: "Cut build time by 80%" },
						{ id: ids.b2, text: "Ran the on-call rota" },
						{ id: ids.rust, weight: 7 },
					],
					LATER,
				);
				const refreshed = await refreshVersion(
					state.db,
					version.id,
					LATER,
					"yuri",
				);
				expect(refreshed?.changedUnderOverride).toHaveLength(1);
				const result = await compareRevisions(state.db, version.id);
				expect(changes(result.entries)).toEqual([
					["rust", "fromPool"],
					["cut-build-time", "fromPool"],
					["ran-call", "editKept"],
				]);
				const kept = result.entries.find((e) => e.slug === "ran-call");
				// The page can show Yuri's text beside the pool's old and new text.
				expect(kept).toMatchObject({
					text: "Led on-call",
					base: { text: "Ran the on-call rota" },
					before: { text: "Led on-call", base: { text: "Ran on-call" } },
				});
				expect(result.counts).toMatchObject({
					fromPool: 2,
					editKept: 1,
					reworded: 0,
				});
			});

			it("compares with another revision of the version, and with another version", async () => {
				const ids = await seed();
				const version = await make("V", [ids.go, ids.rust]);
				await freezeVersion(state.db, version.id, NOW);
				await edit(version.id, [{ id: "skill-go", weight: 1 }]);
				await freezeVersion(state.db, version.id, LATER);
				await edit(version.id, [{ id: "rust", weight: 2 }]);
				// Revision 3 against revision 1.
				const withFirst = await compareRevisions(state.db, version.id, {
					withRevision: 1,
				});
				expect(withFirst.other.revision.number).toBe(1);
				expect(changes(withFirst.entries)).toEqual([
					["skill-go", "reworded"],
					["rust", "reworded"],
				]);
				// An older revision against the one before it.
				const second = await compareRevisions(state.db, version.id, {
					revision: 2,
				});
				// Rust is now ahead of Go by weight: it moved.
				expect(changes(second.entries)).toEqual([
					["skill-go", "reworded"],
					["rust", "moved"],
				]);

				const copy = await createVersion(
					state.db,
					{ name: "Copy", fromVersionId: version.id },
					LATEST,
					"claude",
				);
				await edit(
					copy.id,
					[{ kind: "skill", title: "Haskell", weight: 4 }],
					"claude",
					LATEST,
				);
				const across = await compareRevisions(state.db, copy.id, {
					withVersionId: version.id,
				});
				expect(across.other).toMatchObject({
					versionId: version.id,
					versionName: "V",
				});
				expect(across.other.revision.number).toBe(3);
				expect(changes(across.entries)).toEqual([["haskell", "added"]]);
				const acrossFirst = await compareRevisions(state.db, copy.id, {
					withVersionId: version.id,
					withRevision: 1,
				});
				expect(changes(acrossFirst.entries)).toEqual([
					["skill-go", "reworded"],
					["rust", "reworded"],
					["haskell", "added"],
				]);
			});

			it("compares the first revision of a copy with the revision it was copied from", async () => {
				const ids = await seed();
				const version = await make("V", [ids.go]);
				const copy = await createVersion(
					state.db,
					{ name: "Copy", fromVersionId: version.id },
					LATER,
					"yuri",
				);
				const result = await compareRevisions(state.db, copy.id);
				expect(result.other).toMatchObject({ versionId: version.id });
				expect(result.counts).toMatchObject({
					added: 0,
					removed: 0,
					reworded: 0,
				});
				await expect(compareRevisions(state.db, version.id)).rejects.toThrow(
					CvInputError,
				);
			});

			it("matches by pool item when the two versions share no entry", async () => {
				const ids = await seed();
				const a = await make("A", [ids.go, ids.rust]);
				const b = await make("B", [ids.go, ids.zig]);
				await edit(b.id, [{ id: "skill-go", weight: 2 }]);
				const result = await compareRevisions(state.db, b.id, {
					withVersionId: a.id,
				});
				expect(changes(result.entries)).toEqual([
					["skill-go", "reworded"],
					["rust", "removed"],
					["zig", "added"],
				]);
				expect(result.entries.map((e) => e.slug)).toContain("rust");
			});

			it("says what is missing", async () => {
				const ids = await seed();
				const version = await make("V", [ids.go]);
				await expect(compareRevisions(state.db, 999)).rejects.toThrow(
					CvNotFoundError,
				);
				await expect(
					compareRevisions(state.db, version.id, { revision: 7 }),
				).rejects.toThrow(/No revision 7/);
				await expect(
					compareRevisions(state.db, version.id, { withVersionId: 999 }),
				).rejects.toThrow(CvNotFoundError);
			});

			it("shows entries proposed for removal as removed", async () => {
				const ids = await seed();
				const version = await make("V", [ids.go, ids.rust]);
				await edit(version.id, [{ id: "skill-go", weight: 1 }], "claude");
				await removeVersionItem(state.db, version.id, "rust", LATEST, "claude");
				const result = await compareRevisions(state.db, version.id);
				expect(changes(result.entries)).toEqual([
					["skill-go", "reworded"],
					["rust", "removed"],
				]);
			});
		});

		describe("getVersion", () => {
			it("counts what each revision changed, against the one before or the one copied", async () => {
				const ids = await seed();
				const base = await make("Base", [ids.go, ids.rust]);
				const copy = await createVersion(
					state.db,
					{ name: "Copy", fromVersionId: base.id },
					LATER,
					"claude",
				);
				await edit(copy.id, [{ id: "skill-go", weight: 2 }], "claude", LATEST);
				await freezeVersion(state.db, base.id, LATER).catch(() => undefined);
				const read = await getVersion(state.db, copy.id);
				expect(read?.revisions).toHaveLength(1);
				expect(read?.revisions[0]?.counts).toMatchObject({
					reworded: 1,
					added: 0,
					removed: 0,
				});
				const first = await getVersion(state.db, base.id);
				expect(first?.revisions[0]?.counts).toBeNull();
				await edit(
					base.id,
					[{ kind: "skill", title: "Haskell", weight: 4 }],
					"claude",
				);
				const two = await getVersion(state.db, base.id);
				expect(two?.revisions.map((r) => r.counts)).toEqual([
					null,
					expect.objectContaining({ added: 1, reworded: 0 }),
				]);
			});

			it("says whether the pool item is archived and in how many other versions it is", async () => {
				const ids = await seed();
				const a = await make("A", [ids.go, ids.rust]);
				await make("B", [ids.go]);
				await make("C", [ids.go]);
				await setItems(state.db, [{ id: ids.rust, archived: true }], LATER);
				const read = await getVersion(state.db, a.id);
				expect(
					read?.items.map((i) => [i.slug, i.poolArchived, i.usedIn]),
				).toEqual([
					["skill-go", false, 2],
					["rust", true, 0],
				]);
				// An entry only here has neither.
				const own = await edit(a.id, [
					{ kind: "skill", title: "Elixir", weight: 1 },
				]);
				expect(own.items.find((i) => i.slug === "elixir")).toMatchObject({
					archived: false,
					usedIn: 0,
				});
				// Another version's older revisions and entries proposed for removal do not count.
				await removeVersionItem(state.db, a.id, "skill-go", LATEST, "claude");
				const other = await getVersion(
					state.db,
					(await listVersions(state.db)).find((v) => v.name === "B")
						?.id as number,
				);
				expect(other?.items[0]?.usedIn).toBe(1);
			});

			it("adds the pool items the revision does not have with withPool", async () => {
				const ids = await seed();
				const version = await make("V", [ids.go]);
				await make("W", [ids.zig]);
				expect((await getVersion(state.db, version.id))?.pool).toBeUndefined();
				const read = await getVersion(state.db, version.id, undefined, {
					withPool: true,
				});
				expect(
					read?.pool?.map((p) => [
						p.slug,
						p.kind,
						p.parent?.slug ?? null,
						p.usedIn,
					]),
				).toEqual([
					["platform-engineer", "summary", null, 0],
					["rust", "skill", null, 0],
					["zig", "skill", null, 1],
					["engineer-acme", "experience", null, 0],
					["cut-build-time", "bullet", "engineer-acme", 0],
					["ran-call", "bullet", "engineer-acme", 0],
					["wrote-docs", "bullet", "engineer-acme", 0],
				]);
				expect(read?.pool?.[1]).toMatchObject({
					id: ids.rust,
					title: "Rust",
					weight: 5,
					archived: false,
				});
				expect(read?.pool?.[4]?.parent).toEqual({
					id: ids.job,
					slug: "engineer-acme",
				});
			});
		});

		describe("listVersions and listItems", () => {
			it("counts what waits, what was sent, what the pool changed and what changed since the copy", async () => {
				const ids = await seed();
				const base = await make("Base", [ids.go, ids.rust, ids.job]);
				const copy = await createVersion(
					state.db,
					{ name: "Copy", fromVersionId: base.id },
					LATER,
					"claude",
				);
				await edit(
					copy.id,
					[
						{ id: "skill-go", weight: 2, reason: "r" },
						{ itemId: ids.zig },
						{ id: "cut-build-time", text: "Cut it" },
					],
					"claude",
					LATEST,
				);
				await removeVersionItem(state.db, copy.id, "rust", LATEST, "claude");
				await freezeVersion(state.db, base.id, LATEST);
				await setItems(
					state.db,
					[{ id: ids.b2, text: "Ran the rota" }],
					LATEST,
				);

				const listed = await listVersions(state.db);
				const baseRow = listed.find((v) => v.name === "Base");
				const copyRow = listed.find((v) => v.name === "Copy");
				expect(baseRow).toMatchObject({
					pending: 0,
					sentRevisionNumber: 1,
					poolNewer: 1,
					changes: null,
					itemCount: 6,
				});
				expect(copyRow).toMatchObject({
					pending: 4,
					sentRevisionNumber: null,
					poolNewer: 1,
					changes: { reworded: 2, added: 1, removed: 1, moved: 0 },
					// Zig is added, Rust is proposed for removal and is not counted.
					itemCount: 6,
				});
			});

			it("says in how many versions each pool item is", async () => {
				const ids = await seed();
				await make("A", [ids.go, ids.job]);
				await make("B", [ids.go]);
				const listed = await listItems(state.db, { archived: "all" });
				const used = Object.fromEntries(listed.map((i) => [i.slug, i.usedIn]));
				expect(used).toMatchObject({
					"skill-go": 2,
					"engineer-acme": 1,
					"cut-build-time": 1,
					rust: 0,
					zig: 0,
				});
			});
		});
	},
);
