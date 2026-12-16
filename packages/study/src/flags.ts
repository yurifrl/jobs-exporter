// The user's "this is wrong" on a card or a page block. Flags resolve themselves
// (pages.ts and cards.ts): a retired or deleted card's flags, and a block's
// when a new page version changes or removes it.
import { asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Db } from "./db.ts";
import { topicBySlug } from "./demand.ts";
import { orderedBlocks } from "./page-document.ts";
import { StudyNotFound } from "./refusal.ts";
import {
	type StartedBy,
	studyCards,
	studyFlags,
	studyPages,
	studyTopics,
} from "./tables.ts";

export type FlagRow = typeof studyFlags.$inferSelect;
export type FlagWithTopic = FlagRow & { topic: string };

export type FlagInput =
	| { cardId: number; note?: string }
	| { topic: string; block: string; note?: string };

async function withTopics(db: Db, flags: FlagRow[]): Promise<FlagWithTopic[]> {
	const cardIds = flags.flatMap((f) => (f.cardId === null ? [] : [f.cardId]));
	const pageIds = flags.flatMap((f) => (f.pageId === null ? [] : [f.pageId]));
	const cards = cardIds.length
		? await db
				.select({ id: studyCards.id, slug: studyTopics.slug })
				.from(studyCards)
				.innerJoin(studyTopics, eq(studyTopics.id, studyCards.topicId))
				.where(inArray(studyCards.id, cardIds))
		: [];
	const pages = pageIds.length
		? await db
				.select({ id: studyPages.id, slug: studyTopics.slug })
				.from(studyPages)
				.innerJoin(studyTopics, eq(studyTopics.id, studyPages.topicId))
				.where(inArray(studyPages.id, pageIds))
		: [];
	return flags.map((flag) => ({
		...flag,
		topic:
			(flag.cardId !== null
				? cards.find((c) => c.id === flag.cardId)?.slug
				: pages.find((p) => p.id === flag.pageId)?.slug) ?? "",
	}));
}

export async function addFlag(
	db: Db,
	input: FlagInput,
	options: { startedBy: StartedBy; now: Date },
): Promise<FlagWithTopic> {
	const note = input.note ?? null;
	let values: Pick<FlagRow, "cardId" | "pageId" | "blockKey">;
	if ("cardId" in input) {
		const [card] = await db
			.select({ id: studyCards.id })
			.from(studyCards)
			.where(eq(studyCards.id, input.cardId));
		if (!card) throw new StudyNotFound(`No card with ID ${input.cardId}`);
		values = { cardId: card.id, pageId: null, blockKey: null };
	} else {
		const topic = await topicBySlug(db, input.topic);
		const [page] = topic
			? await db
					.select()
					.from(studyPages)
					.where(eq(studyPages.topicId, topic.id))
			: [];
		if (!page)
			throw new StudyNotFound(`The topic "${input.topic}" has no page`);
		if (!orderedBlocks(page.document).some(([key]) => key === input.block)) {
			throw new StudyNotFound(
				`The page "${input.topic}" has no block "${input.block}"`,
			);
		}
		values = { cardId: null, pageId: page.id, blockKey: input.block };
	}
	const [row] = await db
		.insert(studyFlags)
		.values({
			...values,
			note,
			startedBy: options.startedBy,
			createdAt: options.now,
		})
		.returning();
	const [flag] = await withTopics(db, [row as FlagRow]);
	return flag as FlagWithTopic;
}

export async function listFlags(
	db: Db,
	open: "yes" | "no" | "all" = "yes",
): Promise<FlagWithTopic[]> {
	const rows = await db
		.select()
		.from(studyFlags)
		.where(
			open === "all"
				? undefined
				: open === "yes"
					? isNull(studyFlags.resolvedAt)
					: isNotNull(studyFlags.resolvedAt),
		)
		.orderBy(asc(studyFlags.id));
	return withTopics(db, rows);
}
