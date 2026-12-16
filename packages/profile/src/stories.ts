// The story bank (ST6): the user's STAR stories, under the reviewed rule of the
// profile entries and stricter for AI callers. An AI caller writes only an
// unreviewed draft that says where its words came from, at most 5 a day and
// 20 waiting in all; it may edit or delete only its own unreviewed drafts and
// never review one. A draft is never shown as theirs until they review it. See
// "5. The story bank" in docs/designs/study-st6.md.
//
// Refusals carry every problem, in the study gates' `{ code, path, message }`
// shape, with codes from the study refusal list (`PAGE_REFUSALS` in
// `@exporter/blocks`, which this package does not import: the router maps
// `StoryRefusal`, and the study refusal test reads this file).
import {
	and,
	asc,
	count,
	eq,
	gte,
	inArray,
	isNull,
	lt,
	sql,
} from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import {
	type Competency,
	type Origin,
	profileStories,
	profileStoryDrafts,
} from "./tables.ts";

type Db = PgDatabase<PostgresJsQueryResultHKT>;

/** AI drafts created a day, all AI callers together. */
const DRAFTS_PER_DAY = 5;
/** Unreviewed AI drafts waiting at once. */
const DRAFTS_WAITING = 20;

export type StoryProblem = { code: string; path: string; message: string };

/** A story write refused, with every problem found. */
export class StoryRefusal extends Error {
	readonly problems: StoryProblem[];
	constructor(problems: StoryProblem[]) {
		super(`story_refused: ${problems.map((p) => p.message).join("; ")}`);
		this.name = "StoryRefusal";
		this.problems = problems;
	}
}

const problem = (
	code: string,
	path: string,
	message: string,
): StoryProblem => ({
	code,
	path,
	message,
});

export type StoredStory = typeof profileStories.$inferSelect;

export type StoryInput = {
	/** Left out creates a story. */
	id?: number;
	title: string;
	situation: string;
	task: string;
	action: string;
	result: string;
	competencies: Competency[];
	cvItemId?: number | null;
	originNote?: string | null;
};

export type StoryOptions = {
	/** `user` for the page and the CLI, `ai` for chat, MCP and agents. */
	origin: Origin;
	now: Date;
	/** When today started in the app's time zone: the daily cap counts from it. */
	dayStart: Date;
	/** The CV item IDs of these that exist (the router asks `packages/cv`). */
	cvItemsFound: (ids: number[]) => Promise<number[]>;
};

/** Stories by ID; `reviewed` true keeps the reviewed ones, false the drafts. */
export async function listStories(
	db: Db,
	query: { reviewed?: boolean; ids?: number[] } = {},
): Promise<StoredStory[]> {
	if (query.ids?.length === 0) return [];
	return db
		.select()
		.from(profileStories)
		.where(
			and(
				query.ids ? inArray(profileStories.id, query.ids) : undefined,
				query.reviewed === undefined
					? undefined
					: query.reviewed
						? sql`${profileStories.reviewedAt} is not null`
						: isNull(profileStories.reviewedAt),
			),
		)
		.orderBy(asc(profileStories.id));
}

/** An unreviewed AI draft: the only story an AI caller may touch. */
const isDraft = (story: StoredStory) =>
	story.origin === "ai" && story.reviewedAt === null;

/**
 * Creates or replaces a story, all or nothing. The user's write is theirs and
 * reviewed at once (a draft they edit becomes theirs). An AI caller's is an
 * unreviewed draft with `originNote`, within the caps, and replaces only an
 * unreviewed AI draft (no `overwrite`).
 */
export async function setStory(
	db: Db,
	input: StoryInput,
	options: StoryOptions,
): Promise<StoredStory> {
	const ai = options.origin === "ai";
	const cvItemId = input.cvItemId ?? null;
	const cvFound =
		cvItemId === null
			? true
			: (await options.cvItemsFound([cvItemId])).includes(cvItemId);
	return db.transaction(async (tx) => {
		// The caps count drafts other calls may be writing.
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext('profile_stories'))`,
		);
		const problems: StoryProblem[] = [];
		let existing: StoredStory | undefined;
		if (input.id !== undefined) {
			[existing] = await tx
				.select()
				.from(profileStories)
				.where(eq(profileStories.id, input.id))
				.for("update");
			if (!existing)
				problems.push(
					problem("story_unknown", "/id", `no story with ID ${input.id}`),
				);
			else if (ai && !isDraft(existing))
				problems.push(
					problem(
						"story_not_draft",
						"/id",
						`story ${input.id} is ${existing.reviewedAt ? "reviewed by the user" : "the user's"}; an AI caller edits only its own unreviewed drafts`,
					),
				);
		}
		const seen = new Set<string>();
		input.competencies.forEach((c, i) => {
			if (seen.has(c))
				problems.push(
					problem(
						"duplicate_competency",
						`/competencies/${i}`,
						`"${c}" is listed twice`,
					),
				);
			seen.add(c);
		});
		if (!cvFound)
			problems.push(
				problem(
					"cv_item_unknown",
					"/cvItemId",
					`no CV item with ID ${cvItemId}`,
				),
			);
		const originNote = input.originNote ?? existing?.originNote ?? null;
		if (ai && !originNote)
			problems.push(
				problem(
					"origin_note_required",
					"/originNote",
					"say where the words came from (the user's words in a conversation, a debrief note); a draft without it is refused",
				),
			);
		if (ai && input.id === undefined) {
			// Creations, not the drafts still there: deleting frees nothing today.
			await tx
				.delete(profileStoryDrafts)
				.where(lt(profileStoryDrafts.createdAt, options.dayStart));
			const [today] = await tx
				.select({ n: count() })
				.from(profileStoryDrafts)
				.where(gte(profileStoryDrafts.createdAt, options.dayStart));
			const [waiting] = await tx
				.select({ n: count() })
				.from(profileStories)
				.where(
					and(
						eq(profileStories.origin, "ai"),
						isNull(profileStories.reviewedAt),
					),
				);
			if ((today?.n ?? 0) >= DRAFTS_PER_DAY)
				problems.push(
					problem(
						"draft_cap",
						"/",
						`AI callers may draft ${DRAFTS_PER_DAY} stories a day; ${today?.n} drafted today`,
					),
				);
			else if ((waiting?.n ?? 0) >= DRAFTS_WAITING)
				problems.push(
					problem(
						"draft_cap",
						"/",
						`${waiting?.n} drafts are waiting for the user's review, the most there may be; they review or delete some first`,
					),
				);
		}
		if (problems.length > 0) throw new StoryRefusal(problems);
		if (ai && !existing)
			await tx.insert(profileStoryDrafts).values({ createdAt: options.now });
		const values = {
			title: input.title,
			situation: input.situation,
			task: input.task,
			action: input.action,
			result: input.result,
			competencies: input.competencies,
			cvItemId,
			origin: options.origin,
			originNote,
			reviewedAt: ai ? null : options.now,
			updatedAt: options.now,
		};
		const [row] = existing
			? await tx
					.update(profileStories)
					.set(values)
					.where(eq(profileStories.id, existing.id))
					.returning()
			: await tx
					.insert(profileStories)
					.values({ ...values, createdAt: options.now })
					.returning();
		return row as StoredStory;
	});
}

/**
 * Deletes a story; false when there is none. An AI caller deletes only an
 * unreviewed AI draft (`story_not_draft`).
 */
export async function deleteStory(
	db: Db,
	id: number,
	options: { origin: Origin },
): Promise<boolean> {
	return db.transaction(async (tx) => {
		const [story] = await tx
			.select()
			.from(profileStories)
			.where(eq(profileStories.id, id))
			.for("update");
		if (!story) return false;
		if (options.origin === "ai" && !isDraft(story))
			throw new StoryRefusal([
				problem(
					"story_not_draft",
					"/id",
					`story ${id} is not an unreviewed AI draft; only the user deletes it`,
				),
			]);
		await tx.delete(profileStories).where(eq(profileStories.id, id));
		return true;
	});
}

/**
 * Marks stories reviewed by the user (the operation is page and CLI only); one
 * already reviewed keeps its date. Changes nothing when any ID is unknown.
 */
export async function reviewStories(
	db: Db,
	ids: readonly number[],
	now: Date,
): Promise<StoredStory[]> {
	return db.transaction(async (tx) => {
		const found = await tx
			.select({ id: profileStories.id })
			.from(profileStories)
			.where(inArray(profileStories.id, [...ids]));
		const known = new Set(found.map((r) => r.id));
		const missing = ids
			.map((id, i) => ({ id, i }))
			.filter(({ id }) => !known.has(id));
		if (missing.length > 0)
			throw new StoryRefusal(
				missing.map(({ id, i }) =>
					problem("story_unknown", `/ids/${i}`, `no story with ID ${id}`),
				),
			);
		await tx
			.update(profileStories)
			.set({ reviewedAt: now, updatedAt: now })
			.where(
				and(
					inArray(profileStories.id, [...ids]),
					isNull(profileStories.reviewedAt),
				),
			);
		return tx
			.select()
			.from(profileStories)
			.where(inArray(profileStories.id, [...ids]))
			.orderBy(asc(profileStories.id));
	});
}
