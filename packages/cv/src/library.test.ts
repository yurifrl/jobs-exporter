import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
	CvConflictError,
	CvInputError,
	CvNotFoundError,
	checkSlug,
	deleteItem,
	freeSlug,
	type ItemInput,
	listItems,
	listTags,
	normalizeTag,
	setItems as setItemsBy,
	slugFrom,
} from "./library.ts";
import type { Author } from "./tables.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import { createVersion, duplicateLibraryItem, setPicks } from "./versions.ts";

// Most pool writes in these tests are the user's: the author goes last, "user" when not given.
const setItems = (
	db: Parameters<typeof setItemsBy>[0],
	inputs: Parameters<typeof setItemsBy>[1],
	now: Date,
	author: Author = "user",
) => setItemsBy(db, inputs, now, author);

const NOW = new Date("2026-11-22T10:00:00Z");
const LATER = new Date("2026-11-22T11:00:00Z");
const LATEST = new Date("2026-11-22T12:00:00Z");

describe("readable ids", () => {
	it("makes an id from the title, else the first words of the text, else the kind", () => {
		expect(slugFrom("experience", "Tech Lead - SRE Team", null)).toBe(
			"tech-lead-sre-team",
		);
		// Common words are left out, numbers are kept, and four words are enough.
		expect(
			slugFrom("bullet", null, "Cut the deploy pipeline from 30 minutes"),
		).toBe("cut-deploy-pipeline-30");
		expect(
			slugFrom(
				"bullet",
				null,
				"Tech lead of the platform team: set direction, review designs and mentor",
			),
		).toBe("tech-lead-platform-team");
		expect(
			slugFrom(
				"bullet",
				null,
				"one two three four five six seven eight nine ten eleven",
			),
		).toBe("one-two-three-four");
		// Nothing but common words: they are used.
		expect(slugFrom("bullet", null, "To be or not to be")).toBe("be-not-be");
		expect(slugFrom("summary", null, "The of and")).toBe("the-of-and");
		expect(slugFrom("summary", null, "Líder técnico: gestão e ação!")).toBe(
			"lider-tecnico-gestao-e",
		);
		expect(slugFrom("highlight", " -- ", null)).toBe("highlight");
	});

	it("puts the kind in front of what is too short or only digits", () => {
		expect(slugFrom("skill", "Go", null)).toBe("skill-go");
		expect(slugFrom("skill", "C", null)).toBe("skill-c");
		expect(slugFrom("highlight", "2024", null)).toBe("highlight-2024");
	});

	it("cuts a long one to fit, at a word", () => {
		// At most 32 characters, cut at a hyphen.
		const slug = slugFrom(
			"experience",
			"extraordinarily responsible infrastructure engineering",
			null,
		);
		expect(slug).toBe("extraordinarily-responsible");
		const unbroken = slugFrom("experience", "x".repeat(100), null);
		expect(unbroken).toBe("x".repeat(32));
	});

	it("adds -2, -3 on a clash, and keeps the result in 60 characters", () => {
		expect(freeSlug("go-skill", new Set())).toBe("go-skill");
		expect(freeSlug("go-skill", new Set(["go-skill"]))).toBe("go-skill-2");
		expect(freeSlug("go-skill", new Set(["go-skill", "go-skill-2"]))).toBe(
			"go-skill-3",
		);
		const long = "x".repeat(60);
		const next = freeSlug(long, new Set([long]));
		expect(next).toBe(`${"x".repeat(58)}-2`);
		expect(next.length).toBe(60);
	});

	it("accepts lower case letters, digits and single hyphens, 3 to 60 characters", () => {
		for (const good of ["abc", "a-b", "tech-lead-2", "a1b", "x".repeat(60)]) {
			expect(() => checkSlug(good, "Item 1")).not.toThrow();
		}
		for (const bad of [
			"ab",
			"x".repeat(61),
			"Upper",
			"two  spaces",
			"with space",
			"double--hyphen",
			"-lead",
			"trail-",
			"under_score",
			"ação",
			"2024",
			"",
		]) {
			expect(() => checkSlug(bad, "Item 1"), bad).toThrow(CvInputError);
		}
	});
});

describe.skipIf(!databaseUrl)(
	"the library of CV items against Postgres",
	() => {
		const state = useDatabase();
		const put = (items: ItemInput[], now = NOW) =>
			setItems(state.db, items, now);

		const experience = (title: string, more: ItemInput = {}): ItemInput => ({
			kind: "experience",
			title,
			period: "01/2020 to 06/2023",
			...more,
		});

		it("creates items of every kind, positions last among siblings", async () => {
			const [name, role] = await put([
				{ kind: "header", title: "name", text: "Sam Rivers" },
				{ kind: "header", title: "role", text: "Platform Engineer" },
			]);
			expect([name?.position, role?.position]).toEqual([0, 1]);

			const [exp] = await put([experience("Engineer - Acme")]);
			const [first, second] = await put([
				{ kind: "bullet", parentId: exp?.id, text: "Built a thing" },
				{ kind: "bullet", parentId: exp?.id, text: "Ran a thing" },
			]);
			expect([first?.position, second?.position]).toEqual([0, 1]);
			const [skill] = await put([{ kind: "skill", title: "Go", weight: 9 }]);
			expect(skill).toMatchObject({
				weight: 9,
				note: null,
				createdAt: NOW,
			});
			const [other] = await put([
				{ kind: "bullet", parentId: exp?.id, text: "Third", position: 7 },
			]);
			expect(other?.position).toBe(7);
			const [again] = await put([
				{ kind: "bullet", parentId: exp?.id, text: "Fourth" },
			]);
			expect(again?.position).toBe(8);
		});

		it("trims text and stores blank text as null", async () => {
			const [item] = await put([
				experience("  Engineer - Acme  ", { text: "   ", link: " " }),
			]);
			expect(item).toMatchObject({
				title: "Engineer - Acme",
				text: null,
				link: null,
			});
		});

		it("refuses an item that lacks what its kind needs", async () => {
			const bad: [ItemInput, string][] = [
				[{ title: "x" }, "needs a kind"],
				[{ kind: "header", title: "age", text: "x" }, "one of name, role"],
				[{ kind: "header", title: "name" }, "needs a text"],
				[{ kind: "summary", text: " " }, "needs a text"],
				[{ kind: "skill", title: "Go" }, "needs a weight"],
				[{ kind: "skill", title: "Go", weight: 11 }, "from 1 to 10"],
				[{ kind: "skill", title: "Go", weight: 0 }, "from 1 to 10"],
				[{ kind: "skill", title: "Go", weight: 2.5 }, "from 1 to 10"],
				[{ kind: "experience" }, "needs a title"],
				[{ kind: "bullet", text: "x" }, "needs a parentId"],
				[{ kind: "summary", text: "x", parentId: 1 }, "only a bullet"],
			];
			for (const [input, message] of bad) {
				await expect(put([input]), JSON.stringify(input)).rejects.toThrow(
					message,
				);
			}
			await expect(put([{ kind: "nope" as never }])).rejects.toThrow(
				CvInputError,
			);
		});

		it("keeps a bullet under an experience or a project only", async () => {
			const [summary, project] = await put([
				{ kind: "summary", text: "A paragraph" },
				{ kind: "project", title: "Tool" },
			]);
			await expect(
				put([{ kind: "bullet", parentId: summary?.id, text: "x" }]),
			).rejects.toThrow("not a summary");
			await expect(
				put([{ kind: "bullet", parentId: 999, text: "x" }]),
			).rejects.toThrow(CvNotFoundError);
			const [ok] = await put([
				{ kind: "bullet", parentId: project?.id, text: "x" },
			]);
			expect(ok?.parentId).toBe(project?.id);
		});

		it("writes nothing when one item of the call is bad", async () => {
			await expect(
				put([
					{ kind: "summary", text: "kept?" },
					{ kind: "skill", title: "x" },
				]),
			).rejects.toThrow("Item 2");
			expect(await listItems(state.db)).toEqual([]);
		});

		it("changes an item, null clears, nothing changes when nothing differs", async () => {
			const [item] = await put([
				{ kind: "project", title: "Tool", link: "https://example.com/tool" },
			]);
			const id = item?.id as number;

			const [same] = await put([{ id, title: "Tool" }], LATER);
			expect(same?.updatedAt).toEqual(NOW);

			const [changed] = await put(
				[{ id, link: null, text: "A tool", note: "why" }],
				LATER,
			);
			expect(changed).toMatchObject({
				link: null,
				text: "A tool",
				note: "why",
				updatedAt: LATER,
				createdAt: NOW,
			});
			await expect(put([{ id, title: null }])).rejects.toThrow("needs a title");
			await expect(put([{ id, kind: "skill" }])).rejects.toThrow(
				"never changes",
			);
			await expect(put([{ id: 999, title: "x" }])).rejects.toThrow(
				CvNotFoundError,
			);
		});

		it("moves a bullet to another parent, but only a bullet has one", async () => {
			const [a, b, summary] = await put([
				experience("A - X"),
				experience("B - Y"),
				{ kind: "summary", text: "s" },
			]);
			const [bullet] = await put([
				{ kind: "bullet", parentId: a?.id, text: "x" },
			]);
			const [moved] = await put([{ id: bullet?.id, parentId: b?.id }]);
			expect(moved?.parentId).toBe(b?.id);
			await expect(
				put([{ id: bullet?.id, parentId: summary?.id }]),
			).rejects.toThrow("not a summary");
			await expect(put([{ id: a?.id, parentId: b?.id }])).rejects.toThrow(
				"only a bullet",
			);
		});

		it("lists by kind order, and only one kind when asked", async () => {
			const [exp] = await put([experience("Engineer - Acme")]);
			await put([
				{ kind: "bullet", parentId: exp?.id, text: "b" },
				{ kind: "skill", title: "Go", weight: 5 },
				{ kind: "summary", text: "s" },
				{ kind: "skill", title: "Old", weight: 1 },
				{ kind: "header", title: "name", text: "Sam" },
			]);
			const kinds = async (query: Parameters<typeof listItems>[1]) =>
				(await listItems(state.db, query)).map((i) => i.kind);
			expect(await kinds({})).toEqual([
				"header",
				"summary",
				"skill",
				"skill",
				"experience",
				"bullet",
			]);
			const skills = await listItems(state.db, { kind: "skill" });
			expect(skills.map((s) => s.title)).toEqual(["Go", "Old"]);
		});

		it("lists the CVs that pick an item by name, and the items a CV does not pick", async () => {
			const [go, rust, java] = await put([
				{ kind: "skill", title: "Go", weight: 9 },
				{ kind: "skill", title: "Rust", weight: 5 },
				{ kind: "skill", title: "Java", weight: 3 },
			]);
			const zed = await createVersion(
				state.db,
				{ name: "Zed", itemIds: [go?.id as number, rust?.id as number] },
				NOW,
				"user",
			);
			const alpha = await createVersion(
				state.db,
				{ name: "Alpha", itemIds: [go?.id as number] },
				NOW,
				"user",
			);
			const listed = await listItems(state.db);
			const byTitle = (title: string) => listed.find((i) => i.title === title);
			expect(byTitle("Go")?.usedIn).toEqual([
				{ id: alpha.id, name: "Alpha" },
				{ id: zed.id, name: "Zed" },
			]);
			expect(byTitle("Rust")?.usedIn).toEqual([{ id: zed.id, name: "Zed" }]);
			expect(byTitle("Java")?.usedIn).toEqual([]);

			const rest = await listItems(state.db, { notInVersionId: zed.id });
			expect(rest.map((i) => i.id)).toEqual([java?.id]);
			const restOfAlpha = await listItems(state.db, {
				notInVersionId: alpha.id,
			});
			expect(restOfAlpha.map((i) => i.title)).toEqual(["Rust", "Java"]);
			expect(
				await listItems(state.db, { notInVersionId: zed.id, kind: "header" }),
			).toEqual([]);
		});

		it("deletes an item with its bullets", async () => {
			const [exp] = await put([experience("Engineer - Acme")]);
			await put([{ kind: "bullet", parentId: exp?.id, text: "b" }]);
			expect(await deleteItem(state.db, exp?.id as number)).toBe(true);
			expect(await listItems(state.db)).toEqual([]);
			expect(await deleteItem(state.db, exp?.id as number)).toBe(false);
		});

		it("refuses to delete an item a CV picks, or one of whose bullets a CV picks, naming the CVs", async () => {
			const [exp] = await put([experience("Engineer - Acme")]);
			const [bullet] = await put([
				{ kind: "bullet", parentId: exp?.id, text: "b" },
			]);
			const [skill] = await put([{ kind: "skill", title: "Go", weight: 5 }]);
			const cv = await createVersion(
				state.db,
				{ name: "Main", itemIds: [skill?.id as number] },
				NOW,
				"user",
			);
			await setPicks(
				state.db,
				cv.id,
				{ add: [{ item: bullet?.id as number }] },
				NOW,
				"user",
			);
			const other = await createVersion(
				state.db,
				{ name: "Other", itemIds: [skill?.id as number] },
				NOW,
				"user",
			);
			await expect(deleteItem(state.db, skill?.id as number)).rejects.toThrow(
				/"Main", "Other"/,
			);
			await expect(deleteItem(state.db, skill?.id as number)).rejects.toThrow(
				CvConflictError,
			);
			// The experience is picked with its bullet's parent.
			await expect(deleteItem(state.db, "engineer-acme")).rejects.toThrow(
				/"Main"/,
			);
			await setPicks(
				state.db,
				cv.id,
				{ remove: [exp?.id as number, skill?.id as number] },
				NOW,
				"user",
			);
			await setPicks(
				state.db,
				other.id,
				{ remove: [skill?.id as number] },
				NOW,
				"user",
			);
			expect(await deleteItem(state.db, skill?.id as number)).toBe(true);
			expect(await deleteItem(state.db, exp?.id as number)).toBe(true);
		});

		describe("an AI caller", () => {
			const claude = (items: ItemInput[]) =>
				setItems(state.db, items, LATER, "claude");

			it("may create items, change a note or a position, or send what is already there", async () => {
				const [skill] = await put([{ kind: "skill", title: "Go", weight: 9 }]);
				const [made] = await claude([
					{ kind: "skill", title: "Rust", weight: 5, note: "new" },
				]);
				expect(made).toMatchObject({ contentBy: "claude", note: "new" });
				const [changed] = await claude([
					{ id: skill?.id, note: "why", position: 4 },
				]);
				expect(changed).toMatchObject({
					note: "why",
					position: 4,
					contentBy: "user",
				});
				const [same] = await claude([
					{ id: skill?.id, title: "Go", weight: 9, slug: skill?.slug },
				]);
				expect(same?.updatedAt).toEqual(changed?.updatedAt);
			});

			it("is refused what an item of the user's says, and any id or parent, with a word on duplicating", async () => {
				const [a, b] = await put([experience("A - X"), experience("B - Y")]);
				const [bullet] = await put([
					{ kind: "bullet", parentId: a?.id, text: "x" },
					{ kind: "bullet", parentId: a?.id, text: "y" },
				]);
				const [skill] = await put([
					{ kind: "skill", title: "Go", weight: 9, link: "https://x.example" },
				]);
				const refusedContent: ItemInput[] = [
					{ id: skill?.id, title: "Golang" },
					{ id: skill?.id, weight: 8 },
					{ id: skill?.id, link: null },
					{ id: bullet?.id, text: "other" },
					{ id: a?.id, period: "2020" },
				];
				for (const input of refusedContent) {
					await expect(claude([input]), JSON.stringify(input)).rejects.toThrow(
						/cv\.duplicateItem/,
					);
				}
				const refusedPlace: ItemInput[] = [
					{ id: skill?.id, slug: "golang" },
					{ id: bullet?.id, parentId: b?.id },
				];
				for (const input of refusedPlace) {
					await expect(claude([input]), JSON.stringify(input)).rejects.toThrow(
						CvInputError,
					);
				}
				await expect(claude([input0(skill?.id)])).resolves.toBeDefined();
			});

			it("may change the content of an item it wrote itself, until the user edits or reads it, but never its id or parent", async () => {
				const [a, b] = await put([experience("A - X"), experience("B - Y")]);
				const [mine] = await claude([
					{ kind: "bullet", parentId: a?.id, text: "Claude's words" },
				]);
				const [edited] = await claude([{ id: mine?.id, text: "Better words" }]);
				expect(edited).toMatchObject({
					text: "Better words",
					contentBy: "claude",
				});
				await expect(
					claude([{ id: mine?.id, slug: "other-id-here" }]),
				).rejects.toThrow(CvInputError);
				await expect(
					claude([{ id: mine?.id, parentId: b?.id }]),
				).rejects.toThrow(CvInputError);
				// The user marks it as read: it is theirs now.
				await put([{ id: mine?.id, reviewed: true }]);
				await expect(claude([{ id: mine?.id, text: "Again" }])).rejects.toThrow(
					/cv\.duplicateItem/,
				);
			});

			const input0 = (id: number | undefined): ItemInput => ({
				id,
				note: "ok",
			});

			it("cannot mark a text as read", async () => {
				const [skill] = await put([{ kind: "skill", title: "Go", weight: 9 }]);
				await expect(
					claude([{ id: skill?.id, reviewed: true }]),
				).rejects.toThrow(/only the user/);
			});
		});

		describe("who wrote the content", () => {
			it("is whoever creates the item; the user's edit or a mark as read makes it theirs; a rename, a note or a position leave it", async () => {
				const [made] = await setItems(
					state.db,
					[{ kind: "summary", text: "Claude's words" }],
					NOW,
					"claude",
				);
				expect(made?.contentBy).toBe("claude");
				const id = made?.id as number;
				const [renamed] = await put([
					{ id, slug: "claude-summary", note: "n", position: 3 },
				]);
				expect(renamed?.contentBy).toBe("claude");
				const [read] = await put([{ id, reviewed: true }]);
				expect(read?.contentBy).toBe("user");

				const [again] = await setItems(
					state.db,
					[{ kind: "summary", text: "More Claude" }],
					NOW,
					"claude",
				);
				const [edited] = await put([{ id: again?.id, text: "Alex fixed it" }]);
				expect(edited?.contentBy).toBe("user");
			});
		});

		describe("tags", () => {
			const tagsOf = async (id: number) =>
				(await listItems(state.db)).find((i) => i.id === id);

			it("are free labels on any kind of item, normalised, replacing the list", async () => {
				const [job, bullet, skill] = await put([
					experience("Tech Lead - Brightloom", {
						tags: ["  Leadership ", "SRE team"],
					}),
					{
						kind: "bullet",
						parentId: 1,
						text: "Cut the build time",
						tags: ["sre-team"],
					},
					{ kind: "skill", title: "Go", weight: 9 },
				]);
				expect((await tagsOf(job?.id as number))?.tags).toEqual([
					"leadership",
					"sre-team",
				]);
				expect((await tagsOf(bullet?.id as number))?.tags).toEqual([
					"sre-team",
				]);
				expect((await tagsOf(skill?.id as number))?.tags).toEqual([]);
				// Replaces the list; a call without tags leaves them; [] clears them.
				await put([{ id: job?.id, tags: ["leadership"] }]);
				expect((await tagsOf(job?.id as number))?.tags).toEqual(["leadership"]);
				await put([{ id: job?.id, note: "x" }]);
				expect((await tagsOf(job?.id as number))?.tags).toEqual(["leadership"]);
				await put([{ id: job?.id, tags: [] }]);
				expect((await tagsOf(job?.id as number))?.tags).toEqual([]);
				expect(normalizeTag(" A  B ")).toBe("a-b");
			});

			it("refuse a malformed tag by name, and more than 10", async () => {
				const [item] = await put([{ kind: "skill", title: "Go", weight: 9 }]);
				for (const bad of ["a_b", "x".repeat(25), "-a", "a--b", "ação", ""]) {
					await expect(
						put([{ id: item?.id, tags: [bad] }]),
						bad,
					).rejects.toThrow(CvInputError);
				}
				await expect(
					put([{ id: item?.id, tags: ["Bad Tag!"] }]),
				).rejects.toThrow(/"Bad Tag!" is not a valid tag/);
				await expect(
					put([
						{
							id: item?.id,
							tags: Array.from({ length: 11 }, (_, i) => `t${i}`),
						},
					]),
				).rejects.toThrow(/at most 10/);
				expect((await tagsOf(item?.id as number))?.tags).toEqual([]);
				// 10 are fine, and a repeated tag counts once.
				await put([
					{
						id: item?.id,
						tags: [...Array.from({ length: 10 }, (_, i) => `t${i}`), "t0"],
					},
				]);
				expect((await tagsOf(item?.id as number))?.tags).toHaveLength(10);
			});

			it("may be set by Claude on an existing item, which does not touch who wrote it", async () => {
				const [item] = await put([{ kind: "skill", title: "Go", weight: 9 }]);
				await setItems(
					state.db,
					[{ id: item?.id, tags: ["backend"] }],
					LATER,
					"claude",
				);
				const after = await tagsOf(item?.id as number);
				expect(after?.tags).toEqual(["backend"]);
				expect(after?.contentBy).toBe("user");
				await expect(
					setItems(
						state.db,
						[{ id: item?.id, title: "Golang", tags: ["x1"] }],
						LATER,
						"claude",
					),
				).rejects.toThrow(CvInputError);
			});

			it("take a name like v2 as any other tag, and a duplicate copies them", async () => {
				const [skill] = await put([
					{ kind: "skill", title: "Go", weight: 9, tags: ["backend", "v2"] },
				]);
				expect((await tagsOf(skill?.id as number))?.tags).toEqual([
					"backend",
					"v2",
				]);
				const { item } = await duplicateLibraryItem(
					state.db,
					{ id: skill?.id as number },
					NOW,
					"user",
				);
				expect(item.tags).toEqual(["backend", "v2"]);
				// The copy's tags are its own: changing them leaves the original.
				await put([{ id: item.id, tags: ["go"] }]);
				expect((await tagsOf(item.id))?.tags).toEqual(["go"]);
				expect((await tagsOf(skill?.id as number))?.tags).toEqual([
					"backend",
					"v2",
				]);
			});

			it("are listed with their counts, and filter the items", async () => {
				const [a, b, c] = await put([
					{ kind: "skill", title: "Go", weight: 9, tags: ["backend", "lang"] },
					{ kind: "skill", title: "Rust", weight: 5, tags: ["lang"] },
					{ kind: "summary", text: "Builds platforms." },
				]);
				await put([{ id: a?.id, tags: ["backend", "lang", "v2"] }]);
				expect(await listTags(state.db)).toEqual([
					{ tag: "lang", count: 2 },
					{ tag: "backend", count: 1 },
					{ tag: "v2", count: 1 },
				]);
				const ids = async (tag: string) =>
					(await listItems(state.db, { tag })).map((i) => i.id).sort();
				expect(await ids("lang")).toEqual([a?.id, b?.id].sort());
				expect(await ids("v2")).toEqual([a?.id]);
				expect(await ids(" Backend ")).toEqual([a?.id]);
				expect(await ids("none")).toEqual([]);
				expect(c?.tags).toEqual([]);
				// Tags go with their item.
				await state.db.execute(
					sql`delete from cv_items where id = ${b?.id as number}`,
				);
				expect(
					(await listTags(state.db)).find((t) => t.tag === "lang")?.count,
				).toBe(1);
			});
		});

		describe("readable ids", () => {
			it("gives a new item an id from its title or text, with -2 and -3 on a clash", async () => {
				const [a, b, c] = await put([
					experience("Tech Lead - SRE Team"),
					experience("Tech Lead - SRE Team"),
					experience("Tech Lead - SRE Team"),
				]);
				expect([a?.slug, b?.slug, c?.slug]).toEqual([
					"tech-lead-sre-team",
					"tech-lead-sre-team-2",
					"tech-lead-sre-team-3",
				]);
				const [bullet] = await put([
					{
						kind: "bullet",
						parentId: a?.id,
						text: "Cut the deploy pipeline to 6 minutes",
					},
				]);
				expect(bullet?.slug).toBe("cut-deploy-pipeline-6");
				const listed = await listItems(state.db);
				expect(listed.map((i) => i.slug)).toContain("tech-lead-sre-team-2");
			});

			it("takes the id given on a new item, and refuses a taken or malformed one", async () => {
				const [skill] = await put([
					{ kind: "skill", title: "Go", weight: 9, slug: "golang" },
				]);
				expect(skill?.slug).toBe("golang");
				await expect(
					put([{ kind: "skill", title: "Rust", weight: 5, slug: "golang" }]),
				).rejects.toThrow(CvConflictError);
				await expect(
					put([{ kind: "skill", title: "Rust", weight: 5, slug: "Rust Lang" }]),
				).rejects.toThrow(CvInputError);
				await expect(
					put([{ kind: "skill", title: "Rust", weight: 5, slug: "ab" }]),
				).rejects.toThrow(/not a valid id/);
				// Nothing of the refused call was stored.
				expect(await listItems(state.db)).toHaveLength(1);
			});

			it("renames an item, leaves its own id alone, and says who has a taken one", async () => {
				const [go, rust] = await put([
					{ kind: "skill", title: "Go", weight: 9 },
					{ kind: "skill", title: "Rust", weight: 5 },
				]);
				const [renamed] = await put([{ id: go?.id, slug: "golang" }], LATER);
				expect(renamed).toMatchObject({ slug: "golang", updatedAt: LATER });
				const [same] = await put([{ id: go?.id, slug: "golang" }], LATEST);
				expect(same?.updatedAt).toEqual(LATER);
				await expect(put([{ id: rust?.id, slug: "golang" }])).rejects.toThrow(
					new RegExp(`CV item ${go?.id}`),
				);
				await expect(put([{ id: rust?.id, slug: "Nope" }])).rejects.toThrow(
					CvInputError,
				);
				await expect(
					put([{ id: rust?.id, slug: "rust" }]),
				).resolves.toBeDefined();
			});

			it("accepts a readable id wherever an item is named", async () => {
				const [exp] = await put([experience("Engineer - Acme")]);
				const [bullet] = await put([
					{ kind: "bullet", parentId: "engineer-acme", text: "Built a thing" },
				]);
				expect(bullet?.parentId).toBe(exp?.id);
				const [changed] = await put([
					{ id: "built-thing", text: "Built two things" },
				]);
				expect(changed).toMatchObject({
					id: bullet?.id,
					text: "Built two things",
				});
				const [other] = await put([experience("Engineer - Beta")]);
				const [moved] = await put([
					{ id: "built-thing", parentId: "engineer-beta" },
				]);
				expect(moved?.parentId).toBe(other?.id);
				// A number as text is the number.
				const [byNumber] = await put([{ id: String(bullet?.id), note: "n" }]);
				expect(byNumber?.note).toBe("n");

				await expect(put([{ id: "no-such-id", note: "x" }])).rejects.toThrow(
					CvNotFoundError,
				);
				await expect(
					put([{ kind: "bullet", parentId: "no-such-id", text: "x" }]),
				).rejects.toThrow(CvNotFoundError);
				expect(await deleteItem(state.db, "no-such-id")).toBe(false);
				expect(await deleteItem(state.db, "engineer-beta")).toBe(true);
				expect(await deleteItem(state.db, "engineer-beta")).toBe(false);
			});

			it("is held by the database too: no malformed id, no two items with one id", async () => {
				const [skill] = await put([{ kind: "skill", title: "Go", weight: 9 }]);
				await expect(
					state.client.unsafe("update cv_items set slug = 'Bad Id'"),
				).rejects.toThrow();
				await put([{ kind: "skill", title: "Rust", weight: 5 }]);
				await expect(
					state.client.unsafe(`update cv_items set slug = '${skill?.slug}'`),
				).rejects.toThrow();
			});
		});
	},
);
