import { describe, expect, it } from "vitest";
import {
	CvInputError,
	CvNotFoundError,
	deleteItem,
	type ItemInput,
	listItems,
	setItems,
} from "./pool.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";

const NOW = new Date("2026-11-22T10:00:00Z");
const LATER = new Date("2026-11-22T11:00:00Z");

describe.skipIf(!databaseUrl)("the pool of CV items against Postgres", () => {
	const state = useDatabase();
	const put = (items: ItemInput[], now = NOW) => setItems(state.db, items, now);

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
			archived: false,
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
		expect(await listItems(state.db, { archived: "all" })).toEqual([]);
	});

	it("changes an item, null clears, nothing changes when nothing differs", async () => {
		const [item] = await put([
			{ kind: "project", title: "Tool", link: "https://example.com/tool" },
		]);
		const id = item?.id as number;

		const [same] = await put([{ id, title: "Tool" }], LATER);
		expect(same?.updatedAt).toEqual(NOW);

		const [changed] = await put(
			[{ id, link: null, text: "A tool", note: "why", archived: true }],
			LATER,
		);
		expect(changed).toMatchObject({
			link: null,
			text: "A tool",
			note: "why",
			archived: true,
			updatedAt: LATER,
			createdAt: NOW,
		});
		await expect(put([{ id, title: null }])).rejects.toThrow("needs a title");
		await expect(put([{ id, kind: "skill" }])).rejects.toThrow("never changes");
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

	it("lists by kind order, hides archived items unless asked", async () => {
		const [exp] = await put([experience("Engineer - Acme")]);
		await put([
			{ kind: "bullet", parentId: exp?.id, text: "b" },
			{ kind: "skill", title: "Go", weight: 5 },
			{ kind: "summary", text: "s" },
			{ kind: "skill", title: "Old", weight: 1, archived: true },
			{ kind: "header", title: "name", text: "Sam" },
		]);
		const kinds = async (query: Parameters<typeof listItems>[1]) =>
			(await listItems(state.db, query)).map((i) => i.kind);
		expect(await kinds({})).toEqual([
			"header",
			"summary",
			"skill",
			"experience",
			"bullet",
		]);
		expect(await kinds({ archived: "yes" })).toEqual(["skill"]);
		expect(await kinds({ archived: "all", kind: "skill" })).toEqual([
			"skill",
			"skill",
		]);
		const skills = await listItems(state.db, {
			kind: "skill",
			archived: "all",
		});
		expect(skills.map((s) => s.title)).toEqual(["Go", "Old"]);
	});

	it("deletes an item with its bullets", async () => {
		const [exp] = await put([experience("Engineer - Acme")]);
		await put([{ kind: "bullet", parentId: exp?.id, text: "b" }]);
		expect(await deleteItem(state.db, exp?.id as number)).toBe(true);
		expect(await listItems(state.db, { archived: "all" })).toEqual([]);
		expect(await deleteItem(state.db, exp?.id as number)).toBe(false);
	});
});
