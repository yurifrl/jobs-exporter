import { describe, expect, it } from "vitest";
import { toCv } from "./cv.ts";
import {
	CvConflictError,
	CvInputError,
	CvNotFoundError,
	type ItemInput,
	type LibraryItem,
	listItems,
	setItems,
} from "./library.ts";
import { snapshotVersion } from "./snapshot.ts";
import type { Author } from "./tables.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import {
	createVersion,
	deleteVersion,
	duplicateLibraryItem,
	getVersion,
	listVersions,
	reviewVersion,
	setPicks,
	updateVersion,
} from "./versions.ts";

const NOW = new Date("2026-11-22T10:00:00Z");
const LATER = new Date("2026-11-22T11:00:00Z");

describe.skipIf(!databaseUrl)("CVs against Postgres", () => {
	const state = useDatabase();

	const mk = async (items: ItemInput[], author: Author = "yuri") =>
		setItems(state.db, items, NOW, author);
	const one = async (item: ItemInput, author: Author = "yuri") => {
		const [made] = await mk([item], author);
		return made as LibraryItem;
	};

	/** A small library, in library order within each kind. */
	async function library() {
		const [name, role] = await mk([
			{ kind: "header", title: "name", text: "Sam Rivers" },
			{ kind: "header", title: "role", text: "Platform Engineer" },
		]);
		const [summary] = await mk([
			{ kind: "summary", text: "Builds platforms." },
		]);
		const [go, rust, java] = await mk([
			{ kind: "skill", title: "Go", weight: 9 },
			{ kind: "skill", title: "Rust", weight: 5 },
			{ kind: "skill", title: "Java", weight: 2 },
		]);
		const [jobA, jobB] = await mk([
			{ kind: "experience", title: "Lead - Acme", period: "2020 to Present" },
			{ kind: "experience", title: "Dev - Beta", period: "2015 to 2020" },
		]);
		const [a1, a2, a3] = await mk([
			{
				kind: "bullet",
				parentId: jobA?.id,
				text: "Cut the build to 6 minutes",
			},
			{ kind: "bullet", parentId: jobA?.id, text: "Ran the on-call rota" },
			{ kind: "bullet", parentId: jobA?.id, text: "Mentored four people" },
		]);
		const [b1] = await mk([
			{ kind: "bullet", parentId: jobB?.id, text: "Built the sync service" },
		]);
		const [project] = await mk([{ kind: "project", title: "Anvil" }]);
		const [highlight] = await mk([
			{ kind: "highlight", title: "Tooling", text: "Wrote Anvil." },
		]);
		return {
			name: name as LibraryItem,
			role: role as LibraryItem,
			summary: summary as LibraryItem,
			go: go as LibraryItem,
			rust: rust as LibraryItem,
			java: java as LibraryItem,
			jobA: jobA as LibraryItem,
			jobB: jobB as LibraryItem,
			a1: a1 as LibraryItem,
			a2: a2 as LibraryItem,
			a3: a3 as LibraryItem,
			b1: b1 as LibraryItem,
			project: project as LibraryItem,
			highlight: highlight as LibraryItem,
		};
	}

	const cvOf = (name: string, itemIds: (number | string)[] = []) =>
		createVersion(state.db, { name, itemIds }, NOW, "yuri");
	const picks = (
		id: number,
		input: Parameters<typeof setPicks>[2],
		author: Author = "yuri",
		now = LATER,
	) => setPicks(state.db, id, input, now, author);
	const countOf = async (table: string) =>
		(await state.client.unsafe(`select count(*)::int as n from ${table}`))[0]
			?.n;
	const slugs = async (id: number) =>
		(await getVersion(state.db, id))?.items.map((item) => item.slug);
	const marks = async (id: number) =>
		(await getVersion(state.db, id))?.items.map((item) => [
			item.slug,
			item.pending,
		]);

	describe("duplicating an item", () => {
		const dup = (
			input: Parameters<typeof duplicateLibraryItem>[1],
			author: Author = "yuri",
			now = LATER,
		) => duplicateLibraryItem(state.db, input, now, author);
		const orderOf = async (kind: string) =>
			(await listItems(state.db, { kind: kind as never })).map((i) => i.slug);

		it("copies the item exactly under its whole id plus -v2, then -v3, the smallest free number", async () => {
			const w = await library();
			await setItems(
				state.db,
				[{ id: w.go.id, note: "keep", tags: ["backend", "lang"] }],
				NOW,
				"yuri",
			);
			const { item: v2 } = await dup({ id: w.go.id });
			expect(v2).toMatchObject({
				slug: `${w.go.slug}-v2`,
				kind: "skill",
				parentId: null,
				title: "Go",
				weight: 9,
				note: "keep",
				tags: ["backend", "lang"],
				contentBy: "yuri",
			});
			// Whatever the id ends with, it is appended to: no parsing, no root.
			const { item: v2v2 } = await dup({ id: v2.slug }, "claude");
			expect(v2v2).toMatchObject({
				slug: `${w.go.slug}-v2-v2`,
				contentBy: "claude",
				tags: ["backend", "lang"],
			});
			const { item: v3 } = await dup({ id: w.go.id });
			expect(v3.slug).toBe(`${w.go.slug}-v3`);
			// A gap is reused: the smallest free number.
			await setItems(
				state.db,
				[{ id: v2.id, slug: "golang-two" }],
				NOW,
				"yuri",
			);
			const { item: again } = await dup({ id: w.go.slug });
			expect(again.slug).toBe(`${w.go.slug}-v2`);
			// The id of an item that ends in -v6 is not read: it is appended to.
			const six = await one({
				kind: "summary",
				text: "Six.",
				slug: "ai-hub-v6",
			});
			expect((await dup({ id: six.id })).item.slug).toBe("ai-hub-v6-v2");
			// The original is untouched, and nothing links the two.
			const original = (await listItems(state.db)).find(
				(i) => i.id === w.go.id,
			);
			expect(original).toMatchObject({
				title: "Go",
				note: "keep",
				slug: w.go.slug,
			});
		});

		it("cuts the original part of the id at a hyphen when the result would be too long", async () => {
			const long = `${"a".repeat(30)}-${"b".repeat(29)}`;
			const root = await one({ kind: "summary", text: "Long id", slug: long });
			expect(root.slug).toHaveLength(60);
			const { item } = await dup({ id: root.id });
			// Cut at the hyphen: the first part, then the suffix.
			expect(item.slug).toBe(`${"a".repeat(30)}-v2`);
			expect(item.slug.length).toBeLessThanOrEqual(60);
			expect(item.slug.endsWith("-v2")).toBe(true);
			const { item: next } = await dup({ id: root.id });
			expect(next.slug.endsWith("-v3")).toBe(true);
			expect(next.slug.length).toBeLessThanOrEqual(60);
			const unbroken = await one({
				kind: "summary",
				text: "No hyphen",
				slug: "x".repeat(60),
			});
			expect((await dup({ id: unbroken.id })).item.slug).toBe(
				`${"x".repeat(57)}-v2`,
			);
		});

		it("copies a bullet under the same parent, and an experience or a project without its bullets", async () => {
			const w = await library();
			const { item: bullet } = await dup({ id: w.a2.id });
			expect(bullet).toMatchObject({
				kind: "bullet",
				parentId: w.jobA.id,
				text: w.a2.text,
			});
			const { item: job } = await dup({ id: w.jobA.id });
			expect(job).toMatchObject({
				kind: "experience",
				title: "Lead - Acme",
				period: "2020 to Present",
			});
			const bullets = (await listItems(state.db, { kind: "bullet" })).filter(
				(i) => i.parentId === job.id,
			);
			expect(bullets).toEqual([]);
			const { item: project } = await dup({ id: w.project.id });
			expect(project.slug).toBe(`${w.project.slug}-v2`);
		});

		it("sits directly above the original among its siblings, the later ones moving down", async () => {
			const w = await library();
			const { item } = await dup({ id: w.rust.id });
			expect(await orderOf("skill")).toEqual([
				w.go.slug,
				item.slug,
				w.rust.slug,
				w.java.slug,
			]);
			// The first of its kind: the copy goes first.
			const { item: first } = await dup({ id: w.go.id });
			expect((await orderOf("skill"))[0]).toBe(first.slug);
			// Bullets are siblings of the same parent only.
			const { item: bullet } = await dup({ id: w.a2.id });
			const order = (await listItems(state.db, { kind: "bullet" }))
				.filter((i) => i.parentId === w.jobA.id)
				.map((i) => i.slug);
			expect(order).toEqual([w.a1.slug, bullet.slug, w.a2.slug, w.a3.slug]);
			const other = (await listItems(state.db, { kind: "bullet" }))
				.filter((i) => i.parentId === w.jobB.id)
				.map((i) => [i.slug, i.position]);
			expect(other).toEqual([[w.b1.slug, w.b1.position]]);
			// Items of other kinds keep their positions.
			expect((await orderOf("summary")).length).toBe(1);
		});

		it("is picked with inVersionId directly above the original, which stays picked", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id, w.rust.id, w.java.id]);
			const { item, version } = await dup({
				id: w.rust.id,
				inVersionId: cv.id,
			});
			expect(version?.items.map((i) => [i.slug, i.pending])).toEqual([
				[w.go.slug, null],
				[item.slug, null],
				[w.rust.slug, null],
				[w.java.slug, null],
			]);
			expect(version?.needsApproval).toBe(false);
			// A second CV that picks the original is not touched.
			const other = await cvOf("Other", [w.rust.id]);
			expect(await slugs(other.id)).toEqual([w.rust.slug]);
			// The copy placed first, when the original is first.
			const { item: top, version: again } = await dup({
				id: w.go.id,
				inVersionId: cv.id,
			});
			expect(again?.items[0]?.slug).toBe(top.slug);
			expect(again?.items[1]?.slug).toBe(w.go.slug);
		});

		it("is marked added for Claude, with its reason, and the CV needs approval", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id, w.rust.id]);
			const { item, version } = await dup(
				{ id: w.rust.id, inVersionId: cv.id, reason: "The posting says Rust" },
				"claude",
			);
			expect(version?.needsApproval).toBe(true);
			expect(version?.items.map((i) => [i.slug, i.pending, i.reason])).toEqual([
				[w.go.slug, null, null],
				[item.slug, "added", "The posting says Rust"],
				[w.rust.slug, null, null],
			]);
			expect(item.contentBy).toBe("claude");
		});

		it("under a bullet's parent picks the copy among that parent's bullets", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.jobA.id, w.a1.id, w.a2.id]);
			const { item, version } = await dup({ id: w.a2.id, inVersionId: cv.id });
			expect(version?.items.map((i) => i.slug)).toEqual([
				w.jobA.slug,
				w.a1.slug,
				item.slug,
				w.a2.slug,
			]);
		});

		it("leaves a CV that does not pick the original alone, and every CV without inVersionId", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id]);
			const without = await dup({ id: w.go.id }, "claude");
			expect(without.version).toBeNull();
			expect(await slugs(cv.id)).toEqual([w.go.slug]);
			expect((await getVersion(state.db, cv.id))?.needsApproval).toBe(false);
			const result = await dup({ id: w.rust.id, inVersionId: cv.id }, "claude");
			expect(await slugs(cv.id)).toEqual([w.go.slug]);
			expect(result.version?.items.map((i) => i.slug)).toEqual([w.go.slug]);
			expect(result.version?.needsApproval).toBe(false);
			expect(await countOf("cv_picks")).toBe(1);
		});

		it("is refused for an unknown item or CV, and stores nothing", async () => {
			const w = await library();
			await expect(dup({ id: "no-such-item" })).rejects.toThrow(
				CvNotFoundError,
			);
			await expect(dup({ id: 9999 })).rejects.toThrow(CvNotFoundError);
			await expect(dup({ id: w.go.id, inVersionId: 999 })).rejects.toThrow(
				CvNotFoundError,
			);
			expect(await countOf("cv_items")).toBe(14);
		});
	});

	describe("picks", () => {
		it("adds by number or readable id, in the natural place: after the last picked sibling before it in the library, else first", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id, w.java.id]);
			await picks(cv.id, { add: [{ item: w.rust.slug }] });
			expect(await slugs(cv.id)).toEqual([w.go.slug, w.rust.slug, w.java.slug]);

			const other = await cvOf("Other", [w.rust.id]);
			await picks(other.id, { add: [{ item: w.go.id }] });
			expect(await slugs(other.id)).toEqual([w.go.slug, w.rust.slug]);
			await picks(other.id, { add: [{ item: w.java.id }] });
			expect(await slugs(other.id)).toEqual([
				w.go.slug,
				w.rust.slug,
				w.java.slug,
			]);
		});

		it("adds after a sibling it names, or first with after: null", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id, w.rust.id]);
			await picks(cv.id, { add: [{ item: w.java.id, after: w.go.slug }] });
			expect(await slugs(cv.id)).toEqual([w.go.slug, w.java.slug, w.rust.slug]);
			await picks(cv.id, {
				remove: [w.java.id],
			});
			await picks(cv.id, { add: [{ item: w.java.id, after: null }] });
			expect(await slugs(cv.id)).toEqual([w.java.slug, w.go.slug, w.rust.slug]);
			// A sibling the CV does not pick, or an item of another kind, is no place.
			const empty = await cvOf("Empty");
			await expect(
				picks(empty.id, { add: [{ item: w.java.id, after: w.go.id }] }),
			).rejects.toThrow(/cannot go after/);
			await expect(
				picks(cv.id, { add: [{ item: w.a1.id, after: w.go.id }] }),
			).rejects.toThrow(CvInputError);
		});

		it("picks the parent with a bullet, an experience without its bullets unless withBullets", async () => {
			const w = await library();
			const cv = await cvOf("Main");
			await picks(cv.id, { add: [{ item: w.a2.id }] });
			expect(await slugs(cv.id)).toEqual([w.jobA.slug, w.a2.slug]);
			await picks(cv.id, { add: [{ item: w.a1.id }, { item: w.a3.id }] });
			expect(await slugs(cv.id)).toEqual([
				w.jobA.slug,
				w.a1.slug,
				w.a2.slug,
				w.a3.slug,
			]);

			await picks(cv.id, { add: [{ item: w.jobB.id }] });
			expect(await slugs(cv.id)).toContain(w.jobB.slug);
			expect(await slugs(cv.id)).not.toContain(w.b1.slug);
			const other = await cvOf("Other");
			await picks(other.id, {
				add: [{ item: w.jobA.id, withBullets: true }],
			});
			expect(await slugs(other.id)).toEqual([
				w.jobA.slug,
				w.a1.slug,
				w.a2.slug,
				w.a3.slug,
			]);
		});

		it("removes: an experience takes its bullets with it, an unpicked item is nothing", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id, w.jobA.id, w.jobB.id]);
			await picks(cv.id, { add: [{ item: w.a1.id }, { item: w.b1.id }] });
			await picks(cv.id, { remove: [w.jobA.id, w.rust.id] });
			expect(await slugs(cv.id)).toEqual([w.go.slug, w.jobB.slug, w.b1.slug]);
			await picks(cv.id, { remove: [w.b1.slug] });
			expect(await slugs(cv.id)).toEqual([w.go.slug, w.jobB.slug]);
		});

		it("reorders the named picks among their siblings", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id, w.rust.id, w.java.id]);
			await picks(cv.id, { order: [w.java.id, w.go.slug] });
			expect(await slugs(cv.id)).toEqual([w.java.slug, w.rust.slug, w.go.slug]);
			await picks(cv.id, { order: [w.go.id, w.rust.id, w.java.id] });
			expect(await slugs(cv.id)).toEqual([w.go.slug, w.rust.slug, w.java.slug]);

			// Bullets order inside their parent, not across parents.
			await picks(cv.id, {
				add: [{ item: w.a1.id }, { item: w.a2.id }, { item: w.b1.id }],
			});
			await picks(cv.id, { order: [w.a2.id, w.a1.id] });
			expect(await slugs(cv.id)).toEqual([
				w.go.slug,
				w.rust.slug,
				w.java.slug,
				w.jobA.slug,
				w.a2.slug,
				w.a1.slug,
				w.jobB.slug,
				w.b1.slug,
			]);
			await picks(cv.id, { order: [w.jobB.id, w.jobA.id] });
			expect((await slugs(cv.id))?.slice(3)).toEqual([
				w.jobB.slug,
				w.b1.slug,
				w.jobA.slug,
				w.a2.slug,
				w.a1.slug,
			]);
		});

		it("refuses an item that does not exist, and writes nothing", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id]);
			await expect(
				picks(cv.id, { add: [{ item: w.rust.id }, { item: "nope-nope" }] }),
			).rejects.toThrow(CvNotFoundError);
			await expect(picks(cv.id, { remove: [99999] })).rejects.toThrow(
				CvNotFoundError,
			);
			expect(await slugs(cv.id)).toEqual([w.go.slug]);
			expect(await picks(999, { add: [{ item: w.go.id }] })).toBeNull();
		});
	});

	describe("Claude's changes", () => {
		it("marks an added pick, and keeps a removed one marked, each with its reason, and asks for approval", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id, w.rust.id]);
			const changed = await picks(
				cv.id,
				{
					add: [{ item: w.java.id }],
					remove: [w.rust.id],
					reason: "The posting wants Java",
				},
				"claude",
			);
			expect(changed?.needsApproval).toBe(true);
			expect(changed?.pending).toBe(2);
			expect(changed?.items.map((i) => [i.slug, i.pending, i.reason])).toEqual([
				[w.go.slug, null, null],
				[w.rust.slug, "removed", "The posting wants Java"],
				[w.java.slug, "added", "The posting wants Java"],
			]);
		});

		it("takes a bullet's parent and a removed experience's bullets along, marked the same", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.jobB.id]);
			await picks(cv.id, { add: [{ item: w.b1.id }] });
			await picks(
				cv.id,
				{ add: [{ item: w.a1.id }], reason: "fits" },
				"claude",
			);
			expect(await marks(cv.id)).toEqual([
				[w.jobA.slug, "added"],
				[w.a1.slug, "added"],
				[w.jobB.slug, null],
				[w.b1.slug, null],
			]);
			await picks(cv.id, { remove: [w.jobB.id], reason: "old" }, "claude");
			expect(await marks(cv.id)).toEqual([
				[w.jobA.slug, "added"],
				[w.a1.slug, "added"],
				[w.jobB.slug, "removed"],
				[w.b1.slug, "removed"],
			]);
		});

		it("clears a mark when it takes its change back", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id]);
			await picks(
				cv.id,
				{ add: [{ item: w.rust.id }], remove: [w.go.id] },
				"claude",
			);
			// Adding back a pending-removed pick; removing a pending-added one.
			await picks(
				cv.id,
				{ add: [{ item: w.go.id }], remove: [w.rust.id] },
				"claude",
			);
			const version = await getVersion(state.db, cv.id);
			expect(version?.items.map((i) => [i.slug, i.pending, i.reason])).toEqual([
				[w.go.slug, null, null],
			]);
			expect(version?.pending).toBe(0);
		});

		it("ends up as Yuri leaves it: his add clears a mark, his removal of a pending pick deletes it", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id, w.rust.id]);
			await picks(
				cv.id,
				{ add: [{ item: w.java.id }], remove: [w.rust.id], reason: "r" },
				"claude",
			);
			// Yuri adds what Claude added (kept, mark cleared), and adds back what
			// Claude removed.
			await picks(cv.id, { add: [{ item: w.java.id }, { item: w.rust.id }] });
			expect(await marks(cv.id)).toEqual([
				[w.go.slug, null],
				[w.rust.slug, null],
				[w.java.slug, null],
			]);
			expect((await getVersion(state.db, cv.id))?.items[2]?.reason).toBeNull();

			// Yuri removes a pending-added pick, and a pending-removed one.
			const other = await cvOf("Other", [w.go.id, w.rust.id]);
			await picks(
				other.id,
				{ add: [{ item: w.java.id }], remove: [w.rust.id] },
				"claude",
			);
			await picks(other.id, { remove: [w.java.id, w.rust.id] });
			expect(await marks(other.id)).toEqual([[w.go.slug, null]]);
		});

		it("asks for approval for any change of Claude's, and for nothing that changes nothing", async () => {
			const w = await library();
			const need = async (id: number) =>
				(await getVersion(state.db, id))?.needsApproval;
			const fresh = async (name: string) => {
				const cv = await cvOf(name, [w.go.id, w.rust.id]);
				expect(await need(cv.id)).toBe(false);
				return cv.id;
			};
			const claudeSets = async (
				change: (id: number) => Promise<unknown>,
				expected: boolean,
			) => {
				const id = await fresh(`CV ${Math.random()}`);
				await change(id);
				expect(await need(id)).toBe(expected);
			};
			await claudeSets(
				(id) => picks(id, { add: [{ item: w.java.id }] }, "claude"),
				true,
			);
			await claudeSets(
				(id) => picks(id, { remove: [w.go.id] }, "claude"),
				true,
			);
			await claudeSets(
				(id) => picks(id, { order: [w.rust.id, w.go.id] }, "claude"),
				true,
			);
			await claudeSets(
				(id) =>
					updateVersion(state.db, id, { template: "classic" }, LATER, "claude"),
				true,
			);
			await claudeSets(
				(id) =>
					updateVersion(state.db, id, { skillsTitle: "Tech" }, LATER, "claude"),
				true,
			);
			await claudeSets(
				(id) =>
					updateVersion(state.db, id, { skillsMinWeight: 4 }, LATER, "claude"),
				true,
			);
			// Not the name, the brief or the submission link, and not a no-op.
			await claudeSets(
				(id) =>
					updateVersion(
						state.db,
						id,
						{ name: `Renamed ${id}`, brief: "b", submissionId: 5 },
						LATER,
						"claude",
					),
				false,
			);
			await claudeSets(
				(id) =>
					updateVersion(state.db, id, { template: "site" }, LATER, "claude"),
				false,
			);
			await claudeSets(
				(id) =>
					picks(
						id,
						{
							add: [{ item: w.go.id }],
							remove: [w.java.id],
							order: [w.go.id, w.rust.id],
						},
						"claude",
					),
				false,
			);
			// Yuri's own changes never do.
			await claudeSets(
				(id) =>
					picks(id, { add: [{ item: w.java.id }], remove: [w.go.id] }, "yuri"),
				false,
			);
		});
	});

	describe("review", () => {
		/** Claude adds Java, removes Rust, and (with a bullet) adds a job. */
		async function proposal() {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id, w.rust.id]);
			await picks(
				cv.id,
				{
					add: [{ item: w.java.id }, { item: w.a1.id }],
					remove: [w.rust.id],
					reason: "fits",
				},
				"claude",
			);
			return { w, cv };
		}

		it("accepts an added pick and deletes a removed one", async () => {
			const { w, cv } = await proposal();
			const accepted = await reviewVersion(
				state.db,
				cv.id,
				{
					decisions: [
						{ item: w.java.id, decision: "accept" },
						{ item: w.rust.slug, decision: "accept" },
					],
				},
				LATER,
			);
			expect(accepted?.items.map((i) => [i.slug, i.pending, i.reason])).toEqual(
				[
					[w.go.slug, null, null],
					[w.java.slug, null, null],
					[w.jobA.slug, "added", "fits"],
					[w.a1.slug, "added", "fits"],
				],
			);
			// Marks are left: still waiting for Yuri.
			expect(accepted?.needsApproval).toBe(true);
		});

		it("rejects an added pick and keeps a removed one", async () => {
			const { w, cv } = await proposal();
			const rejected = await reviewVersion(
				state.db,
				cv.id,
				{
					decisions: [
						{ item: w.java.id, decision: "reject" },
						{ item: w.rust.id, decision: "reject" },
					],
				},
				LATER,
			);
			expect(rejected?.items.map((i) => [i.slug, i.pending])).toEqual([
				[w.go.slug, null],
				[w.rust.slug, null],
				[w.jobA.slug, "added"],
				[w.a1.slug, "added"],
			]);
		});

		it("clears the approval when the last mark is settled, and not before", async () => {
			const { w, cv } = await proposal();
			const first = await reviewVersion(
				state.db,
				cv.id,
				{
					decisions: [
						{ item: w.java.id, decision: "accept" },
						{ item: w.rust.id, decision: "accept" },
						{ item: w.jobA.id, decision: "accept" },
					],
				},
				LATER,
			);
			expect(first?.needsApproval).toBe(true);
			expect(first?.pending).toBe(1);
			const last = await reviewVersion(
				state.db,
				cv.id,
				{ decisions: [{ item: w.a1.id, decision: "accept" }] },
				LATER,
			);
			expect(last?.needsApproval).toBe(false);
			expect(last?.items.map((i) => i.slug)).toEqual([
				w.go.slug,
				w.java.slug,
				w.jobA.slug,
				w.a1.slug,
			]);
		});

		it("moves updatedAt only when a reject changes the CV, not for an accept (S67)", async () => {
			const { w, cv } = await proposal();
			const before = (await getVersion(state.db, cv.id))?.updatedAt;
			const accepted = await reviewVersion(
				state.db,
				cv.id,
				{ decisions: [{ item: w.java.id, decision: "accept" }] },
				LATER,
			);
			expect(accepted?.updatedAt).toEqual(before);
			const rejected = await reviewVersion(
				state.db,
				cv.id,
				{ decisions: [{ item: w.a1.id, decision: "reject" }] },
				LATER,
			);
			expect(rejected?.updatedAt).toEqual(LATER);
		});

		it("refuses an item with nothing to review, and a missing CV is null", async () => {
			const { w, cv } = await proposal();
			await expect(
				reviewVersion(
					state.db,
					cv.id,
					{ decisions: [{ item: w.go.id, decision: "accept" }] },
					LATER,
				),
			).rejects.toThrow(/nothing to review/);
			await expect(
				reviewVersion(
					state.db,
					cv.id,
					{ decisions: [{ item: w.summary.id, decision: "reject" }] },
					LATER,
				),
			).rejects.toThrow(CvInputError);
			expect(
				await reviewVersion(state.db, 999, { all: "accept" }, LATER),
			).toBeNull();
			// Nothing of the refused call changed.
			expect((await getVersion(state.db, cv.id))?.pending).toBe(4);
		});

		it("settles every mark with all: accept, and clears the approval even with none", async () => {
			const { w, cv } = await proposal();
			const done = await reviewVersion(
				state.db,
				cv.id,
				{ all: "accept" },
				LATER,
			);
			expect(done?.needsApproval).toBe(false);
			expect(done?.items.map((i) => [i.slug, i.pending])).toEqual([
				[w.go.slug, null],
				[w.java.slug, null],
				[w.jobA.slug, null],
				[w.a1.slug, null],
			]);

			// An order or a template Claude changed has no mark, but needs approval.
			const other = await cvOf("Other", [w.go.id, w.java.id]);
			await picks(other.id, { order: [w.java.id, w.go.id] }, "claude");
			await updateVersion(
				state.db,
				other.id,
				{ template: "classic" },
				LATER,
				"claude",
			);
			expect((await getVersion(state.db, other.id))?.needsApproval).toBe(true);
			const cleared = await reviewVersion(
				state.db,
				other.id,
				{ all: "accept" },
				LATER,
			);
			expect(cleared?.needsApproval).toBe(false);
			expect(cleared?.template).toBe("classic");
		});

		it("takes the bullets of a deleted parent with it", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.jobA.id]);
			await picks(cv.id, { add: [{ item: w.a1.id }, { item: w.a2.id }] });
			await picks(cv.id, { remove: [w.jobA.id], reason: "old" }, "claude");
			expect(await marks(cv.id)).toEqual([
				[w.jobA.slug, "removed"],
				[w.a1.slug, "removed"],
				[w.a2.slug, "removed"],
			]);
			// One decision on the job settles its bullets.
			const done = await reviewVersion(
				state.db,
				cv.id,
				{ decisions: [{ item: w.jobA.id, decision: "accept" }] },
				LATER,
			);
			expect(done?.items).toEqual([]);
			expect(done?.needsApproval).toBe(false);

			// Rejecting an added job deletes it and its added bullets.
			const other = await cvOf("Other");
			await picks(other.id, { add: [{ item: w.a3.id }] }, "claude");
			const rejected = await reviewVersion(
				state.db,
				other.id,
				{ decisions: [{ item: w.jobA.id, decision: "reject" }] },
				LATER,
			);
			expect(rejected?.items).toEqual([]);
		});
	});

	describe("reading", () => {
		it("shows the picked items in CV order with what the page needs", async () => {
			const w = await library();
			await setItems(
				state.db,
				[{ id: w.jobA.id, note: "check the dates" }],
				NOW,
				"yuri",
			);
			const cv = await cvOf("Main", [
				w.jobA.id,
				w.go.id,
				w.name.id,
				w.summary.id,
			]);
			await picks(cv.id, { add: [{ item: w.a2.id }, { item: w.a1.id }] });
			const { item: v2 } = await duplicateLibraryItem(
				state.db,
				{ id: w.go.id },
				NOW,
				"claude",
			);
			await cvOf("Other", [w.go.id]);
			const version = await getVersion(state.db, cv.id);
			expect(version?.items.map((i) => i.slug)).toEqual([
				w.name.slug,
				w.summary.slug,
				w.go.slug,
				w.jobA.slug,
				w.a1.slug,
				w.a2.slug,
			]);
			const go = version?.items.find((i) => i.id === w.go.id);
			expect(go).toMatchObject({
				kind: "skill",
				title: "Go",
				weight: 9,
				contentBy: "yuri",
				pending: null,
				reason: null,
				note: null,
			});
			expect(go).toMatchObject({ tags: [] });
			expect(go).not.toHaveProperty("versionOf");
			expect(go).not.toHaveProperty("otherVersions");
			expect(version?.items.find((i) => i.id === v2.id)).toBeUndefined();
			expect(go?.usedIn.map((u) => u.name)).toEqual(["Main", "Other"]);
			const job = version?.items.find((i) => i.id === w.jobA.id);
			expect(job).toMatchObject({
				note: "check the dates",
				usedIn: [{ name: "Main" }],
			});
			const bullet = version?.items.find((i) => i.id === w.a1.id);
			expect(bullet?.parentId).toBe(w.jobA.id);
			expect(await getVersion(state.db, 999)).toBeNull();
		});

		it("lists every CV by name with its counts", async () => {
			const w = await library();
			const main = await cvOf("Main", [w.go.id, w.rust.id]);
			const fork = await createVersion(
				state.db,
				{ name: "Fork", fromVersionId: main.id },
				NOW,
				"claude",
			);
			await picks(fork.id, { remove: [w.go.id] }, "claude");
			await snapshotVersion(state.db, main.id, LATER);
			const list = await listVersions(state.db);
			expect(list.map((v) => v.name)).toEqual(["Fork", "Main"]);
			const [forked, original] = list;
			expect(forked).toMatchObject({
				fromVersionId: main.id,
				fromVersionName: "Main",
				createdBy: "claude",
				needsApproval: true,
				pending: 1,
				itemCount: 1,
				sentAt: null,
				template: "site",
			});
			expect(original).toMatchObject({
				fromVersionId: null,
				fromVersionName: null,
				needsApproval: false,
				pending: 0,
				itemCount: 2,
				sentAt: LATER,
			});
		});
	});

	describe("making, forking, changing and deleting", () => {
		it("makes an empty CV, or one that picks the items in the order given", async () => {
			const w = await library();
			const empty = await cvOf("Empty");
			expect(empty).toMatchObject({
				items: [],
				template: "site",
				needsApproval: false,
				createdBy: "yuri",
				skillsTitle: "Skills",
				skillsMinWeight: 1,
				projectsTitle: "Projects",
				experienceTitle: "Professional Experience",
			});
			const ordered = await cvOf("Ordered", [
				w.java.slug,
				w.go.id,
				w.rust.id,
				w.jobB.id,
				w.jobA.id,
				w.a2.id,
			]);
			expect(ordered.items.map((i) => i.slug)).toEqual([
				w.java.slug,
				w.go.slug,
				w.rust.slug,
				w.jobB.slug,
				w.jobA.slug,
				w.a2.slug,
			]);
			const withBullets = await createVersion(
				state.db,
				{ name: "Full", itemIds: [w.jobA.id], withBullets: true },
				NOW,
				"yuri",
			);
			expect(withBullets.items.map((i) => i.slug)).toEqual([
				w.jobA.slug,
				w.a1.slug,
				w.a2.slug,
				w.a3.slug,
			]);
			await expect(
				createVersion(state.db, { name: "Bad", itemIds: [999] }, NOW, "yuri"),
			).rejects.toThrow(CvNotFoundError);
			expect((await listVersions(state.db)).map((v) => v.name)).not.toContain(
				"Bad",
			);
		});

		it("forks: the same picks with their marks, the template and the section settings", async () => {
			const w = await library();
			const main = await cvOf("Main", [w.go.id, w.rust.id]);
			await updateVersion(
				state.db,
				main.id,
				{ template: "classic", skillsTitle: "Tech", skillsMinWeight: 3 },
				LATER,
				"yuri",
			);
			await picks(
				main.id,
				{ add: [{ item: w.java.id }], reason: "x" },
				"claude",
			);
			const fork = await createVersion(
				state.db,
				{ name: "Fork", fromVersionId: main.id, brief: "for a job" },
				NOW,
				"yuri",
			);
			expect(fork).toMatchObject({
				fromVersionId: main.id,
				fromVersionName: "Main",
				template: "classic",
				skillsTitle: "Tech",
				skillsMinWeight: 3,
				brief: "for a job",
				// A fork of a CV that needs approval needs it too.
				needsApproval: true,
				createdBy: "yuri",
			});
			expect(fork.items.map((i) => [i.slug, i.pending, i.reason])).toEqual([
				[w.go.slug, null, null],
				[w.rust.slug, null, null],
				[w.java.slug, "added", "x"],
			]);
			// The fork is its own: changing it leaves the original.
			await picks(fork.id, { remove: [w.go.id] });
			expect(await slugs(main.id)).toEqual([
				w.go.slug,
				w.rust.slug,
				w.java.slug,
			]);

			const clean = await cvOf("Clean", [w.go.id]);
			const byClaude = await createVersion(
				state.db,
				{ name: "By Claude", fromVersionId: clean.id },
				NOW,
				"claude",
			);
			expect(byClaude.needsApproval).toBe(true);
			expect(byClaude.createdBy).toBe("claude");
			const byYuri = await createVersion(
				state.db,
				{ name: "By Yuri", fromVersionId: clean.id },
				NOW,
				"yuri",
			);
			expect(byYuri.needsApproval).toBe(false);
		});

		it("refuses itemIds with fromVersionId, a taken or blank name, and a missing source", async () => {
			const w = await library();
			const main = await cvOf("Main", [w.go.id]);
			await expect(
				createVersion(
					state.db,
					{ name: "X", fromVersionId: main.id, itemIds: [w.go.id] },
					NOW,
					"yuri",
				),
			).rejects.toThrow(CvInputError);
			await expect(cvOf("Main")).rejects.toThrow(CvConflictError);
			await expect(cvOf("  ")).rejects.toThrow(CvInputError);
			await expect(
				createVersion(state.db, { name: "X", fromVersionId: 999 }, NOW, "yuri"),
			).rejects.toThrow(CvNotFoundError);
			// A by-Claude empty CV needs approval; its name is trimmed.
			const made = await createVersion(
				state.db,
				{ name: "  Padded  " },
				NOW,
				"claude",
			);
			expect(made).toMatchObject({ name: "Padded", needsApproval: true });
		});

		it("changes the name, the brief, the submission link, the template and the section settings", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id]);
			const changed = await updateVersion(
				state.db,
				cv.id,
				{
					name: " Renamed ",
					brief: " Wants Go ",
					submissionId: 7,
					template: "classic",
					skillsTitle: "Tech",
					skillsMinWeight: 4,
					projectsTitle: "Work",
					experienceTitle: "History",
				},
				LATER,
				"yuri",
			);
			expect(changed).toMatchObject({
				name: "Renamed",
				brief: "Wants Go",
				submissionId: 7,
				template: "classic",
				skillsTitle: "Tech",
				skillsMinWeight: 4,
				projectsTitle: "Work",
				experienceTitle: "History",
				updatedAt: LATER,
				needsApproval: false,
			});
			const cleared = await updateVersion(
				state.db,
				cv.id,
				{ brief: " ", submissionId: null },
				LATER,
				"yuri",
			);
			expect(cleared).toMatchObject({ brief: null, submissionId: null });
			expect(
				await updateVersion(state.db, 999, { name: "x" }, LATER, "yuri"),
			).toBeNull();
		});

		it("refuses what is not valid", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id]);
			await cvOf("Taken");
			await expect(
				updateVersion(state.db, cv.id, { name: "Taken" }, LATER, "yuri"),
			).rejects.toThrow(CvConflictError);
			const bad = [
				{ name: " " },
				{ template: "fancy" as never },
				{ skillsMinWeight: 0 },
				{ skillsMinWeight: 11 },
				{ skillsMinWeight: 2.5 },
				{ skillsTitle: " " },
				{ projectsTitle: "" },
			];
			for (const changes of bad) {
				await expect(
					updateVersion(state.db, cv.id, changes, LATER, "yuri"),
					JSON.stringify(changes),
				).rejects.toThrow(CvInputError);
			}
		});

		it("deletes a CV with its picks, and leaves what was sent", async () => {
			const w = await library();
			const cv = await cvOf("Main", [w.go.id, w.jobA.id]);
			const taken = await snapshotVersion(state.db, cv.id, LATER);
			expect(await deleteVersion(state.db, cv.id)).toBe(true);
			expect(await deleteVersion(state.db, cv.id)).toBe(false);
			expect(await getVersion(state.db, cv.id)).toBeNull();
			expect(await countOf("cv_picks")).toBe(0);
			const [snapshot] = await state.client.unsafe(
				`select version_id, (select count(*)::int from cv_revision_items) as n from cv_revisions where id = ${taken?.revisionId}`,
			);
			expect(snapshot).toMatchObject({ version_id: null, n: 2 });
			// The library keeps its items.
			expect(await countOf("cv_items")).toBe(14);
		});
	});

	describe("rendering", () => {
		it("is the CV as if every mark were accepted, minus light skills, highlights and orphan bullets", async () => {
			const w = await library();
			const cv = await cvOf("Main", [
				w.name.id,
				w.go.id,
				w.rust.id,
				w.java.id,
				w.jobA.id,
				w.highlight.id,
			]);
			await picks(cv.id, { add: [{ item: w.a1.id }] });
			await updateVersion(
				state.db,
				cv.id,
				{ skillsMinWeight: 3 },
				LATER,
				"yuri",
			);
			await picks(
				cv.id,
				{ add: [{ item: w.summary.id }], remove: [w.rust.id, w.a1.id] },
				"claude",
			);
			const version = await getVersion(state.db, cv.id);
			if (!version) throw new Error("missing");
			const cvText = toCv(version);
			expect(cvText.header).toEqual({ name: "Sam Rivers" });
			expect(cvText.summaries).toEqual(["Builds platforms."]);
			// Rust is proposed away, Java is lighter than the minimum.
			expect(cvText.skills).toEqual(["Go"]);
			expect(cvText.experiences).toEqual([
				{
					title: "Lead - Acme",
					period: "2020 to Present",
					context: null,
					bullets: [],
				},
			]);
			// Highlights are never in a CV.
			expect(JSON.stringify(cvText)).not.toContain("Wrote Anvil");

			// A bullet is shown only under its picked parent.
			const orphan = toCv({
				...version,
				items: version.items.filter((i) => i.id !== w.jobA.id),
			});
			expect(orphan.experiences).toEqual([]);
			expect(JSON.stringify(orphan)).not.toContain("Cut the build");
		});
	});
});
