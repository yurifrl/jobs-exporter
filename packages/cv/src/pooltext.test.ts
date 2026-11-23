import { describe, expect, it } from "vitest";
import { toCv } from "./cv.ts";
import { importYaml } from "./import.ts";
import { CvInputError, listItems, setItems } from "./pool.ts";
import type { Author } from "./tables.ts";
import { databaseUrl, useDatabase } from "./testdb.ts";
import {
	compareRevisions,
	createVersion,
	freezeVersion,
	getVersion,
	refreshVersion,
	reviewVersion,
	setVersionItems,
} from "./versions.ts";
import { exportYaml } from "./yaml.ts";

const NOW = new Date("2026-11-22T10:00:00Z");
const LATER = new Date("2026-11-22T11:00:00Z");
const LATEST = new Date("2026-11-22T12:00:00Z");

describe.skipIf(!databaseUrl)("pool text written by Claude", () => {
	const state = useDatabase();

	const write = (
		items: Parameters<typeof setItems>[1],
		author: Author,
		now = LATER,
	) => setItems(state.db, items, now, author);
	const contentBy = async (slug: string) =>
		(await listItems(state.db, { archived: "all" })).find(
			(i) => i.slug === slug,
		)?.contentBy;
	const entry = (
		version: NonNullable<Awaited<ReturnType<typeof getVersion>>>,
		slug: string,
	) => {
		const found = version.items.find((item) => item.slug === slug);
		if (!found) throw new Error(`No entry ${slug}`);
		return found;
	};

	describe("who wrote the content", () => {
		it("is whoever creates the item, and whoever changes its content to another value", async () => {
			const [mine] = await write(
				[{ kind: "skill", title: "Mine", weight: 5 }],
				"yuri",
				NOW,
			);
			const [theirs] = await write(
				[{ kind: "skill", title: "Theirs", weight: 5 }],
				"claude",
				NOW,
			);
			expect(mine?.contentBy).toBe("yuri");
			expect(theirs?.contentBy).toBe("claude");
			// Claude changes Yuri's text; Yuri changes Claude's.
			const [changed] = await write([{ id: "mine", weight: 7 }], "claude");
			expect(changed?.contentBy).toBe("claude");
			const [back] = await write(
				[{ id: "theirs", title: "Theirs, mine now" }],
				"yuri",
			);
			expect(back?.contentBy).toBe("yuri");
		});

		it("is left alone by a rename, an archive, a note, a position or the same value", async () => {
			await write([{ kind: "skill", title: "Mine", weight: 5 }], "yuri", NOW);
			const [same] = await write(
				[
					{
						id: "mine",
						slug: "mine-renamed",
						archived: true,
						note: "n",
						position: 4,
					},
					{ id: "mine-renamed", weight: 5, title: "Mine" },
				],
				"claude",
			);
			expect(same?.contentBy).toBe("yuri");
			expect(await contentBy("mine-renamed")).toBe("yuri");
		});

		it("is Yuri's after he marks the text as read, which an AI cannot do", async () => {
			await write(
				[{ kind: "skill", title: "Theirs", weight: 5 }],
				"claude",
				NOW,
			);
			await expect(
				write([{ id: "theirs", reviewed: true }], "claude"),
			).rejects.toThrow(CvInputError);
			await expect(
				write([{ id: "theirs", reviewed: true }], "claude"),
			).rejects.toThrow(/only Yuri marks/);
			expect(await contentBy("theirs")).toBe("claude");
			const [read] = await write([{ id: "theirs", reviewed: true }], "yuri");
			expect(read).toMatchObject({
				contentBy: "yuri",
				weight: 5,
				title: "Theirs",
			});
			// A write that changes nothing and is not reviewed stays Claude's.
			await write([{ kind: "skill", title: "Other", weight: 2 }], "claude");
			await write([{ id: "other", note: "n" }], "yuri");
			expect(await contentBy("other")).toBe("claude");
		});

		it("is Claude's for what an import by an AI creates", async () => {
			const yaml = (title: string) =>
				`title: Dev\nproficiencies:\n  items:\n    - title: ${title}\n      weight: 4\n`;
			await importYaml(
				state.db,
				yaml("ByClaude"),
				{ name: "One", author: "claude" },
				NOW,
			);
			await importYaml(
				state.db,
				yaml("ByYuri"),
				{ name: "Two", author: "yuri" },
				NOW,
			);
			expect(await contentBy("byclaude")).toBe("claude");
			expect(await contentBy("byyuri")).toBe("yuri");
			// The header line both files have was created by the first import.
			expect(await contentBy("role")).toBe("claude");
		});
	});

	describe("updating a version from the pool", () => {
		/** Four skills; the version and a second one have them all. */
		async function setup() {
			await write(
				[
					{ kind: "skill", title: "Alpha", weight: 5 },
					{ kind: "skill", title: "Beta", weight: 5 },
					{ kind: "skill", title: "Gamma", weight: 5 },
					{ kind: "skill", title: "Delta", weight: 5 },
				],
				"yuri",
				NOW,
			);
			const picks = ["alpha", "beta", "gamma", "delta"];
			const version = await createVersion(
				state.db,
				{ name: "V", itemIds: picks },
				NOW,
				"yuri",
			);
			const other = await createVersion(
				state.db,
				{ name: "W", itemIds: picks },
				NOW,
				"yuri",
			);
			return { version, other };
		}
		const refresh = async (versionId: number, author: Author = "yuri") => {
			const result = await refreshVersion(state.db, versionId, LATEST, author);
			if (!result) throw new Error("no version");
			return result.version;
		};

		it("marks only the entries whose shown text changed to Claude's", async () => {
			const { version } = await setup();
			// Gamma has an edit of Yuri's on the weight; Delta already waits.
			await setVersionItems(
				state.db,
				version.id,
				[{ id: "gamma", weight: 6 }],
				LATER,
				"yuri",
			);
			await setVersionItems(
				state.db,
				version.id,
				[{ id: "delta", position: -1, reason: "moved first" }],
				LATER,
				"claude",
			);
			await write(
				[
					{ id: "alpha", weight: 7 },
					{ id: "gamma", weight: 7 },
					{ id: "delta", weight: 7 },
				],
				"claude",
			);
			await write([{ id: "beta", weight: 7 }], "yuri");

			const read = await refresh(version.id);
			expect(read.revision).toMatchObject({ number: 3, author: "yuri" });
			const r2 = await getVersion(state.db, version.id, 2);
			// Claude-written, no edit over it: marked, against the revision updated from.
			expect(entry(read, "alpha")).toMatchObject({
				weight: 7,
				review: "pending",
				reason: "Claude changed this pool entry.",
				reviewBaseRevisionId: r2?.revision.id,
				change: "reworded",
				poolContentBy: "claude",
			});
			expect(entry(read, "alpha").before?.weight).toBe(5);
			// Yuri-written: not marked, though the text changed.
			expect(entry(read, "beta")).toMatchObject({
				weight: 7,
				review: null,
				poolContentBy: "yuri",
			});
			// An edit hides the change: as before, with the edit kept.
			expect(entry(read, "gamma")).toMatchObject({
				weight: 6,
				review: null,
				baseChanged: true,
				poolContentBy: "claude",
			});
			// Already waiting: keeps its base and reason.
			expect(entry(read, "delta")).toMatchObject({
				review: "pending",
				reason: "moved first",
				reviewBaseRevisionId: (await getVersion(state.db, version.id, 1))
					?.revision.id,
			});
			expect(read.pending).toBe(2);
		});

		it("is refused for attaching while such a change waits", async () => {
			const { version } = await setup();
			await write([{ id: "alpha", weight: 7 }], "claude");
			await refresh(version.id);
			await expect(freezeVersion(state.db, version.id, LATEST)).rejects.toThrow(
				/1 change waits for review/,
			);
		});

		it("is given back by a reject, as an edit that shows the pool's text beside it", async () => {
			const { version } = await setup();
			await write([{ id: "alpha", weight: 7 }], "claude");
			await refresh(version.id);
			const done = await reviewVersion(
				state.db,
				version.id,
				{ decisions: [{ entry: "alpha", decision: "reject" }] },
				LATEST,
				"yuri",
			);
			expect(entry(done as never, "alpha")).toMatchObject({
				weight: 5,
				overridden: ["weight"],
				baseChanged: true,
				review: null,
				base: { weight: 7 },
			});
			expect(done?.pending).toBe(0);
			// Text, not only a number: the old words come back too.
			await write([{ id: "beta", title: "Beta, reworded" }], "claude");
			const again = await refresh(version.id);
			expect(entry(again, "beta")).toMatchObject({
				title: "Beta, reworded",
				review: "pending",
			});
			const rejected = await reviewVersion(
				state.db,
				version.id,
				{ decisions: [{ entry: "beta", decision: "reject" }] },
				LATEST,
				"yuri",
			);
			expect(entry(rejected as never, "beta")).toMatchObject({
				title: "Beta",
				overridden: ["title"],
			});
		});

		it("gives back a blank text on a reject: the new paragraph does not stay", async () => {
			await write(
				[
					{
						kind: "experience",
						title: "Engineer - Acme",
						period: "2020 to now",
					},
				],
				"yuri",
				NOW,
			);
			const version = await createVersion(
				state.db,
				{ name: "V", itemIds: ["engineer-acme"] },
				NOW,
				"yuri",
			);
			const before = await getVersion(state.db, version.id);
			// Claude adds a context paragraph the experience did not have.
			await write(
				[{ id: "engineer-acme", text: "A maker of anvils." }],
				"claude",
			);
			const updated = await refresh(version.id);
			expect(entry(updated, "engineer-acme")).toMatchObject({
				text: "A maker of anvils.",
				review: "pending",
				change: "reworded",
			});
			const done = await reviewVersion(
				state.db,
				version.id,
				{ decisions: [{ entry: "engineer-acme", decision: "reject" }] },
				LATEST,
				"yuri",
			);
			const kept = entry(done as never, "engineer-acme");
			// Blank is the edit; the pool's text is beside it.
			expect(kept).toMatchObject({
				text: "",
				overridden: ["text"],
				baseChanged: true,
				review: null,
				base: { text: "A maker of anvils." },
			});
			// Nothing of the paragraph is in the CV or the file.
			expect(toCv(done as never).experiences[0]?.context).toBeNull();
			expect(exportYaml(done as never)).not.toContain("anvils");
			// Against the revision before it, the text did not change; the edit is kept.
			const compared = await compareRevisions(state.db, version.id, {
				withRevision: before?.revision.number,
			});
			expect(
				compared.entries.find((e) => e.slug === "engineer-acme")?.change,
			).toBe("editKept");
			expect(compared.counts).toMatchObject({
				reworded: 0,
				added: 0,
				removed: 0,
			});
			// Yuri reverting to the pool clears the empty edit.
			const reverted = await setVersionItems(
				state.db,
				version.id,
				[{ id: "engineer-acme", text: null }],
				LATEST,
				"yuri",
			);
			expect(entry(reverted as never, "engineer-acme")).toMatchObject({
				text: "A maker of anvils.",
				overridden: [],
			});
		});

		it("refuses to reject when the entry had no weight and the pool gives it one", async () => {
			await write([{ kind: "skill", title: "Alpha", weight: 5 }], "yuri", NOW);
			const version = await createVersion(
				state.db,
				{ name: "V", itemIds: ["alpha"] },
				NOW,
				"yuri",
			);
			// A skill needs a weight, so make the entry's pool copy weightless by hand.
			await state.client.unsafe(
				"update cv_revision_items set base_weight = null, override_weight = null",
			);
			await write([{ id: "alpha", weight: 7 }], "claude");
			await refresh(version.id);
			await expect(
				reviewVersion(
					state.db,
					version.id,
					{ decisions: [{ entry: "alpha", decision: "reject" }] },
					LATEST,
					"yuri",
				),
			).rejects.toThrow(/edit the weight instead/);
		});

		it("is read by an accept, so another version that updates later is not marked", async () => {
			const { version, other } = await setup();
			await write([{ id: "alpha", weight: 7 }], "claude");
			await refresh(version.id);
			expect(await contentBy("alpha")).toBe("claude");
			const done = await reviewVersion(
				state.db,
				version.id,
				{ all: "accept" },
				LATEST,
				"yuri",
			);
			expect(entry(done as never, "alpha")).toMatchObject({
				weight: 7,
				review: null,
			});
			expect(await contentBy("alpha")).toBe("yuri");
			const second = await refresh(other.id);
			expect(entry(second, "alpha")).toMatchObject({ weight: 7, review: null });
			expect(second.pending).toBe(0);
		});

		it("is not flipped by an accept when the entry still shows older text", async () => {
			const { version } = await setup();
			await write([{ id: "alpha", weight: 7 }], "claude");
			await setVersionItems(
				state.db,
				version.id,
				[{ id: "alpha", weight: 6, reason: "mine" }],
				LATER,
				"claude",
			);
			await reviewVersion(
				state.db,
				version.id,
				{ all: "accept" },
				LATEST,
				"yuri",
			);
			// Its base is still the old text, not what the pool says now.
			expect(await contentBy("alpha")).toBe("claude");
		});
	});

	describe("Yuri taking Claude's pool text himself", () => {
		it("is his own act: not marked when he adds it, or picks it for a new version", async () => {
			await write(
				[
					{ kind: "skill", title: "Theirs", weight: 5 },
					{ kind: "skill", title: "Mine", weight: 5 },
				],
				"claude",
				NOW,
			);
			const picked = await createVersion(
				state.db,
				{ name: "Picked", itemIds: ["theirs"] },
				LATER,
				"yuri",
			);
			expect(entry(picked, "theirs")).toMatchObject({
				review: null,
				poolContentBy: "claude",
			});
			const added = await setVersionItems(
				state.db,
				picked.id,
				[{ itemId: "mine" }],
				LATER,
				"yuri",
			);
			expect(entry(added as never, "mine")).toMatchObject({ review: null });
			expect(added?.pending).toBe(0);
		});

		it("is listed with the pool items and the entries", async () => {
			await write(
				[{ kind: "skill", title: "Theirs", weight: 5 }],
				"claude",
				NOW,
			);
			await write([{ kind: "skill", title: "Mine", weight: 5 }], "yuri", NOW);
			const version = await createVersion(
				state.db,
				{ name: "V", itemIds: ["theirs"] },
				NOW,
				"yuri",
			);
			const read = await getVersion(state.db, version.id, undefined, {
				withPool: true,
			});
			expect(read?.pool?.map((p) => [p.slug, p.contentBy])).toEqual([
				["mine", "yuri"],
			]);
			expect(entry(read as never, "theirs").poolContentBy).toBe("claude");
			const own = await setVersionItems(
				state.db,
				version.id,
				[{ kind: "skill", title: "Own", weight: 1 }],
				LATER,
				"yuri",
			);
			expect(entry(own as never, "own").poolContentBy).toBeNull();
		});
	});
});
