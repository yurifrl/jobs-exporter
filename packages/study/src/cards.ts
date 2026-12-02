// Flash cards (L8, L23): created by `addCards`, never edited, retired with an
// optional replacement that takes their place in every deck. The daily cap
// holds AI callers to 20 new cards (L24).
import { type PageProblem, problem } from "@exporter/blocks";
import {
	and,
	asc,
	count,
	eq,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	sql,
} from "drizzle-orm";
import { dayBounds } from "./day.ts";
import type { Db } from "./db.ts";
import { emptyCard } from "./fsrs.ts";
import { type CardRow, rewriteDecks } from "./pages.ts";
import { StudyNotFound, StudyRefusal } from "./refusal.ts";
import {
	AI_CALLERS,
	type StartedBy,
	studyCards,
	studyFlags,
	studySources,
	studyTopics,
} from "./tables.ts";

/** The most new cards AI callers may create per local day (L24). */
export const CARD_CAP = 20;

export type { CardRow };
/** A card with its topic's slug. */
export type CardWithTopic = CardRow & { topic: string };

export type CardInput = {
	topic: string;
	front: string;
	back: string;
	source: number;
};

/** Lower case, whitespace collapsed: two fronts with the same key are the same card. */
export function frontKey(front: string): string {
	return front.trim().toLowerCase().replace(/\s+/g, " ");
}

async function withTopics(db: Db, cards: CardRow[]): Promise<CardWithTopic[]> {
	if (cards.length === 0) return [];
	const topics = await db
		.select({ id: studyTopics.id, slug: studyTopics.slug })
		.from(studyTopics)
		.where(inArray(studyTopics.id, [...new Set(cards.map((c) => c.topicId))]));
	const slugOf = new Map(topics.map((t) => [t.id, t.slug]));
	return cards.map((card) => ({
		...card,
		topic: slugOf.get(card.topicId) ?? "",
	}));
}

export async function listCards(
	db: Db,
	query: { topic?: string; retired?: "yes" | "no" | "all" } = {},
): Promise<CardWithTopic[]> {
	const retired = query.retired ?? "no";
	let topicId: number | undefined;
	if (query.topic !== undefined) {
		const [topic] = await db
			.select()
			.from(studyTopics)
			.where(eq(studyTopics.slug, query.topic));
		if (!topic) return [];
		topicId = topic.id;
	}
	const rows = await db
		.select()
		.from(studyCards)
		.where(
			and(
				topicId === undefined ? undefined : eq(studyCards.topicId, topicId),
				retired === "all"
					? undefined
					: retired === "yes"
						? isNotNull(studyCards.retiredAt)
						: isNull(studyCards.retiredAt),
			),
		)
		.orderBy(asc(studyCards.id));
	return withTopics(db, rows);
}

export async function getCard(db: Db, id: number): Promise<CardRow | null> {
	const [row] = await db.select().from(studyCards).where(eq(studyCards.id, id));
	return row ?? null;
}

/** Creates cards, all or nothing. */
export async function addCards(
	db: Db,
	items: readonly CardInput[],
	options: { startedBy: StartedBy; now: Date; timeZone: string },
): Promise<CardWithTopic[]> {
	return db.transaction(async (tx) => {
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext('study_cards'))`,
		);
		const problems: PageProblem[] = [];
		const slugs = [...new Set(items.map((c) => c.topic))];
		const topics = await tx
			.select()
			.from(studyTopics)
			.where(inArray(studyTopics.slug, slugs));
		const topicBySlug = new Map(topics.map((t) => [t.slug, t]));
		const sourceIds = [...new Set(items.map((c) => c.source))];
		const sources = await tx
			.select()
			.from(studySources)
			.where(inArray(studySources.id, sourceIds));
		const sourceById = new Map(sources.map((s) => [s.id, s]));
		const live = topics.length
			? await tx
					.select({
						topicId: studyCards.topicId,
						frontKey: studyCards.frontKey,
					})
					.from(studyCards)
					.where(
						and(
							inArray(
								studyCards.topicId,
								topics.map((t) => t.id),
							),
							isNull(studyCards.retiredAt),
						),
					)
			: [];
		const taken = new Set(live.map((c) => `${c.topicId}:${c.frontKey}`));

		items.forEach((item, i) => {
			const at = `/cards/${i}`;
			const topic = topicBySlug.get(item.topic);
			if (!topic) {
				problems.push(
					problem(
						"unknown_topic",
						`${at}/topic`,
						`no study topic "${item.topic}"; study.setDemand creates it`,
					),
				);
			}
			const source = sourceById.get(item.source);
			if (!source)
				problems.push(
					problem(
						"source_unknown",
						`${at}/source`,
						`no study source with ID ${item.source}`,
					),
				);
			else if (source.tier !== "primary") {
				problems.push(
					problem(
						"source_tier",
						`${at}/source`,
						`a card's source must be primary; source ${item.source} is ${source.tier}`,
					),
				);
			}
			if (topic) {
				const key = `${topic.id}:${frontKey(item.front)}`;
				if (taken.has(key)) {
					problems.push(
						problem(
							"duplicate_card",
							`${at}/front`,
							`the topic already has a live card "${item.front}"`,
						),
					);
				}
				taken.add(key);
			}
		});

		if (AI_CALLERS.includes(options.startedBy)) {
			const { start, end } = dayBounds(options.now, options.timeZone);
			const [row] = await tx
				.select({ n: count() })
				.from(studyCards)
				.where(
					and(
						inArray(studyCards.createdBy, [...AI_CALLERS]),
						gte(studyCards.createdAt, start),
						lt(studyCards.createdAt, end),
					),
				);
			const used = row?.n ?? 0;
			if (used + items.length > CARD_CAP) {
				problems.push(
					problem(
						"card_cap",
						"/cards",
						`AI callers may add ${CARD_CAP} cards a day; ${used} added today, so ${Math.max(0, CARD_CAP - used)} more fit, not ${items.length}`,
					),
				);
			}
		}
		if (problems.length > 0) throw new StudyRefusal("cards_refused", problems);

		const state = emptyCard(options.now);
		const rows = await tx
			.insert(studyCards)
			.values(
				items.map((item) => ({
					topicId: (topicBySlug.get(item.topic) as { id: number }).id,
					sourceId: item.source,
					front: item.front,
					back: item.back,
					frontKey: frontKey(item.front),
					...state,
					createdBy: options.startedBy,
					createdAt: options.now,
				})),
			)
			.returning();
		return withTopics(tx, rows);
	});
}

async function resolveCardFlags(
	tx: Db,
	cardId: number,
	now: Date,
): Promise<void> {
	await tx
		.update(studyFlags)
		.set({ resolvedAt: now, resolution: "card_retired" })
		.where(and(eq(studyFlags.cardId, cardId), isNull(studyFlags.resolvedAt)));
}

/**
 * Retires a card. With `replacedBy` (a live card of the same topic) the new
 * card takes its place in every deck; without it the card leaves its decks.
 */
export async function retireCard(
	db: Db,
	input: { id: number; replacedBy?: number },
	options: { startedBy: StartedBy; now: Date },
): Promise<{ card: CardWithTopic; pagesChanged: string[] }> {
	return db.transaction(async (tx) => {
		const card = await getCard(tx, input.id);
		if (!card) throw new StudyNotFound(`No card with ID ${input.id}`);
		if (card.retiredAt) {
			throw new StudyRefusal("cards_refused", [
				problem("card_retired", "/id", `card ${card.id} is already retired`),
			]);
		}
		let replacement: CardRow | null = null;
		if (input.replacedBy !== undefined) {
			replacement = await getCard(tx, input.replacedBy);
			const at = "/replacedBy";
			const refuse = (code: string, message: string) => {
				throw new StudyRefusal("cards_refused", [problem(code, at, message)]);
			};
			if (!replacement || replacement.id === card.id)
				refuse("card_unknown", `no other card with ID ${input.replacedBy}`);
			else if (replacement.retiredAt)
				refuse("card_retired", `card ${replacement.id} is retired`);
			else if (replacement.topicId !== card.topicId)
				refuse(
					"card_topic_mismatch",
					`card ${replacement.id} belongs to another topic`,
				);
		}
		const [retired] = await tx
			.update(studyCards)
			.set({ retiredAt: options.now, replacedBy: replacement?.id ?? null })
			.where(eq(studyCards.id, card.id))
			.returning();
		await resolveCardFlags(tx, card.id, options.now);
		const pagesChanged = await rewriteDecks(tx, card, replacement, {
			...options,
			note: replacement
				? `card ${card.id} replaced by ${replacement.id}`
				: `card ${card.id} retired`,
		});
		const [withTopic] = await withTopics(tx, [retired as CardRow]);
		return { card: withTopic as CardWithTopic, pagesChanged };
	});
}

/** Deletes a card with its reviews and flags, taking it out of its decks first. */
export async function deleteCard(
	db: Db,
	id: number,
	options: { startedBy: StartedBy; now: Date },
): Promise<void> {
	await db.transaction(async (tx) => {
		const card = await getCard(tx, id);
		if (!card) throw new StudyNotFound(`No card with ID ${id}`);
		await rewriteDecks(tx, card, null, {
			...options,
			note: `card ${id} deleted`,
		});
		await tx.delete(studyCards).where(eq(studyCards.id, id));
	});
}
