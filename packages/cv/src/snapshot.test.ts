import { describe, expect, it } from "vitest";
import { toCv } from "./cv.ts";
import {
	deleteItem,
	type ItemInput,
	type LibraryItem,
	setItems,
} from "./library.ts";
import { renderHtml } from "./render.ts";
import {
	getSnapshot,
	getSnapshotById,
	snapshotId,
	snapshotSendable,
	snapshotVersion,
	versionOfRevision,
} from "./snapshot.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import {
	createVersion,
	deleteVersion,
	getVersion,
	reviewVersion,
	setPicks,
	updateVersion,
} from "./versions.ts";

const NOW = new Date("2026-11-22T10:00:00Z");
const LATER = new Date("2026-11-22T11:00:00Z");
const LATEST = new Date("2026-11-22T12:00:00Z");

describe.skipIf(!databaseUrl)("snapshots of a CV against Postgres", () => {
	const state = useDatabase();

	const mk = async (items: ItemInput[]) =>
		(await setItems(state.db, items, NOW, "user")) as LibraryItem[];

	async function world() {
		const [name, summary, go, job, project] = (await mk([
			{ kind: "header", title: "name", text: "Sam Rivers" },
			{ kind: "summary", text: "Builds platforms." },
			{ kind: "skill", title: "Go", weight: 9 },
			{ kind: "experience", title: "Lead - Acme", period: "2020 to Present" },
			{ kind: "project", title: "Anvil" },
		])) as [LibraryItem, LibraryItem, LibraryItem, LibraryItem, LibraryItem];
		const [bullet] = await mk([
			{ kind: "bullet", parentId: job.id, text: "Cut the build to 6 minutes" },
		]);
		const cv = await createVersion(
			state.db,
			{
				name: "Main",
				itemIds: [name.id, summary.id, go.id, job.id, project.id],
			},
			NOW,
			"user",
		);
		await setPicks(
			state.db,
			cv.id,
			{ add: [{ item: (bullet as LibraryItem).id }] },
			NOW,
			"user",
		);
		return {
			name,
			summary,
			go,
			job,
			project,
			bullet: bullet as LibraryItem,
			cv,
		};
	}

	it("is taken while the CV needs approval, as Claude's proposal: added picks in, removed picks out (S67)", async () => {
		const w = await world();
		const [extra] = await mk([{ kind: "skill", title: "Rust", weight: 8 }]);
		await setPicks(
			state.db,
			w.cv.id,
			{
				remove: [w.job.id],
				add: [{ item: (extra as LibraryItem).id }],
				reason: "x",
			},
			LATER,
			"claude",
		);
		const taken = await snapshotVersion(state.db, w.cv.id, LATEST);
		expect(taken?.number).toBe(1);
		const snapshot = await getSnapshotById(
			state.db,
			taken?.revisionId as number,
		);
		const titles = snapshot?.items.map((item) => item.title ?? item.text);
		expect(titles).toContain("Rust");
		// The removed experience and its bullet are left out.
		expect(titles).not.toContain("Lead - Acme");
		expect(titles).not.toContain("Cut the build to 6 minutes");
		// The marks and the approval stay, for the user's review.
		expect(await getVersion(state.db, w.cv.id)).toMatchObject({
			needsApproval: true,
			pending: 3,
		});
		const revisionId = taken?.revisionId as number;
		expect(await snapshotSendable(state.db, revisionId)).toEqual({
			ok: false,
			reason: "waiting",
			versionId: w.cv.id,
			name: "Main",
		});
		expect(await snapshotVersion(state.db, 999, LATER)).toBeNull();
	});

	describe("whether a snapshot may be sent (S67)", () => {
		/** Claude adds Rust to the user's CV and the CV is attached unreviewed. */
		async function unreviewed() {
			const w = await world();
			const [rust] = (await setItems(
				state.db,
				[{ kind: "skill", title: "Rust", weight: 8 }],
				NOW,
				"claude",
			)) as LibraryItem[];
			await setPicks(
				state.db,
				w.cv.id,
				{ add: [{ item: (rust as LibraryItem).id }], reason: "x" },
				LATER,
				"claude",
			);
			const taken = await snapshotVersion(state.db, w.cv.id, LATER);
			return { w, rust: rust as LibraryItem, id: taken?.revisionId as number };
		}

		it("a snapshot of a reviewed CV is sent as it is, whatever the CV does later (S60)", async () => {
			const w = await world();
			const taken = await snapshotVersion(state.db, w.cv.id, LATER);
			const id = taken?.revisionId as number;
			await setPicks(state.db, w.cv.id, { remove: [w.go.id] }, LATEST, "user");
			expect(await snapshotSendable(state.db, id)).toEqual({ ok: true });
			await setPicks(
				state.db,
				w.cv.id,
				{ remove: [w.summary.id], reason: "x" },
				LATEST,
				"claude",
			);
			expect(await snapshotSendable(state.db, id)).toEqual({ ok: true });
			await deleteVersion(state.db, w.cv.id);
			expect(await snapshotSendable(state.db, id)).toEqual({ ok: true });
		});

		it("is sent after Accept all, and after a rename or a brief, with no new snapshot", async () => {
			const { w, id } = await unreviewed();
			await reviewVersion(state.db, w.cv.id, { all: "accept" }, LATEST);
			await updateVersion(
				state.db,
				w.cv.id,
				{ name: "Renamed", brief: "Wants Rust", submissionId: 7 },
				LATEST,
				"user",
			);
			expect(await snapshotSendable(state.db, id)).toEqual({ ok: true });
		});

		it("is refused as changed after a reject, or any change to what renders, until a new snapshot", async () => {
			const { w, rust, id } = await unreviewed();
			await reviewVersion(
				state.db,
				w.cv.id,
				{ decisions: [{ item: rust.id, decision: "reject" }] },
				LATEST,
			);
			expect(await snapshotSendable(state.db, id)).toEqual({
				ok: false,
				reason: "changed",
				versionId: w.cv.id,
				name: "Main",
			});
			const again = await snapshotVersion(state.db, w.cv.id, LATEST);
			expect(
				await snapshotSendable(state.db, again?.revisionId as number),
			).toEqual({ ok: true });

			// A template change of the user's after an approval changes it too.
			const next = await unreviewed2(w.cv.id);
			await reviewVersion(state.db, w.cv.id, { all: "accept" }, LATEST);
			await updateVersion(
				state.db,
				w.cv.id,
				{ template: "classic" },
				LATEST,
				"user",
			);
			expect(await snapshotSendable(state.db, next)).toMatchObject({
				reason: "changed",
			});
		});

		/** A second unreviewed snapshot of the same CV. */
		async function unreviewed2(versionId: number) {
			await updateVersion(
				state.db,
				versionId,
				{ skillsTitle: "Tech" },
				LATEST,
				"claude",
			);
			const taken = await snapshotVersion(state.db, versionId, LATEST);
			return taken?.revisionId as number;
		}

		it("is refused while Claude edits the text of its own item again, then as changed", async () => {
			const { w, rust, id } = await unreviewed();
			await reviewVersion(state.db, w.cv.id, { all: "accept" }, LATEST);
			expect(await snapshotSendable(state.db, id)).toEqual({ ok: true });
			await setItems(
				state.db,
				[{ id: rust.id, title: "Rust (async)" }],
				LATEST,
				"claude",
			);
			expect(await getVersion(state.db, w.cv.id)).toMatchObject({
				needsApproval: true,
			});
			expect(await snapshotSendable(state.db, id)).toMatchObject({
				reason: "waiting",
			});
			await reviewVersion(state.db, w.cv.id, { all: "accept" }, LATEST);
			expect(await snapshotSendable(state.db, id)).toMatchObject({
				reason: "changed",
			});
		});

		it("is refused when the CV is deleted", async () => {
			const { w, id } = await unreviewed();
			await deleteVersion(state.db, w.cv.id);
			expect(await snapshotSendable(state.db, id)).toEqual({
				ok: false,
				reason: "deleted",
			});
		});
	});

	it("copies the template, the section settings and one row per rendered item, numbered 1, 2", async () => {
		const w = await world();
		await updateVersion(
			state.db,
			w.cv.id,
			{ template: "classic", skillsTitle: "Tech", skillsMinWeight: 4 },
			LATER,
			"user",
		);
		const first = await snapshotVersion(
			state.db,
			w.cv.id,
			LATER,
			"sent to Acme",
		);
		expect(first).toMatchObject({ number: 1 });
		const second = await snapshotVersion(state.db, w.cv.id, LATEST);
		expect(second?.number).toBe(2);
		expect(await snapshotId(state.db, w.cv.id, 2)).toBe(second?.revisionId);

		const snapshot = await getSnapshotById(
			state.db,
			first?.revisionId as number,
		);
		expect(snapshot).toMatchObject({
			versionId: w.cv.id,
			versionName: "Main",
			number: 1,
			frozenAt: LATER,
			note: "sent to Acme",
			template: "classic",
			skillsTitle: "Tech",
			skillsMinWeight: 4,
			projectsTitle: "Projects",
			experienceTitle: "Professional Experience",
		});
		expect(snapshot?.items.map((i) => [i.kind, i.slug])).toEqual([
			["header", w.name.slug],
			["summary", w.summary.slug],
			["skill", w.go.slug],
			["experience", w.job.slug],
			["bullet", w.bullet.slug],
			["project", w.project.slug],
		]);
		const job = snapshot?.items.find((i) => i.kind === "experience");
		const bullet = snapshot?.items.find((i) => i.kind === "bullet");
		// The bullet sits under the copy of its parent, not under the library item.
		expect(bullet?.parentId).toBe(job?.id);
		expect(job?.itemId).toBe(w.job.id);
		expect(bullet).toMatchObject({
			text: "Cut the build to 6 minutes",
			itemId: w.bullet.id,
		});
		expect(
			(await getVersion(state.db, w.cv.id))?.items.every(
				(i) => i.pending === null,
			),
		).toBe(true);
	});

	it("is left out of what Claude proposes to remove, and has what it added, as the CV would be", async () => {
		const w = await world();
		// Claude's marks must be settled before attaching: settle by the user.
		await setPicks(state.db, w.cv.id, { remove: [w.go.id] }, LATER, "user");
		const taken = await snapshotVersion(state.db, w.cv.id, LATER);
		expect(taken?.version.items.map((i) => i.slug)).not.toContain(w.go.slug);
		const snapshot = await getSnapshotById(
			state.db,
			taken?.revisionId as number,
		);
		expect(snapshot?.items.map((i) => i.slug)).not.toContain(w.go.slug);
	});

	it("stays exact after the item is edited, after it is deleted, and after the CV is deleted", async () => {
		const w = await world();
		const live = await getVersion(state.db, w.cv.id);
		const before = renderHtml(toCv(live as NonNullable<typeof live>));
		const taken = await snapshotVersion(state.db, w.cv.id, LATER);
		const revisionId = taken?.revisionId as number;
		const renderSnapshot = async () => {
			const snapshot = await getSnapshotById(state.db, revisionId);
			return renderHtml(toCv(snapshot as NonNullable<typeof snapshot>));
		};
		// Rendering the snapshot is rendering the CV as it was.
		expect(await renderSnapshot()).toBe(before);

		// The item is edited: the CV changes, the snapshot does not.
		await setItems(
			state.db,
			[
				{ id: w.summary.id, text: "Something else entirely." },
				{ id: w.job.id, title: "Principal - Acme" },
				{ id: w.bullet.id, text: "Changed bullet" },
			],
			LATEST,
			"user",
		);
		const edited = await getVersion(state.db, w.cv.id);
		expect(renderHtml(toCv(edited as NonNullable<typeof edited>))).not.toBe(
			before,
		);
		expect(await renderSnapshot()).toBe(before);

		// An item is unpicked and deleted: the snapshot keeps its copy, with no item.
		await setPicks(
			state.db,
			w.cv.id,
			{ remove: [w.go.id, w.job.id] },
			LATEST,
			"user",
		);
		expect(await deleteItem(state.db, w.go.id)).toBe(true);
		expect(await deleteItem(state.db, w.job.id)).toBe(true);
		expect(await renderSnapshot()).toBe(before);
		const [copy] = await state.client.unsafe(
			`select item_id, text from cv_revision_items where revision_id = ${revisionId} and kind = 'bullet'`,
		);
		expect(copy).toMatchObject({
			item_id: null,
			text: "Cut the build to 6 minutes",
		});

		// The CV is deleted: the snapshot is still there, with no CV.
		expect(await versionOfRevision(state.db, revisionId)).toMatchObject({
			versionId: w.cv.id,
			name: "Main",
		});
		expect(await deleteVersion(state.db, w.cv.id)).toBe(true);
		expect(await versionOfRevision(state.db, revisionId)).toBeNull();
		const orphan = await getSnapshotById(state.db, revisionId);
		expect(orphan).toMatchObject({
			versionId: null,
			versionName: null,
			number: 1,
		});
		expect(await renderSnapshot()).toBe(before);
		expect(await getSnapshotById(state.db, 99999)).toBeNull();
	});

	it("is shown in the shape of a CV by CV and number", async () => {
		const w = await world();
		await snapshotVersion(state.db, w.cv.id, LATER, "first");
		await setPicks(state.db, w.cv.id, { remove: [w.go.id] }, LATEST, "user");
		await snapshotVersion(state.db, w.cv.id, LATEST);

		const one = await getSnapshot(state.db, w.cv.id, 1);
		expect(one).toMatchObject({
			id: w.cv.id,
			name: "Main",
			needsApproval: false,
			pending: 0,
			snapshot: { number: 1, frozenAt: LATER, note: "first" },
		});
		expect(one?.items.map((i) => i.slug)).toContain(w.go.slug);
		expect(one?.items[0]).toMatchObject({
			usedIn: [],
			contentBy: null,
			pending: null,
			reason: null,
		});
		const two = await getSnapshot(state.db, w.cv.id, 2);
		expect(two?.items.map((i) => i.slug)).not.toContain(w.go.slug);
		expect(two?.snapshot?.number).toBe(2);
		// The live CV is not a snapshot.
		expect((await getVersion(state.db, w.cv.id))?.snapshot).toBeNull();
		expect(await getSnapshot(state.db, w.cv.id, 3)).toBeNull();
		expect(await getSnapshot(state.db, 999, 1)).toBeNull();
		// toCv reads a snapshot like a CV.
		const rendered = toCv(one as NonNullable<typeof one>);
		expect(rendered.skills).toEqual(["Go"]);
	});
});
