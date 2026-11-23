import { describe, expect, it } from "vitest";
import {
	CvConflictError,
	CvInputError,
	CvNotFoundError,
	deleteItem,
	setItems as setItemsBy,
} from "./pool.ts";
import type { Author } from "./tables.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import {
	createVersion as createVersionBy,
	deleteVersion,
	freezeVersion,
	getVersion,
	listVersions,
	refreshVersion as refreshVersionBy,
	removeVersionItem as removeVersionItemBy,
	restoreRevision,
	revisionIds,
	setVersionItems as setVersionItemsBy,
	updateVersion as updateVersionBy,
	versionOfRevision,
} from "./versions.ts";

// Most tests are Yuri's edits: these take the author last, "yuri" when not given.
const createVersion = (
	db: Parameters<typeof createVersionBy>[0],
	input: Parameters<typeof createVersionBy>[1],
	now: Date,
	author: Author = "yuri",
) => createVersionBy(db, input, now, author);
const setVersionItems = (
	db: Parameters<typeof setVersionItemsBy>[0],
	versionId: number,
	items: Parameters<typeof setVersionItemsBy>[2],
	now: Date,
	author: Author = "yuri",
) => setVersionItemsBy(db, versionId, items, now, author);
const removeVersionItem = (
	db: Parameters<typeof removeVersionItemBy>[0],
	versionId: number,
	ref: Parameters<typeof removeVersionItemBy>[2],
	now: Date,
	author: Author = "yuri",
) => removeVersionItemBy(db, versionId, ref, now, author);
const updateVersion = (
	db: Parameters<typeof updateVersionBy>[0],
	versionId: number,
	changes: Parameters<typeof updateVersionBy>[2],
	now: Date,
	author: Author = "yuri",
) => updateVersionBy(db, versionId, changes, now, author);
const refreshVersion = (
	db: Parameters<typeof refreshVersionBy>[0],
	versionId: number,
	now: Date,
	author: Author = "yuri",
) => refreshVersionBy(db, versionId, now, author);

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

describe.skipIf(!databaseUrl)("CV versions against Postgres", () => {
	const state = useDatabase();

	/** An invented pool: a person, two skills, a job with two bullets, a project. */
	async function seed() {
		const [name, summary, go, rust, job, project] = await setItems(
			state.db,
			[
				{ kind: "header", title: "name", text: "Sam Rivers" },
				{ kind: "summary", text: "Platform engineer." },
				{ kind: "skill", title: "Go", weight: 9 },
				{ kind: "skill", title: "Rust", weight: 4 },
				{
					kind: "experience",
					title: "Engineer - Acme",
					text: "A maker of anvils.",
					period: "01/2020 to Present",
				},
				{ kind: "project", title: "Anvil CLI", link: "https://example.com/a" },
			],
			NOW,
		);
		const [b1, b2, p1] = await setItems(
			state.db,
			[
				{ kind: "bullet", parentId: job?.id, text: "Cut build time" },
				{ kind: "bullet", parentId: job?.id, text: "Ran on-call" },
				{ kind: "bullet", parentId: project?.id, text: "Wrote the parser" },
			],
			NOW,
		);
		return {
			name: name?.id as number,
			summary: summary?.id as number,
			go: go?.id as number,
			rust: rust?.id as number,
			job: job?.id as number,
			project: project?.id as number,
			b1: b1?.id as number,
			b2: b2?.id as number,
			p1: p1?.id as number,
		};
	}

	const make = async (
		name: string,
		itemIds: number[],
		more: { withBullets?: boolean } = {},
	) => createVersion(state.db, { name, itemIds, ...more }, NOW);

	const row = (
		version: NonNullable<Awaited<ReturnType<typeof getVersion>>>,
		itemId: number,
	) => {
		const found = version.items.find((item) => item.itemId === itemId);
		if (!found) throw new Error(`No row for pool item ${itemId}`);
		return found;
	};

	const edit = async (
		versionId: number,
		items: Parameters<typeof setVersionItems>[2],
		now = LATER,
		author: Author = "yuri",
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

	describe("creating", () => {
		it("picks items in the order given, with the bullets of an experience or project", async () => {
			const ids = await seed();
			const version = await make("Acme CV", [ids.go, ids.job, ids.name]);
			expect(version).toMatchObject({
				name: "Acme CV",
				submissionId: null,
				revision: {
					number: 1,
					frozen: false,
					note: "created",
					skillsTitle: "Skills",
					skillsMinWeight: 1,
					projectsTitle: "Projects",
					experienceTitle: "Professional Experience",
				},
				revisions: [{ number: 1, frozen: false, note: "created" }],
			});
			// CV order: header, skill, experience with its bullets.
			expect(version.items.map((i) => i.itemId)).toEqual([
				ids.name,
				ids.go,
				ids.job,
				ids.b1,
				ids.b2,
			]);
			const job = row(version, ids.job);
			expect(job).toMatchObject({
				title: "Engineer - Acme",
				text: "A maker of anvils.",
				period: "01/2020 to Present",
				overridden: [],
				baseChanged: false,
			});
			expect(row(version, ids.b1).parentId).toBe(job.id);
		});

		it("leaves the bullets out with withBullets false, and a picked bullet brings its parent", async () => {
			const ids = await seed();
			const bare = await make("Bare", [ids.job], { withBullets: false });
			expect(bare.items.map((i) => i.itemId)).toEqual([ids.job]);

			const one = await make("One bullet", [ids.b2]);
			expect(one.items.map((i) => i.itemId)).toEqual([ids.job, ids.b2]);
		});

		it("does not pick archived bullets of a picked experience", async () => {
			const ids = await seed();
			await setItems(state.db, [{ id: ids.b2, archived: true }], NOW);
			const version = await make("V", [ids.job]);
			expect(version.items.map((i) => i.itemId)).toEqual([ids.job, ids.b1]);
		});

		it("orders siblings as picked, not as the pool has them", async () => {
			const ids = await seed();
			const version = await make("V", [ids.rust, ids.go]);
			expect(version.items.map((i) => i.title)).toEqual(["Rust", "Go"]);
		});

		it("refuses a blank or taken name, a missing item, and both ways at once", async () => {
			const ids = await seed();
			await make("Taken", [ids.go]);
			await expect(make("   ", [ids.go])).rejects.toThrow("blank");
			await expect(make(" Taken ", [ids.go])).rejects.toThrow("already named");
			await expect(make("Other", [999])).rejects.toThrow("No CV item 999");
			await expect(
				createVersion(
					state.db,
					{ name: "X", itemIds: [ids.go], fromVersionId: 1 },
					NOW,
				),
			).rejects.toThrow("not both");
			await expect(
				createVersion(state.db, { name: "X", fromVersionId: 999 }, NOW),
			).rejects.toThrow("No CV version 999");
			expect(await listVersions(state.db)).toHaveLength(1);
		});

		it("makes a copy of the newest revision, with its overrides and titles", async () => {
			const ids = await seed();
			const original = await make("Original", [ids.go, ids.job]);
			await updateVersion(
				state.db,
				original.id,
				{ skillsTitle: "Tools" },
				LATER,
			);
			await edit(original.id, [
				{ id: row(original, ids.job).id, title: "Lead Engineer - Acme" },
			]);
			const copy = await createVersion(
				state.db,
				{ name: "Copy", fromVersionId: original.id, submissionId: 7 },
				LATER,
			);
			expect(copy).toMatchObject({
				submissionId: 7,
				revision: {
					number: 1,
					frozen: false,
					skillsTitle: "Tools",
					note: 'copy of "Original" revision 1',
				},
			});
			expect(copy.items.map((i) => i.itemId)).toEqual([
				ids.go,
				ids.job,
				ids.b1,
				ids.b2,
			]);
			expect(row(copy, ids.job)).toMatchObject({
				title: "Lead Engineer - Acme",
				overridden: ["title"],
				base: { title: "Engineer - Acme" },
			});
			// The copy has its own rows.
			const originalNow = await getVersion(state.db, original.id);
			expect(
				copy.items.some((c) => originalNow?.items.some((o) => o.id === c.id)),
			).toBe(false);
			expect(row(copy, ids.b1).parentId).toBe(row(copy, ids.job).id);
		});
	});

	describe("reading", () => {
		it("answers null for a missing version or revision, and reads an older revision", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			expect(await getVersion(state.db, 999)).toBeNull();
			expect(await getVersion(state.db, version.id, 2)).toBeNull();
			await refreshVersion(state.db, version.id, LATER);
			const newest = await getVersion(state.db, version.id);
			expect(newest?.revision.number).toBe(2);
			expect(newest?.revisions.map((r) => r.number)).toEqual([1, 2]);
			const first = await getVersion(state.db, version.id, 1);
			expect(first?.revision.number).toBe(1);
			expect(first?.revision.id).not.toBe(newest?.revision.id);
		});

		it("lists versions with the newest revision, whether it is frozen and the item count", async () => {
			const ids = await seed();
			const a = await make("A", [ids.go, ids.job]);
			await createVersion(state.db, { name: "B", itemIds: [ids.go] }, LATER);
			await freezeVersion(state.db, a.id, LATER);
			await refreshVersion(state.db, a.id, LATEST);
			const list = await listVersions(state.db);
			expect(list.map((v) => v.name)).toEqual(["A", "B"]);
			expect(list[0]).toMatchObject({
				revisionNumber: 2,
				frozen: false,
				itemCount: 4,
				updatedAt: LATEST,
			});
			expect(list[1]).toMatchObject({
				revisionNumber: 1,
				frozen: false,
				itemCount: 1,
			});
		});

		it("finds the version of a revision and lists a version's revisions", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			await refreshVersion(state.db, version.id, LATER);
			const revisions = await revisionIds(state.db, version.id);
			expect(revisions).toHaveLength(2);
			expect(await versionOfRevision(state.db, revisions[1] as number)).toEqual(
				{
					versionId: version.id,
					name: "V",
					number: 2,
				},
			);
			expect(await versionOfRevision(state.db, 999)).toBeNull();
		});
	});

	describe("editing the newest revision", () => {
		it("overrides a field, keeps the base, and null clears the override", async () => {
			const ids = await seed();
			const version = await make("V", [ids.job]);
			const job = row(version, ids.job);
			const edited = await edit(version.id, [
				{ id: job.id, title: "  Lead Engineer - Acme ", period: "2020 to now" },
			]);
			expect(row(edited, ids.job)).toMatchObject({
				title: "Lead Engineer - Acme",
				period: "2020 to now",
				text: "A maker of anvils.",
				overridden: ["title", "period"],
				base: {
					title: "Engineer - Acme",
					period: "01/2020 to Present",
				},
			});
			expect(edited.updatedAt).toEqual(LATER);
			// Same revision, edited in place.
			expect(edited.revision.id).toBe(version.revision.id);
			expect(edited.revisions).toHaveLength(1);

			const reset = await edit(version.id, [{ id: job.id, title: null }]);
			expect(row(reset, ids.job)).toMatchObject({
				title: "Engineer - Acme",
				overridden: ["period"],
			});
		});

		it("lets an override be blank, which hides the text, and keeps the pool alone", async () => {
			const ids = await seed();
			const version = await make("V", [ids.project]);
			const project = row(version, ids.project);
			const edited = await edit(version.id, [{ id: project.id, link: "" }]);
			expect(row(edited, ids.project)).toMatchObject({
				link: "",
				overridden: ["link"],
			});
			const pool = await state.client.unsafe(
				`select link from cv_items where id = ${ids.project}`,
			);
			expect(pool[0]?.link).toBe("https://example.com/a");
		});

		it("writes the base of an item that exists only here, and null clears it", async () => {
			const ids = await seed();
			const version = await make("V", [ids.job]);
			const job = row(version, ids.job);
			const added = await edit(version.id, [
				{ kind: "bullet", parentId: job.id, text: "Only here" },
				{ kind: "skill", title: "Lua", weight: 3 },
			]);
			const bullet = added.items.find((i) => i.text === "Only here");
			expect(bullet).toMatchObject({
				itemId: null,
				parentId: job.id,
				overridden: [],
				base: { text: "Only here" },
			});
			const lua = added.items.find((i) => i.title === "Lua");
			expect(lua?.itemId).toBeNull();

			const changed = await edit(version.id, [
				{ id: bullet?.id, text: "Only here, changed" },
				{ id: lua?.id, weight: 8 },
			]);
			expect(changed.items.find((i) => i.id === bullet?.id)).toMatchObject({
				text: "Only here, changed",
				overridden: [],
				base: { text: "Only here, changed" },
			});
			expect(changed.items.find((i) => i.id === lua?.id)?.weight).toBe(8);
			await expect(
				edit(version.id, [{ id: lua?.id, weight: null }]),
			).rejects.toThrow("needs a weight");
			await expect(
				edit(version.id, [{ id: bullet?.id, text: null }]),
			).rejects.toThrow("needs a text");
		});

		it("adds a pool item, once, with a bullet's parent, and applies edits to it", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			const added = await edit(version.id, [
				{ itemId: ids.b1 },
				{ itemId: ids.rust, weight: 6 },
			]);
			expect(added.items.map((i) => i.itemId)).toEqual([
				ids.go,
				ids.rust,
				ids.job,
				ids.b1,
			]);
			expect(row(added, ids.rust)).toMatchObject({
				weight: 6,
				overridden: ["weight"],
				base: { weight: 4 },
			});
			// Adding it again changes nothing.
			const again = await edit(version.id, [
				{ itemId: ids.b1 },
				{ itemId: ids.rust, weight: 1 },
			]);
			expect(again.items).toEqual(added.items);
			await expect(edit(version.id, [{ itemId: 999 }])).rejects.toThrow(
				"no CV item 999",
			);
		});

		it("places an added item by position, else last among its siblings", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			const first = await edit(version.id, [
				{ id: row(version, ids.go).id, position: 3 },
			]);
			expect(first.items.map((i) => i.position)).toEqual([3]);
			const added = await edit(version.id, [{ itemId: ids.rust, position: 0 }]);
			expect(added.items.map((i) => i.title)).toEqual(["Rust", "Go"]);
			const moved = await edit(version.id, [
				{ id: row(added, ids.rust).id, position: 5 },
			]);
			expect(moved.items.map((i) => i.title)).toEqual(["Go", "Rust"]);
		});

		it("refuses an entry that is not exactly one of id, itemId and kind, and the rest of the call is not applied", async () => {
			const ids = await seed();
			const version = await make("V", [ids.job]);
			const job = row(version, ids.job);
			const bad: [Parameters<typeof setVersionItems>[2][number], string][] = [
				[{ title: "x" }, "exactly one"],
				[{ id: job.id, itemId: ids.go }, "exactly one"],
				[{ id: job.id, kind: "skill" }, "exactly one"],
				[{ id: job.id, parentId: 4 }, "parentId goes with kind"],
				[{ kind: "bullet", text: "x" }, "needs a parentId"],
				[
					{ kind: "bullet", text: "x", parentId: 999 },
					"belongs to an experience or a project of this version",
				],
				[{ kind: "summary", text: "x", parentId: job.id }, "only a bullet"],
				[{ kind: "skill", title: "Lua" }, "needs a weight"],
				[{ id: 999, title: "x" }, "no item 999"],
				[{ id: job.id, weight: 11 }, "from 1 to 10"],
				[{ id: job.id, title: "  " }, "needs a title"],
			];
			for (const [entry, message] of bad) {
				await expect(
					edit(version.id, [entry]),
					JSON.stringify(entry),
				).rejects.toThrow(message);
			}
			await expect(
				edit(version.id, [{ id: job.id, text: "changed" }, { id: 999 }]),
			).rejects.toThrow();
			const same = await getVersion(state.db, version.id);
			expect(row(same as never, ids.job).text).toBe("A maker of anvils.");
		});

		it("answers null for a missing version", async () => {
			expect(
				await setVersionItems(state.db, 999, [{ itemId: 1 }], NOW),
			).toBeNull();
			expect(await removeVersionItem(state.db, 999, 1, NOW)).toBeNull();
			expect(await updateVersion(state.db, 999, { name: "x" }, NOW)).toBeNull();
			expect(await refreshVersion(state.db, 999, NOW)).toBeNull();
			expect(await freezeVersion(state.db, 999, NOW)).toBeNull();
			expect(await deleteVersion(state.db, 999)).toBe(false);
		});

		it("removes an item and its bullets, and answers null for an item that is not there", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.job]);
			const job = row(version, ids.job);
			const removed = await removeVersionItem(
				state.db,
				version.id,
				job.id,
				LATER,
			);
			expect(removed?.items.map((i) => i.itemId)).toEqual([ids.go]);
			expect(removed?.updatedAt).toEqual(LATER);
			expect(
				await removeVersionItem(state.db, version.id, job.id, LATER),
			).toBeNull();
			// The pool still has them.
			expect((await make("Again", [ids.job])).items).toHaveLength(3);
		});

		it("renames, links to a submission, and refuses a taken name", async () => {
			const ids = await seed();
			const a = await make("A", [ids.go]);
			await make("B", [ids.go]);
			const renamed = await updateVersion(
				state.db,
				a.id,
				{ name: " A2 ", submissionId: 12 },
				LATER,
			);
			expect(renamed).toMatchObject({
				name: "A2",
				submissionId: 12,
				updatedAt: LATER,
			});
			expect(renamed?.revisions).toHaveLength(1);
			await expect(
				updateVersion(state.db, a.id, { name: "B" }, LATER),
			).rejects.toThrow("already named");
			await expect(
				updateVersion(state.db, a.id, { name: " " }, LATER),
			).rejects.toThrow("blank");
			const cleared = await updateVersion(
				state.db,
				a.id,
				{ submissionId: null },
				LATEST,
			);
			expect(cleared?.submissionId).toBeNull();
			// Nothing differs: nothing changes.
			const same = await updateVersion(state.db, a.id, { name: "A2" }, LATER);
			expect(same?.updatedAt).toEqual(LATEST);
		});

		it("changes the section titles and the minimum weight of the newest revision", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			const changed = await updateVersion(
				state.db,
				version.id,
				{
					skillsTitle: " Stack ",
					skillsMinWeight: 5,
					projectsTitle: "Work",
					experienceTitle: "Jobs",
				},
				LATER,
			);
			expect(changed?.revision).toMatchObject({
				skillsTitle: "Stack",
				skillsMinWeight: 5,
				projectsTitle: "Work",
				experienceTitle: "Jobs",
			});
			expect(changed?.revisions).toHaveLength(1);
			for (const bad of [
				{ skillsMinWeight: 0 },
				{ skillsMinWeight: 11 },
				{ skillsMinWeight: 2.5 },
				{ skillsTitle: " " },
			]) {
				await expect(
					updateVersion(state.db, version.id, bad, LATER),
					JSON.stringify(bad),
				).rejects.toThrow();
			}
		});
	});

	describe("copy on write", () => {
		it("freezes the newest revision once, and does not change an older one", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			const frozen = await freezeVersion(state.db, version.id, LATER);
			expect(frozen?.revision).toMatchObject({ frozen: true, frozenAt: LATER });
			const again = await freezeVersion(state.db, version.id, LATEST);
			expect(again?.revision.frozenAt).toEqual(LATER);
		});

		it("an edit that starts while a freeze is open waits for it, then goes into a copy: the frozen revision never changes", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.job]);
			const open = await getVersion(state.db, version.id);
			const job = row(open as never, ids.job);
			let release: () => void = () => undefined;
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			let frozenInside: () => void = () => undefined;
			const frozenSeen = new Promise<void>((resolve) => {
				frozenInside = resolve;
			});
			// The freeze, as `attachCv` does it, inside a transaction that stays open.
			const freezing = state.db.transaction(async (tx) => {
				await freezeVersion(tx, version.id, LATER);
				frozenInside();
				await gate;
			});
			await frozenSeen;
			let editDone = false;
			const editing = setVersionItems(
				state.db,
				version.id,
				[{ id: job.id, title: "Lead - Acme" }],
				LATEST,
			).then((result) => {
				editDone = true;
				return result;
			});
			// Without the row lock the edit finishes now, into the revision being frozen.
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(editDone).toBe(false);
			release();
			await freezing;
			const edited = await editing;

			expect(edited?.revision.number).toBe(2);
			const first = await getVersion(state.db, version.id, 1);
			expect(first?.revision.frozen).toBe(true);
			expect(first?.items).toEqual(open?.items);
		});

		it("copies a frozen revision before an edit and applies the edit to the copy", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.job]);
			const before = await freezeVersion(state.db, version.id, LATER);
			const job = row(before as never, ids.job);

			const edited = await edit(
				version.id,
				[
					{ id: job.id, title: "Lead - Acme" },
					{ kind: "bullet", parentId: job.id, text: "New here" },
					{ itemId: ids.rust },
				],
				LATEST,
			);
			expect(edited.revision).toMatchObject({
				number: 2,
				frozen: false,
				note: "copy of revision 1 before edit",
			});
			expect(edited.revisions.map((r) => [r.number, r.frozen])).toEqual([
				[1, true],
				[2, false],
			]);
			expect(row(edited, ids.job)).toMatchObject({
				title: "Lead - Acme",
				overridden: ["title"],
			});
			expect(edited.items.map((i) => i.text ?? i.title)).toContain("New here");
			// The new revision's rows have new IDs.
			expect(row(edited, ids.job).id).not.toBe(job.id);
			expect(row(edited, ids.b1).parentId).toBe(row(edited, ids.job).id);

			// Revision 1 is as it was.
			const first = await getVersion(state.db, version.id, 1);
			expect(first?.items).toEqual(before?.items);
			expect(first?.revision.frozen).toBe(true);

			// A second edit goes into revision 2 in place.
			const second = await edit(version.id, [
				{ id: row(edited, ids.go).id, weight: 2 },
			]);
			expect(second.revision.number).toBe(2);
			expect(second.revisions).toHaveLength(2);
		});

		it("copies before removing an item, and only when the item is there", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.job]);
			const frozen = await freezeVersion(state.db, version.id, LATER);
			const job = row(frozen as never, ids.job);

			expect(
				await removeVersionItem(state.db, version.id, 999, LATEST),
			).toBeNull();
			expect((await getVersion(state.db, version.id))?.revisions).toHaveLength(
				1,
			);

			const removed = await removeVersionItem(
				state.db,
				version.id,
				job.id,
				LATEST,
			);
			expect(removed?.revision.number).toBe(2);
			expect(removed?.items.map((i) => i.itemId)).toEqual([ids.go]);
			expect((await getVersion(state.db, version.id, 1))?.items).toHaveLength(
				4,
			);
		});

		it("copies before a section title changes, not when it is the same", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			await freezeVersion(state.db, version.id, LATER);
			const same = await updateVersion(
				state.db,
				version.id,
				{ skillsTitle: "Skills", name: "V2" },
				LATEST,
			);
			expect(same?.revisions).toHaveLength(1);
			const changed = await updateVersion(
				state.db,
				version.id,
				{ skillsTitle: "Stack" },
				LATEST,
			);
			expect(changed?.revision).toMatchObject({
				number: 2,
				skillsTitle: "Stack",
			});
			expect(
				(await getVersion(state.db, version.id, 1))?.revision.skillsTitle,
			).toBe("Skills");
		});

		it("writes nothing of a call that fails after the copy", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			await freezeVersion(state.db, version.id, LATER);
			await expect(
				edit(version.id, [{ itemId: ids.rust }, { itemId: 999 }]),
			).rejects.toThrow();
			expect((await getVersion(state.db, version.id))?.revisions).toHaveLength(
				1,
			);
		});
	});

	describe("update from the pool", () => {
		it("makes a new revision with the pool's text under the edits, and marks an edit whose base changed", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.job]);
			await edit(version.id, [
				{ id: row(version, ids.job).id, text: "My own context." },
				{ id: row(version, ids.b1).id, text: "My own bullet" },
			]);
			// The pool changes: the edited context, a bullet, a skill without edit.
			await setItems(
				state.db,
				[
					{ id: ids.job, text: "A maker of anvils and hammers." },
					{ id: ids.b2, text: "Ran on-call, 24/7" },
					{ id: ids.go, weight: 10 },
					{ kind: "bullet", parentId: ids.job, text: "Added after" },
				],
				LATER,
			);

			const result = await refreshVersion(state.db, version.id, LATEST);
			expect(result).not.toBeNull();
			const {
				version: updated,
				refreshed,
				changedUnderOverride,
			} = result as NonNullable<typeof result>;
			expect(updated.revision).toMatchObject({
				number: 2,
				frozen: false,
				note: "update from the pool",
			});
			expect(updated.updatedAt).toEqual(LATEST);
			// Job context, b2 and Go changed: 3 items.
			expect(refreshed).toBe(3);

			const job = row(updated, ids.job);
			expect(job).toMatchObject({
				text: "My own context.",
				overridden: ["text"],
				base: { text: "A maker of anvils and hammers." },
				baseChanged: true,
			});
			expect(row(updated, ids.b1)).toMatchObject({
				text: "My own bullet",
				baseChanged: false,
			});
			expect(row(updated, ids.b2)).toMatchObject({
				text: "Ran on-call, 24/7",
				baseChanged: false,
			});
			expect(row(updated, ids.go)).toMatchObject({ weight: 10 });
			expect(changedUnderOverride).toEqual([job.id]);
			// A bullet added to the pool since is not added.
			expect(updated.items).toHaveLength(4);

			// Revision 1 keeps its old bases.
			const first = await getVersion(state.db, version.id, 1);
			expect(row(first as never, ids.job).base.text).toBe("A maker of anvils.");
			expect(row(first as never, ids.job).baseChanged).toBe(false);
		});

		it("keeps the bases of an item whose pool item is gone", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.job]);
			await deleteItem(state.db, ids.go);
			await deleteItem(state.db, ids.job);
			const result = await refreshVersion(state.db, version.id, LATER);
			const items = result?.version.items ?? [];
			expect(items.map((i) => i.title ?? i.text)).toEqual([
				"Go",
				"Engineer - Acme",
				"Cut build time",
				"Ran on-call",
			]);
			expect(items.every((i) => i.itemId === null)).toBe(true);
			expect(result?.refreshed).toBe(0);
			expect(result?.changedUnderOverride).toEqual([]);
			// Items still link to each other.
			expect(items[2]?.parentId).toBe(items[1]?.id);
		});

		it("keeps the mark across updates until the edit is looked at", async () => {
			const ids = await seed();
			const version = await make("V", [ids.summary]);
			const summary = row(version, ids.summary);
			await edit(version.id, [{ id: summary.id, text: "Mine" }]);
			await setItems(
				state.db,
				[{ id: ids.summary, text: "New pool text" }],
				LATER,
			);
			const first = await refreshVersion(state.db, version.id, LATER);
			expect(first?.changedUnderOverride).toHaveLength(1);

			const second = await refreshVersion(state.db, version.id, LATEST);
			expect(second?.changedUnderOverride).toEqual([]);
			expect(row(second?.version as never, ids.summary).baseChanged).toBe(true);

			const looked = await edit(version.id, [
				{
					id: row(second?.version as never, ids.summary).id,
					text: "Mine again",
				},
			]);
			expect(row(looked, ids.summary).baseChanged).toBe(false);
		});

		it("does not mark an item that has no edit, and refreshes after a freeze", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			await freezeVersion(state.db, version.id, LATER);
			await setItems(state.db, [{ id: ids.go, title: "Golang" }], LATER);
			const result = await refreshVersion(state.db, version.id, LATEST);
			expect(result?.version.revision.number).toBe(2);
			expect(row(result?.version as never, ids.go)).toMatchObject({
				title: "Golang",
				baseChanged: false,
			});
			expect(result?.changedUnderOverride).toEqual([]);
			expect((await getVersion(state.db, version.id, 1))?.revision.frozen).toBe(
				true,
			);
		});

		it("copies the section titles to the new revision", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			await updateVersion(state.db, version.id, { skillsMinWeight: 5 }, LATER);
			const result = await refreshVersion(state.db, version.id, LATEST);
			expect(result?.version.revision.skillsMinWeight).toBe(5);
		});
	});

	describe("deleting", () => {
		it("deletes a version with its revisions, and a pool item's deletion keeps the revision's copy", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			await refreshVersion(state.db, version.id, LATER);
			await deleteItem(state.db, ids.go);
			const kept = await getVersion(state.db, version.id);
			expect(kept?.items[0]).toMatchObject({ itemId: null, title: "Go" });
			expect(await deleteVersion(state.db, version.id)).toBe(true);
			expect(await getVersion(state.db, version.id)).toBeNull();
			const left = await state.client.unsafe(
				"select (select count(*) from cv_revisions)::int as r, (select count(*) from cv_revision_items)::int as i",
			);
			expect(left[0]).toEqual({ r: 0, i: 0 });
		});
	});

	describe("readable ids and entry keys", () => {
		it("shows a pool item's id on its entry, and gives each entry its own key", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.job]);
			expect(version.items.map((i) => i.slug)).toEqual([
				"skill-go",
				"engineer-acme",
				"cut-build-time",
				"ran-call",
			]);
			const keys = version.items.map((i) => i.entryKey);
			expect(new Set(keys).size).toBe(keys.length);
		});

		it("gives an entry that exists only here an id made from its content, with -2 on a clash", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			const added = await edit(version.id, [
				{ kind: "skill", title: "Elixir", weight: 5 },
				{ kind: "skill", title: "Elixir", weight: 6 },
				{ kind: "skill", title: "Go", weight: 7 },
			]);
			expect(
				added.items.filter((i) => i.itemId === null).map((i) => i.slug),
			).toEqual(["elixir", "elixir-2", "skill-go-2"]);
			// The row's own column holds it; the pool's id is not copied there.
			const stored = await state.client.unsafe(
				"select slug from cv_revision_items where item_id is not null",
			);
			expect(stored[0]?.slug).toBeNull();
		});

		it("takes the id given for such an entry, renames it, and refuses a bad or taken one", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			const added = await edit(version.id, [
				{ kind: "skill", title: "Elixir", weight: 5, slug: "functional-lang" },
				{ kind: "skill", title: "Zig", weight: 5 },
			]);
			const elixir = added.items.find((i) => i.title === "Elixir");
			expect(elixir?.slug).toBe("functional-lang");
			const renamed = await edit(version.id, [
				{ id: elixir?.id, slug: "beam-lang" },
			]);
			expect(renamed.items.find((i) => i.title === "Elixir")?.slug).toBe(
				"beam-lang",
			);
			// Its own id again is not a clash.
			await edit(version.id, [{ id: elixir?.id, slug: "beam-lang" }]);
			await expect(
				edit(version.id, [{ id: elixir?.id, slug: "Not Valid" }]),
			).rejects.toThrow(CvInputError);
			await expect(
				edit(version.id, [{ id: elixir?.id, slug: "zig" }]),
			).rejects.toThrow(CvConflictError);
			// A pool item's id is the pool's to rename.
			await expect(
				edit(version.id, [{ id: row(renamed, ids.go).id, slug: "golang" }]),
			).rejects.toThrow(/cv\.setItems/);
			await expect(
				edit(version.id, [{ itemId: ids.rust, slug: "rusty" }]),
			).rejects.toThrow(CvInputError);
		});

		it("accepts a readable id for an entry, a pool item and a parent", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.job]);
			const edited = await edit(version.id, [
				{ id: "skill-go", weight: 10 },
				{ itemId: "rust" },
				{ kind: "bullet", parentId: "engineer-acme", text: "Wrote docs" },
				{ id: "cut-build-time", text: "Cut build time in half" },
			]);
			expect(row(edited, ids.go).weight).toBe(10);
			expect(row(edited, ids.rust)).toMatchObject({ slug: "rust" });
			const docs = edited.items.find((i) => i.text === "Wrote docs");
			expect(docs?.parentId).toBe(row(edited, ids.job).id);
			expect(row(edited, ids.b1).text).toBe("Cut build time in half");

			await expect(edit(version.id, [{ id: "nothing-here" }])).rejects.toThrow(
				CvNotFoundError,
			);
			await expect(
				edit(version.id, [{ itemId: "nothing-here" }]),
			).rejects.toThrow(CvNotFoundError);
			await expect(
				edit(version.id, [
					{ kind: "bullet", parentId: "nothing-here", text: "x" },
				]),
			).rejects.toThrow(CvNotFoundError);
		});

		it("reads a readable id on a frozen revision as the copy's entry", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			await freezeVersion(state.db, version.id, NOW);
			const edited = await edit(version.id, [{ id: "skill-go", weight: 2 }]);
			expect(edited.revision.number).toBe(2);
			expect(row(edited, ids.go).weight).toBe(2);
		});

		it("removes an entry by readable id", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.rust]);
			const left = await removeVersionItem(state.db, version.id, "rust", LATER);
			expect(left?.items.map((i) => i.itemId)).toEqual([ids.go]);
			expect(
				await removeVersionItem(state.db, version.id, "rust", LATER),
			).toBeNull();
			expect(
				await removeVersionItem(state.db, version.id, "no-such-id", LATER),
			).toBeNull();
		});

		it("picks pool items by readable id when creating a version", async () => {
			const ids = await seed();
			const version = await createVersion(
				state.db,
				{ name: "By id", itemIds: ["rust", ids.go, "skill-go"] },
				NOW,
			);
			expect(version.items.map((i) => i.itemId)).toEqual([ids.rust, ids.go]);
			await expect(
				createVersion(state.db, { name: "Bad", itemIds: ["nope"] }, NOW),
			).rejects.toThrow(CvNotFoundError);
		});

		it("keeps an entry's key in the copy of a frozen revision, in an update from the pool, and in a copy of the version", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.job]);
			const own = await edit(version.id, [
				{ kind: "skill", title: "Zig", weight: 3 },
			]);
			const keyOf = (v: typeof own) =>
				new Map(v.items.map((i) => [i.slug, i.entryKey]));
			const before = keyOf(own);
			expect(before.size).toBe(5);

			await freezeVersion(state.db, version.id, LATER);
			const copied = await edit(
				version.id,
				[{ id: "skill-go", weight: 1 }],
				LATEST,
			);
			expect(copied.revision.number).toBe(2);
			expect(keyOf(copied)).toEqual(before);

			const refreshed = await refreshVersion(state.db, version.id, LATEST);
			expect(refreshed?.version.revision.number).toBe(3);
			expect(keyOf(refreshed?.version as typeof own)).toEqual(before);

			const duplicate = await createVersion(
				state.db,
				{ name: "Copy", fromVersionId: version.id },
				LATEST,
			);
			expect(keyOf(duplicate)).toEqual(before);
			expect(duplicate.items.find((i) => i.title === "Zig")?.slug).toBe("zig");

			// A new entry gets a key no other entry has.
			const more = await edit(version.id, [{ itemId: ids.rust }], LATEST);
			const all = [...keyOf(more).values()];
			expect(new Set(all).size).toBe(all.length);
		});

		it("keeps the id on an entry when its pool item is deleted", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.job]);
			await deleteItem(state.db, "skill-go");
			// The experience takes its bullets with it.
			await deleteItem(state.db, ids.job);
			const kept = await getVersion(state.db, version.id);
			expect(kept?.items.map((i) => [i.itemId, i.slug])).toEqual([
				[null, "skill-go"],
				[null, "engineer-acme"],
				[null, "cut-build-time"],
				[null, "ran-call"],
			]);
			// And it still answers to that id.
			const edited = await edit(version.id, [{ id: "skill-go", weight: 2 }]);
			expect(edited.items.find((i) => i.slug === "skill-go")?.weight).toBe(2);
		});

		it("refuses a slug the database does not allow, and two entries with one id in a revision", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			const added = await edit(version.id, [
				{ kind: "skill", title: "Zig", weight: 3 },
			]);
			await expect(
				state.client.unsafe(
					"update cv_revision_items set slug = 'UPPER' where item_id is null",
				),
			).rejects.toThrow();
			await expect(
				state.client.unsafe(
					`insert into cv_revision_items (revision_id, kind, position, slug, base_title, base_weight)
					 select revision_id, kind, 9, slug, 'Dup', 1 from cv_revision_items where item_id is null`,
				),
			).rejects.toThrow();
			expect(added.items.find((i) => i.title === "Zig")?.slug).toBe("zig");
		});
	});

	describe("who wrote a revision, and where a version came from", () => {
		/** The newest revision's rows by readable id: key, and the review columns. */
		const marks = async (versionId: number) =>
			state.client.unsafe(
				`select coalesce(ri.slug, i.slug) as slug, ri.entry_key, ri.review, ri.reason, ri.removed
				 from cv_revision_items ri left join cv_items i on i.id = ri.item_id
				 where ri.revision_id = (select id from cv_revisions where version_id = ${versionId} order by number desc limit 1)
				 order by ri.id`,
			);

		it("records who made a version and who wrote its first revision", async () => {
			const ids = await seed();
			const yuri = await createVersion(
				state.db,
				{ name: "A", itemIds: [ids.go] },
				NOW,
			);
			expect(yuri).toMatchObject({
				createdBy: "yuri",
				fromVersionId: null,
				fromVersionName: null,
				fromRevisionNumber: null,
				revision: { author: "yuri" },
				revisions: [{ number: 1, author: "yuri" }],
			});
			const claude = await createVersion(
				state.db,
				{ name: "B", itemIds: [ids.go] },
				NOW,
				"claude",
			);
			expect(claude).toMatchObject({
				createdBy: "claude",
				revision: { author: "claude" },
			});
		});

		it("records the revision a version was copied from, and forgets it when that version is deleted", async () => {
			const ids = await seed();
			const base = await make("Base", [ids.go]);
			await edit(base.id, [{ id: "skill-go", weight: 2 }]);
			const copy = await createVersion(
				state.db,
				{ name: "Copy", fromVersionId: base.id },
				LATEST,
				"claude",
			);
			expect(copy).toMatchObject({
				createdBy: "claude",
				fromVersionId: base.id,
				fromVersionName: "Base",
				fromRevisionNumber: 1,
				revision: { author: "claude", number: 1 },
			});
			// The newest revision of a source with two is the one copied.
			await edit(
				base.id,
				[{ kind: "skill", title: "Zig", weight: 3 }],
				LATER,
				"claude",
			);
			const second = await createVersion(
				state.db,
				{ name: "Second", fromVersionId: base.id },
				LATEST,
			);
			expect(second).toMatchObject({
				fromRevisionNumber: 2,
				createdBy: "yuri",
			});

			const listed = await listVersions(state.db);
			expect(listed.find((v) => v.name === "Base")).toMatchObject({
				revisionCount: 2,
				fromVersionId: null,
				createdBy: "yuri",
			});
			expect(listed.find((v) => v.name === "Copy")).toMatchObject({
				fromVersionId: base.id,
				fromVersionName: "Base",
				fromRevisionNumber: 1,
				createdBy: "claude",
				revisionCount: 1,
			});

			expect(await deleteVersion(state.db, base.id)).toBe(true);
			const after = await getVersion(state.db, copy.id);
			expect(after).toMatchObject({
				fromVersionId: null,
				fromVersionName: null,
				fromRevisionNumber: null,
				createdBy: "claude",
			});
			const stored = await state.client.unsafe(
				"select from_version_id, from_revision_id from cv_versions where name = 'Copy'",
			);
			expect(stored[0]).toEqual({
				from_version_id: null,
				from_revision_id: null,
			});
		});

		it("edits in place for the same author, and copies the revision when the other author edits", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.job]);
			const keys = (v: typeof version) =>
				v.items.map((i) => [i.slug, i.entryKey]);
			const first = keys(version);

			const same = await edit(version.id, [{ id: "skill-go", weight: 5 }]);
			expect(same.revisions).toHaveLength(1);
			expect(same.revision.author).toBe("yuri");

			const claude = await edit(
				version.id,
				[{ id: "skill-go", weight: 6 }],
				LATER,
				"claude",
			);
			expect(claude.revisions.map((r) => [r.number, r.author, r.note])).toEqual(
				[
					[1, "yuri", "created"],
					[2, "claude", "Claude's edit of revision 1"],
				],
			);
			expect(claude.revision).toMatchObject({ number: 2, author: "claude" });
			expect(keys(claude)).toEqual(first);
			// The revision Yuri wrote is as he left it.
			const before = await getVersion(state.db, version.id, 1);
			expect(row(before as typeof version, ids.go).weight).toBe(5);
			expect(row(claude, ids.go).weight).toBe(6);

			const again = await edit(
				version.id,
				[{ id: "skill-go", weight: 7 }],
				LATEST,
				"claude",
			);
			expect(again.revisions).toHaveLength(2);
			expect(row(again, ids.go).weight).toBe(7);

			const back = await edit(
				version.id,
				[{ id: "skill-go", weight: 8 }],
				LATEST,
				"yuri",
			);
			expect(back.revisions.map((r) => [r.number, r.author, r.note])).toEqual([
				[1, "yuri", "created"],
				[2, "claude", "Claude's edit of revision 1"],
				[3, "yuri", "Yuri's edit of revision 2"],
			]);
			expect(keys(back)).toEqual(first);
		});

		it("applies the rule to removing an entry, with the caller's numbers mapped to the copy", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.rust]);
			const rustRow = row(version, ids.rust).id;
			const left = await removeVersionItem(
				state.db,
				version.id,
				rustRow,
				LATER,
				"claude",
			);
			expect(left?.revision).toMatchObject({ number: 2, author: "claude" });
			// Claude's removal waits for Yuri: the entry stays, marked.
			expect(left?.items.map((i) => [i.itemId, i.removed])).toEqual([
				[ids.go, false],
				[ids.rust, true],
			]);
			const first = await getVersion(state.db, version.id, 1);
			expect(first?.items).toHaveLength(2);
			// Same author again: in place.
			const more = await removeVersionItem(
				state.db,
				version.id,
				"skill-go",
				LATEST,
				"claude",
			);
			expect(more?.revision.number).toBe(2);
			expect(more?.items.every((i) => i.removed)).toBe(true);
		});

		it("applies the rule to Yuri's section titles, but not to a rename or a submission link", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go]);
			const renamed = await updateVersion(
				state.db,
				version.id,
				{ name: "Renamed", submissionId: 5 },
				LATER,
				"claude",
			);
			expect(renamed?.revisions).toHaveLength(1);
			expect(renamed).toMatchObject({ name: "Renamed", submissionId: 5 });
			const same = await updateVersion(
				state.db,
				version.id,
				{ skillsTitle: "Stack" },
				LATER,
			);
			expect(same?.revisions).toHaveLength(1);
			expect(same?.revision.skillsTitle).toBe("Stack");
			// Claude's revision is not changed under it: his title edit copies it.
			await edit(version.id, [{ id: "skill-go", weight: 1 }], LATER, "claude");
			const other = await updateVersion(
				state.db,
				version.id,
				{ projectsTitle: "Work" },
				LATEST,
				"yuri",
			);
			expect(other?.revisions.map((r) => [r.number, r.author])).toEqual([
				[1, "yuri"],
				[2, "claude"],
				[3, "yuri"],
			]);
			expect(other?.revision).toMatchObject({
				skillsTitle: "Stack",
				projectsTitle: "Work",
			});
			// A title that does not change makes no revision.
			const nothing = await updateVersion(
				state.db,
				version.id,
				{ projectsTitle: "Work" },
				LATEST,
				"yuri",
			);
			expect(nothing?.revisions).toHaveLength(3);
		});

		it("copies a frozen revision for any author, and records who wrote the copy", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.job]);
			const first = version.items.map((i) => [i.slug, i.entryKey]);
			await freezeVersion(state.db, version.id, LATER);
			const byYuri = await edit(version.id, [{ id: "skill-go", weight: 1 }]);
			expect(byYuri.revisions.map((r) => [r.author, r.frozen, r.note])).toEqual(
				[
					["yuri", true, "created"],
					["yuri", false, "copy of revision 1 before edit"],
				],
			);
			await freezeVersion(state.db, version.id, LATER);
			const byClaude = await edit(
				version.id,
				[{ id: "skill-go", weight: 2 }],
				LATEST,
				"claude",
			);
			expect(byClaude.revisions.map((r) => [r.author, r.note])).toEqual([
				["yuri", "created"],
				["yuri", "copy of revision 1 before edit"],
				["claude", "copy of revision 2 before edit"],
			]);
			expect(byClaude.items.map((i) => [i.slug, i.entryKey])).toEqual(first);
		});

		it("keeps the review marks, the reasons and the review base when it copies", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.rust]);
			const revisionId = version.revision.id;
			await state.client.unsafe(
				`update cv_revision_items set review = 'pending', reason = 'asks for Go' where item_id = ${ids.go}`,
			);
			await state.client.unsafe(
				`update cv_revision_items set review = 'pending', removed = true where item_id = ${ids.rust}`,
			);
			await state.client.unsafe(
				`update cv_revisions set review_base_revision_id = ${revisionId} where id = ${revisionId}`,
			);
			const before = await marks(version.id);
			await edit(version.id, [{ itemId: ids.job }], LATER, "claude");
			const copied = await marks(version.id);
			expect(copied.slice(0, 2)).toEqual(before);
			expect(copied[0]).toMatchObject({
				review: "pending",
				reason: "asks for Go",
				removed: false,
			});
			expect(copied[1]).toMatchObject({ review: "pending", removed: true });
			const [revision] = await state.client.unsafe(
				"select review_base_revision_id from cv_revisions where number = 2",
			);
			expect(revision?.review_base_revision_id).toBe(revisionId);
		});

		it("records the author of an update from the pool and keeps the keys", async () => {
			const ids = await seed();
			const version = await make("V", [ids.go, ids.job]);
			const first = version.items.map((i) => [i.slug, i.entryKey]);
			const refreshed = await refreshVersion(
				state.db,
				version.id,
				LATER,
				"claude",
			);
			expect(refreshed?.version.revision).toMatchObject({
				number: 2,
				author: "claude",
			});
			expect(refreshed?.version.items.map((i) => [i.slug, i.entryKey])).toEqual(
				first,
			);
			const next = await refreshVersion(state.db, version.id, LATEST);
			expect(next?.version.revision).toMatchObject({
				number: 3,
				author: "yuri",
			});
		});

		describe("restoring a revision", () => {
			it("copies an old revision into a new newest one, keys kept, written by the caller", async () => {
				const ids = await seed();
				const version = await make("V", [ids.go, ids.job]);
				const first = version.items.map((i) => ({
					slug: i.slug,
					entryKey: i.entryKey,
					title: i.title,
					text: i.text,
					weight: i.weight,
				}));
				await freezeVersion(state.db, version.id, NOW);
				await edit(version.id, [
					{ id: "skill-go", weight: 2 },
					{ id: "cut-build-time", text: "Cut it" },
					{ kind: "skill", title: "Zig", weight: 3 },
				]);
				await updateVersion(
					state.db,
					version.id,
					{ skillsTitle: "Stack" },
					LATER,
				);

				const restored = await restoreRevision(
					state.db,
					version.id,
					1,
					LATEST,
					"claude",
				);
				expect(restored?.revision).toMatchObject({
					number: 3,
					author: "claude",
					note: "restored from revision 1",
					frozen: false,
					skillsTitle: "Skills",
				});
				expect(restored?.revisions).toHaveLength(3);
				expect(
					restored?.items.map((i) => ({
						slug: i.slug,
						entryKey: i.entryKey,
						title: i.title,
						text: i.text,
						weight: i.weight,
					})),
				).toEqual(first);
				// Nothing about the old revision changed.
				const old = await getVersion(state.db, version.id, 1);
				expect(old?.items).toHaveLength(first.length);
			});

			it("copies the review marks, the reasons and the entries proposed for removal too, accepting nothing", async () => {
				const ids = await seed();
				const version = await make("V", [ids.go, ids.rust, ids.job]);
				await state.client.unsafe(
					`update cv_revision_items set review = 'pending', reason = 'why' where item_id = ${ids.go}`,
				);
				await state.client.unsafe(
					`update cv_revision_items set review = 'pending', removed = true where item_id in (${ids.rust}, ${ids.job}, ${ids.b1}, ${ids.b2})`,
				);
				const before = await marks(version.id);
				const restored = await restoreRevision(
					state.db,
					version.id,
					1,
					LATER,
					"yuri",
				);
				expect(restored?.revision.number).toBe(2);
				expect(restored?.items).toHaveLength(5);
				expect(await marks(version.id)).toEqual(before);
				expect(restored?.pending).toBe(5);
			});

			it("restores a frozen revision as a new revision that is not frozen", async () => {
				const ids = await seed();
				const version = await make("V", [ids.go]);
				await freezeVersion(state.db, version.id, LATER);
				const restored = await restoreRevision(
					state.db,
					version.id,
					1,
					LATEST,
					"yuri",
				);
				expect(restored?.revisions.map((r) => [r.number, r.frozen])).toEqual([
					[1, true],
					[2, false],
				]);
				expect(restored?.revision.note).toBe("restored from revision 1");
				// Yuri's next edit is in place, in the restored revision.
				const edited = await edit(
					version.id,
					[{ id: "skill-go", weight: 3 }],
					LATEST,
				);
				expect(edited.revisions).toHaveLength(2);
				expect(edited.revision.number).toBe(2);
			});

			it("restores the newest revision too, and is null for a missing version or revision", async () => {
				const ids = await seed();
				const version = await make("V", [ids.go]);
				const same = await restoreRevision(
					state.db,
					version.id,
					1,
					LATER,
					"yuri",
				);
				expect(same?.revisions).toHaveLength(2);
				expect(
					await restoreRevision(state.db, version.id, 9, LATER, "yuri"),
				).toBeNull();
				expect(
					await restoreRevision(state.db, 999, 1, LATER, "yuri"),
				).toBeNull();
			});
		});
	});

	it("never has one entry key twice in a revision (the database holds it)", async () => {
		const ids = await seed();
		const version = await make("V", [ids.go]);
		await expect(
			state.client.unsafe(
				`insert into cv_revision_items (revision_id, kind, position, base_title, base_weight, entry_key)
				 select revision_id, kind, 5, 'Dup', 1, entry_key from cv_revision_items where item_id = ${ids.go}`,
			),
		).rejects.toThrow();
		expect(version.items).toHaveLength(1);
	});
});
