import { describe, expect, it } from "vitest";
import { deleteItem, setItems } from "./pool.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import {
	createVersion,
	deleteVersion,
	freezeVersion,
	getVersion,
	listVersions,
	refreshVersion,
	removeVersionItem,
	revisionIds,
	setVersionItems,
	updateVersion,
	versionOfRevision,
} from "./versions.ts";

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
	) => {
		const result = await setVersionItems(state.db, versionId, items, now);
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
});
