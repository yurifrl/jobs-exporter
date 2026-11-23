import { describe, expect, it } from "vitest";
import {
	CvConflictError,
	CvInputError,
	setItems as setItemsBy,
} from "./pool.ts";
import type { Author } from "./tables.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import {
	compareRevisions,
	createVersion,
	freezeVersion,
	getVersion,
	removeVersionItem,
	reviewVersion,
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

describe.skipIf(!databaseUrl)(
	"ids as one namespace, live references and copies",
	() => {
		const state = useDatabase();

		async function seed() {
			const items = await setItems(
				state.db,
				[
					{ kind: "skill", title: "Go", weight: 9 },
					{ kind: "skill", title: "Rust", weight: 5 },
					{
						kind: "experience",
						title: "Engineer - Acme",
						period: "2020 to now",
					},
					{ kind: "experience", title: "Dev - Beta", period: "2018 to 2020" },
				],
				NOW,
			);
			const [go, rust, acme, beta] = items.map((item) => item.id) as number[];
			await setItems(
				state.db,
				[
					{ kind: "bullet", parentId: acme, text: "Cut build time" },
					{ kind: "bullet", parentId: acme, text: "Ran on-call" },
					{ kind: "bullet", parentId: beta, text: "Wrote docs" },
				],
				NOW,
			);
			return {
				go: go as number,
				rust: rust as number,
				acme: acme as number,
				beta: beta as number,
			};
		}
		const make = (itemIds: number[], name = "V") =>
			createVersion(state.db, { name, itemIds }, NOW, "yuri");
		const edit = async (
			versionId: number,
			items: Parameters<typeof setVersionItems>[2],
			author: "yuri" | "claude" = "yuri",
		) => {
			const result = await setVersionItems(
				state.db,
				versionId,
				items,
				LATER,
				author,
			);
			if (!result) throw new Error("no version");
			return result;
		};

		describe("a name that two entries answer to", () => {
			/** An entry of the version only whose id was forced to a pool item's. */
			async function ambiguous() {
				const ids = await seed();
				const version = await make([ids.go]);
				const added = await edit(version.id, [
					{ kind: "skill", title: "Elixir", weight: 2 },
				]);
				await state.client.unsafe(
					"update cv_revision_items set slug = 'skill-go' where slug = 'elixir'",
				);
				const rows = added.items.map((i) => i.id);
				return { version, rows };
			}

			it("is an input error that names both, in every operation that takes a readable id", async () => {
				const { version, rows } = await ambiguous();
				const both = new RegExp(`${rows[0]} and ${rows[1]}`);
				await expect(
					edit(version.id, [{ id: "skill-go", weight: 1 }]),
				).rejects.toThrow(both);
				await expect(
					edit(version.id, [{ id: "skill-go", weight: 1 }]),
				).rejects.toThrow(CvInputError);
				await expect(
					removeVersionItem(state.db, version.id, "skill-go", LATER, "yuri"),
				).rejects.toThrow(both);
				await expect(
					edit(version.id, [
						{ kind: "bullet", parentId: "skill-go", text: "x" },
					]),
				).rejects.toThrow(both);
				// By number it still works.
				const changed = await edit(version.id, [{ id: rows[1], weight: 1 }]);
				expect(changed.items.find((i) => i.id === rows[1])?.weight).toBe(1);
			});

			it("is an input error in a review too", async () => {
				const { version, rows } = await ambiguous();
				await edit(version.id, [{ id: rows[0], weight: 3 }], "claude");
				await state.client.unsafe(
					"update cv_revision_items set slug = 'skill-go' where slug = 'elixir'",
				);
				const read = await getVersion(state.db, version.id);
				expect(read?.pending).toBeGreaterThan(0);
				await expect(
					reviewVersion(
						state.db,
						version.id,
						{ decisions: [{ entry: "skill-go", decision: "accept" }] },
						LATER,
						"yuri",
					),
				).rejects.toThrow(CvInputError);
			});
		});

		describe("a pool id and an entry's own id", () => {
			it("a new or renamed pool item cannot take the id of an entry of a version, and a generated one skips it", async () => {
				const ids = await seed();
				const version = await make([ids.go]);
				await edit(version.id, [{ kind: "skill", title: "Elixir", weight: 2 }]);
				await expect(
					setItems(
						state.db,
						[{ kind: "skill", title: "Other", weight: 1, slug: "elixir" }],
						LATER,
					),
				).rejects.toThrow(/entry of a CV version/);
				await expect(
					setItems(
						state.db,
						[{ kind: "skill", title: "Other", weight: 1, slug: "elixir" }],
						LATER,
					),
				).rejects.toThrow(CvConflictError);
				await expect(
					setItems(state.db, [{ id: ids.rust, slug: "elixir" }], LATER),
				).rejects.toThrow(CvConflictError);
				const [generated] = await setItems(
					state.db,
					[{ kind: "skill", title: "Elixir", weight: 1 }],
					LATER,
				);
				expect(generated?.slug).toBe("elixir-2");
			});

			it("a new or renamed entry cannot take the id of a pool item, and a generated one skips it", async () => {
				const ids = await seed();
				const version = await make([ids.go]);
				await expect(
					edit(version.id, [
						{ kind: "skill", title: "Elixir", weight: 2, slug: "rust" },
					]),
				).rejects.toThrow(/pool/);
				const added = await edit(version.id, [
					{ kind: "skill", title: "Rust", weight: 2 },
					{ kind: "skill", title: "Elixir", weight: 2 },
				]);
				expect(added.items.map((i) => i.slug).sort()).toEqual([
					"elixir",
					"rust-2",
					"skill-go",
				]);
				const entry = added.items.find((i) => i.slug === "elixir");
				await expect(
					edit(version.id, [{ id: entry?.id, slug: "rust" }]),
				).rejects.toThrow(CvConflictError);
			});

			it("entry-<number> is kept for entries with no id, and never generated", async () => {
				const ids = await seed();
				const version = await make([ids.go]);
				await expect(
					edit(version.id, [
						{ kind: "skill", title: "X", weight: 1, slug: "entry-12" },
					]),
				).rejects.toThrow(CvInputError);
				await expect(
					setItems(
						state.db,
						[{ kind: "skill", title: "X", weight: 1, slug: "entry-3" }],
						LATER,
					),
				).rejects.toThrow(/entry-<number>/);
				const added = await edit(version.id, [
					{ kind: "skill", title: "Entry 5", weight: 1 },
				]);
				expect(added.items.some((i) => /^entry-\d+$/.test(i.slug))).toBe(false);
				expect(added.items.some((i) => i.slug === "skill-entry-5")).toBe(true);
			});
		});

		describe("references inside one call", () => {
			it("name an entry added earlier in the call, by its readable id", async () => {
				const ids = await seed();
				const version = await make([ids.go]);
				const done = await edit(version.id, [
					{ kind: "experience", title: "Dev - Gamma", period: "2016" },
					{ kind: "bullet", parentId: "dev-gamma", text: "First" },
					{ kind: "bullet", parentId: "dev-gamma", text: "Second" },
					{ id: "dev-gamma", period: "2016 to 2018" },
					{ itemId: ids.rust },
					{ id: "rust", weight: 7 },
				]);
				const gamma = done.items.find((i) => i.slug === "dev-gamma");
				expect(gamma?.period).toBe("2016 to 2018");
				expect(
					done.items.filter((i) => i.parentId === gamma?.id).map((i) => i.text),
				).toEqual(["First", "Second"]);
				expect(done.items.find((i) => i.slug === "rust")?.weight).toBe(7);
			});

			it("still read a number as the caller saw it, after a copy", async () => {
				const ids = await seed();
				const version = await make([ids.go, ids.rust]);
				const rustRow = version.items.find((i) => i.slug === "rust")
					?.id as number;
				await freezeVersion(state.db, version.id, NOW);
				const done = await edit(version.id, [
					{ id: rustRow, weight: 6 },
					{ kind: "experience", title: "Dev - Gamma" },
					{ kind: "bullet", parentId: "dev-gamma", text: "First" },
				]);
				expect(done.revision.number).toBe(2);
				expect(done.items.find((i) => i.slug === "rust")?.weight).toBe(6);
			});
		});

		describe("copying a revision", () => {
			it("keeps each bullet under its own parent, for many entries", async () => {
				const ids = await seed();
				const version = await make([ids.go, ids.acme, ids.beta, ids.rust]);
				const parents = (
					v: NonNullable<Awaited<ReturnType<typeof getVersion>>>,
				) =>
					v.items
						.filter((i) => i.kind === "bullet")
						.map((i) => [
							i.slug,
							v.items.find((p) => p.id === i.parentId)?.slug,
						]);
				const before = parents(version);
				expect(before).toHaveLength(3);
				await freezeVersion(state.db, version.id, NOW);
				const copied = await edit(version.id, [{ id: "skill-go", weight: 1 }]);
				expect(copied.revision.number).toBe(2);
				expect(parents(copied)).toEqual(before);
				expect(copied.items.map((i) => i.entryKey)).toEqual(
					version.items.map((i) => i.entryKey),
				);
				const duplicate = await createVersion(
					state.db,
					{ name: "Copy", fromVersionId: version.id },
					LATER,
					"yuri",
				);
				expect(parents(duplicate)).toEqual(before);
			});
		});

		describe("comparing", () => {
			it("matches by entry key first, then what is left by pool item", async () => {
				const ids = await seed();
				const version = await make([ids.go, ids.rust]);
				await freezeVersion(state.db, version.id, NOW);
				await edit(version.id, [{ id: "skill-go", weight: 1 }]);
				// An entry that lost its key (made apart) still finds its pool item.
				await state.client.unsafe(
					"update cv_revision_items set entry_key = 999999 where item_id = " +
						ids.rust +
						" and revision_id = (select max(id) from cv_revisions)",
				);
				const result = await compareRevisions(state.db, version.id);
				expect(result.entries.map((e) => [e.slug, e.change])).toEqual([
					["skill-go", "reworded"],
					["rust", "moved"],
				]);
				expect(result.counts).toMatchObject({
					added: 0,
					removed: 0,
					reworded: 1,
				});
			});

			it("lists an entry left over on both sides with no pool item as removed and added", async () => {
				const ids = await seed();
				const version = await make([ids.go]);
				await edit(version.id, [{ kind: "skill", title: "Elixir", weight: 2 }]);
				await freezeVersion(state.db, version.id, NOW);
				await removeVersionItem(state.db, version.id, "elixir", LATER, "yuri");
				await edit(version.id, [{ kind: "skill", title: "Zig", weight: 2 }]);
				await state.client.unsafe(
					"update cv_revision_items set entry_key = 999998 where slug = 'zig'",
				);
				const result = await compareRevisions(state.db, version.id);
				expect(
					result.entries.filter((e) => e.change).map((e) => [e.slug, e.change]),
				).toEqual([
					["elixir", "removed"],
					["zig", "added"],
				]);
			});
		});
	},
);
