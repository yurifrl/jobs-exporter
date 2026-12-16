// Story bank tests against a real Postgres (see store.test.ts for the setup:
// TEST_DATABASE_URL, a throwaway schema built from `tables.ts`, dropped at the end).

import { randomBytes } from "node:crypto";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	deleteStory,
	listStories,
	reviewStories,
	type StoryInput,
	type StoryOptions,
	StoryRefusal,
	setStory,
} from "./stories.ts";
import { profileStories, profileStoryDrafts } from "./tables.ts";

const URL_VARIABLE = "TEST_DATABASE_URL";
const databaseUrl = process.env[URL_VARIABLE] ?? "";

if (!databaseUrl) {
	process.stderr.write(
		`stories.test.ts: skipping the Postgres tests because ${URL_VARIABLE} is not set.\n`,
	);
}

const NOW = new Date("2026-12-04T15:00:00Z");
const DAY_START = new Date("2026-12-04T03:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

const opts = (
	origin: "user" | "ai",
	over: Partial<StoryOptions> = {},
): StoryOptions => ({
	origin,
	now: NOW,
	dayStart: DAY_START,
	cvItemsFound: async (ids) => ids.filter((id) => id === 7),
	...over,
});

const story = (over: Partial<StoryInput> = {}): StoryInput => ({
	title: "Cut the build time",
	situation: "The build took an hour.",
	task: "Make it faster.",
	action: "I cached the layers.",
	result: "It took ten minutes.",
	competencies: ["ownership"],
	originNote: "From Alex's words in a chat",
	...over,
});

const refusal = async (promise: Promise<unknown>): Promise<StoryRefusal> => {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(StoryRefusal);
	return error as StoryRefusal;
};
const codes = (r: StoryRefusal) => r.problems.map((p) => p.code);

describe.skipIf(!databaseUrl)(
	`story bank against Postgres (${URL_VARIABLE})`,
	() => {
		const schema = `stories_test_${randomBytes(4).toString("hex")}`;
		let client: postgres.Sql;
		let db: PostgresJsDatabase;

		beforeAll(async () => {
			const admin = postgres(databaseUrl, { max: 1, onnotice: () => {} });
			await admin.unsafe(`create schema ${schema}`);
			await admin.end();
			client = postgres(databaseUrl, {
				max: 4,
				onnotice: () => {},
				connection: { search_path: schema },
			});
			db = drizzle(client);
			const statements = await generateMigration(
				generateDrizzleJson({}),
				generateDrizzleJson({ profileStories, profileStoryDrafts }),
			);
			for (const statement of statements)
				await client.unsafe(statement.replaceAll('"public".', ""));
		});

		afterAll(async () => {
			if (!client) return;
			await client.unsafe(`drop schema ${schema} cascade`);
			await client.end({ timeout: 5 });
		});

		beforeEach(async () => {
			await client.unsafe(
				"truncate profile_stories, profile_story_drafts restart identity cascade",
			);
		});

		const aiDraft = (i = 0, o: Partial<StoryOptions> = {}) =>
			setStory(db, story({ title: `Draft ${i}` }), opts("ai", o));

		describe("creating", () => {
			it("the user's story is theirs, reviewed now, note optional", async () => {
				const row = await setStory(
					db,
					story({ originNote: null }),
					opts("user"),
				);
				expect(row.origin).toBe("user");
				expect(row.reviewedAt).toEqual(NOW);
				expect(row.originNote).toBeNull();
			});

			it("an AI draft is unreviewed and keeps its note", async () => {
				const row = await setStory(db, story(), opts("ai"));
				expect(row.origin).toBe("ai");
				expect(row.reviewedAt).toBeNull();
				expect(row.originNote).toBe("From Alex's words in a chat");
			});

			it("an AI draft without a note is refused", async () => {
				const r = await refusal(
					setStory(db, story({ originNote: null }), opts("ai")),
				);
				expect(codes(r)).toEqual(["origin_note_required"]);
				expect(await listStories(db)).toHaveLength(0);
			});
		});

		describe("caps", () => {
			it("refuses the 6th AI draft of the day", async () => {
				for (let i = 0; i < 5; i++) await aiDraft(i);
				// Review them so the waiting cap does not apply.
				await reviewStories(
					db,
					(await listStories(db)).map((s) => s.id),
					NOW,
				);
				const r = await refusal(aiDraft(5));
				expect(codes(r)).toEqual(["draft_cap"]);
				expect(await listStories(db)).toHaveLength(5);
			});

			it("deleting its drafts does not give an AI caller more that day", async () => {
				let created = 0;
				for (let round = 0; round < 3; round++) {
					const ids: number[] = [];
					for (let i = 0; i < 5; i++) {
						const made = await aiDraft(round * 5 + i).then(
							(row) => row,
							() => undefined,
						);
						if (made) {
							created++;
							ids.push(made.id);
						}
					}
					for (const id of ids) await deleteStory(db, id, { origin: "ai" });
				}
				expect(created).toBe(5);
				const r = await refusal(aiDraft(99));
				expect(codes(r)).toEqual(["draft_cap"]);
			});

			it("the user editing a draft does not give an AI caller another that day", async () => {
				const drafts = [];
				for (let i = 0; i < 5; i++) drafts.push(await aiDraft(i));
				for (const d of drafts)
					await setStory(db, story({ id: d.id }), opts("user"));
				const r = await refusal(aiDraft(5));
				expect(codes(r)).toEqual(["draft_cap"]);
			});

			it("deleting drafts frees the 20-waiting cap (the day cap still holds)", async () => {
				for (let d = 4; d >= 1; d--) {
					const now = new Date(NOW.getTime() - d * DAY);
					const dayStart = new Date(DAY_START.getTime() - d * DAY);
					for (let i = 0; i < 5; i++)
						await aiDraft(d * 5 + i, { now, dayStart });
				}
				const [oldest] = await listStories(db, { reviewed: false });
				if (!oldest) throw new Error("no draft");
				await deleteStory(db, oldest.id, { origin: "user" });
				expect((await aiDraft(99)).origin).toBe("ai");
			});

			it("a draft created before dayStart does not count today", async () => {
				const yesterday = new Date(NOW.getTime() - DAY);
				for (let i = 0; i < 5; i++)
					await aiDraft(i, {
						now: yesterday,
						dayStart: new Date(DAY_START.getTime() - DAY),
					});
				const row = await aiDraft(9);
				expect(row.origin).toBe("ai");
			});

			it("20 unreviewed drafts waiting refuse a new one on a fresh day", async () => {
				for (let d = 4; d >= 1; d--) {
					const now = new Date(NOW.getTime() - d * DAY);
					const dayStart = new Date(DAY_START.getTime() - d * DAY);
					for (let i = 0; i < 5; i++)
						await aiDraft(d * 5 + i, { now, dayStart });
				}
				expect(await listStories(db, { reviewed: false })).toHaveLength(20);
				const r = await refusal(aiDraft(99));
				expect(codes(r)).toEqual(["draft_cap"]);
				expect(r.problems[0]?.message).toContain("waiting");
			});

			it("with 20 waiting the user is never capped", async () => {
				for (let d = 4; d >= 1; d--) {
					const now = new Date(NOW.getTime() - d * DAY);
					const dayStart = new Date(DAY_START.getTime() - d * DAY);
					for (let i = 0; i < 5; i++)
						await aiDraft(d * 5 + i, { now, dayStart });
				}
				for (let i = 0; i < 8; i++)
					await setStory(db, story({ title: `Mine ${i}` }), opts("user"));
				expect(await listStories(db)).toHaveLength(28);
			});
		});

		describe("who may edit and delete", () => {
			it("an AI caller cannot edit or delete the user's story", async () => {
				const mine = await setStory(db, story(), opts("user"));
				const edit = await refusal(
					setStory(db, story({ id: mine.id, title: "X" }), opts("ai")),
				);
				expect(codes(edit)).toEqual(["story_not_draft"]);
				const del = await refusal(deleteStory(db, mine.id, { origin: "ai" }));
				expect(codes(del)).toEqual(["story_not_draft"]);
				expect((await listStories(db, { ids: [mine.id] }))[0]?.title).toBe(
					mine.title,
				);
			});

			it("an AI caller cannot touch a reviewed AI draft", async () => {
				const draft = await aiDraft();
				await reviewStories(db, [draft.id], NOW);
				const edit = await refusal(
					setStory(db, story({ id: draft.id }), opts("ai")),
				);
				expect(codes(edit)).toEqual(["story_not_draft"]);
				const del = await refusal(deleteStory(db, draft.id, { origin: "ai" }));
				expect(codes(del)).toEqual(["story_not_draft"]);
			});

			it("an AI caller edits and deletes its own unreviewed draft", async () => {
				const draft = await aiDraft();
				const edited = await setStory(
					db,
					story({ id: draft.id, title: "Edited", originNote: undefined }),
					opts("ai"),
				);
				expect(edited.title).toBe("Edited");
				expect(edited.reviewedAt).toBeNull();
				expect(edited.origin).toBe("ai");
				expect(edited.originNote).toBe(draft.originNote);
				expect(await deleteStory(db, draft.id, { origin: "ai" })).toBe(true);
				expect(await listStories(db)).toHaveLength(0);
			});

			it("the user editing an AI draft makes it theirs and reviewed", async () => {
				const draft = await aiDraft();
				const edited = await setStory(
					db,
					story({ id: draft.id, title: "Mine now" }),
					opts("user"),
				);
				expect(edited.origin).toBe("user");
				expect(edited.reviewedAt).toEqual(NOW);
				expect(edited.id).toBe(draft.id);
			});

			it("unknown ids: setStory refuses, deleteStory returns false", async () => {
				const r = await refusal(setStory(db, story({ id: 999 }), opts("user")));
				expect(codes(r)).toEqual(["story_unknown"]);
				expect(await deleteStory(db, 999, { origin: "user" })).toBe(false);
				expect(await deleteStory(db, 999, { origin: "ai" })).toBe(false);
			});
		});

		describe("validation", () => {
			it("refuses a competency listed twice", async () => {
				const r = await refusal(
					setStory(
						db,
						story({ competencies: ["ownership", "delivery", "ownership"] }),
						opts("user"),
					),
				);
				expect(r.problems).toEqual([
					expect.objectContaining({
						code: "duplicate_competency",
						path: "/competencies/2",
					}),
				]);
			});

			it("refuses a CV item that does not exist, accepts one that does", async () => {
				const r = await refusal(
					setStory(db, story({ cvItemId: 8 }), opts("user")),
				);
				expect(codes(r)).toEqual(["cv_item_unknown"]);
				const ok = await setStory(db, story({ cvItemId: 7 }), opts("user"));
				expect(ok.cvItemId).toBe(7);
			});

			it("one refusal lists every problem", async () => {
				const r = await refusal(
					setStory(
						db,
						story({
							originNote: null,
							competencies: ["ownership", "ownership"],
							cvItemId: 8,
						}),
						opts("ai"),
					),
				);
				expect(codes(r).sort()).toEqual(
					[
						"cv_item_unknown",
						"duplicate_competency",
						"origin_note_required",
					].sort(),
				);
				expect(await listStories(db)).toHaveLength(0);
			});
		});

		describe("reviewStories", () => {
			it("marks drafts reviewed and keeps an earlier review date", async () => {
				const early = new Date("2026-12-01T10:00:00Z");
				const reviewedAlready = await setStory(
					db,
					story({ title: "Old" }),
					opts("user", { now: early }),
				);
				const draft = await aiDraft();
				const rows = await reviewStories(
					db,
					[reviewedAlready.id, draft.id],
					NOW,
				);
				expect(rows.find((r) => r.id === draft.id)?.reviewedAt).toEqual(NOW);
				expect(
					rows.find((r) => r.id === reviewedAlready.id)?.reviewedAt,
				).toEqual(early);
			});

			it("refuses unknown ids and changes nothing", async () => {
				const draft = await aiDraft();
				const r = await refusal(reviewStories(db, [draft.id, 999], NOW));
				expect(codes(r)).toEqual(["story_unknown"]);
				expect(r.problems[0]?.path).toBe("/ids/1");
				expect(
					(await listStories(db, { ids: [draft.id] }))[0]?.reviewedAt,
				).toBeNull();
			});
		});

		describe("listStories", () => {
			it("filters by reviewed and by ids", async () => {
				const mine = await setStory(db, story({ title: "Mine" }), opts("user"));
				const draft = await aiDraft();
				expect((await listStories(db)).map((s) => s.id)).toEqual([
					mine.id,
					draft.id,
				]);
				expect(
					(await listStories(db, { reviewed: true })).map((s) => s.id),
				).toEqual([mine.id]);
				expect(
					(await listStories(db, { reviewed: false })).map((s) => s.id),
				).toEqual([draft.id]);
				expect(
					(await listStories(db, { ids: [draft.id] })).map((s) => s.id),
				).toEqual([draft.id]);
				expect(await listStories(db, { ids: [] })).toEqual([]);
				expect(
					await listStories(db, { ids: [mine.id], reviewed: false }),
				).toEqual([]);
			});
		});

		describe("the database itself", () => {
			const insert = (over: Record<string, unknown>) =>
				db.insert(profileStories).values({
					title: "t",
					situation: "s",
					task: "t",
					action: "a",
					result: "r",
					competencies: ["ownership"],
					origin: "user",
					...over,
				});
			const code = async (p: Promise<unknown>) => {
				const e = (await p.then(
					() => undefined,
					(x: unknown) => x,
				)) as { cause?: { code?: string }; code?: string } | undefined;
				return e?.cause?.code ?? e?.code;
			};

			it("refuses an ai row with no origin_note", async () => {
				expect(await code(insert({ origin: "ai", originNote: null }))).toBe(
					"23514",
				);
				await expect(
					insert({ origin: "ai", originNote: "from a chat" }),
				).resolves.toBeDefined();
			});

			it("refuses a competency outside the list", async () => {
				expect(await code(insert({ competencies: ["wizardry"] }))).toBe(
					"23514",
				);
			});
		});
	},
);
