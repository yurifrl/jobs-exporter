// Flash cards (L8, L23): created by `addCards`, never edited, retired with an
// optional replacement that takes their place in every deck. The daily cap
// holds AI callers to 20 new cards (L24).
import { type PageProblem, problem } from "@exporter/blocks";

type RefusalCode = string;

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
import {
	emptyCard,
	fromCard,
	fromLog,
	GRADE_OF,
	nextDue,
	type RatingName,
	scheduler,
	toCard,
} from "./fsrs.ts";
import { type CardRow, lockPages, rewriteDecks } from "./pages.ts";
import { StudyNotFound, StudyRefusal } from "./refusal.ts";
import {
	AI_CALLERS,
	ATTENDED,
	type StartedBy,
	studyAttempts,
	studyCards,
	studyFlags,
	studyReviews,
	studySources,
	studyTopics,
} from "./tables.ts";
import type { Tracker } from "./tracker.ts";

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
 * Locks for a change to cards that may rewrite a page: the page lock first,
 * then the card rows in ID order. `retireCard` and `deleteCard` both take
 * them this way, so two of them never wait on each other in a cycle.
 */
async function lockCards(tx: Db, ids: number[]): Promise<CardRow[]> {
	await lockPages(tx);
	return tx
		.select()
		.from(studyCards)
		.where(inArray(studyCards.id, [...new Set(ids)]))
		.orderBy(asc(studyCards.id))
		.for("update");
}

/**
 * Retires a card. With `replacedBy` (another live card of the same topic) the
 * new card takes its place in every deck; without it the card leaves its
 * decks. A card already retired is refused (`already_retired`).
 */
export async function retireCard(
	db: Db,
	tracker: Tracker,
	input: { id: number; replacedBy?: number },
	options: { startedBy: StartedBy; now: Date; timeZone: string },
): Promise<{ card: CardWithTopic; pagesChanged: string[] }> {
	return db.transaction(async (tx) => {
		const locked = await lockCards(
			tx,
			input.replacedBy === undefined
				? [input.id]
				: [input.id, input.replacedBy],
		);
		const card = locked.find((c) => c.id === input.id);
		if (!card) throw new StudyNotFound(`No card with ID ${input.id}`);
		if (card.retiredAt) {
			throw new StudyRefusal("cards_refused", [
				problem(
					"already_retired",
					"/id",
					`card ${card.id} is already retired${card.replacedBy ? `, replaced by ${card.replacedBy}` : ""}`,
				),
			]);
		}
		let replacement: CardRow | null = null;
		if (input.replacedBy !== undefined) {
			replacement = locked.find((c) => c.id === input.replacedBy) ?? null;
			const at = "/replacedBy";
			const refuse = (code: RefusalCode, message: string) => {
				throw new StudyRefusal("cards_refused", [problem(code, at, message)]);
			};
			if (input.replacedBy === card.id)
				refuse("card_unknown", `card ${card.id} cannot replace itself`);
			else if (!replacement)
				refuse("card_unknown", `no card with ID ${input.replacedBy}`);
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
			.where(and(eq(studyCards.id, card.id), isNull(studyCards.retiredAt)))
			.returning();
		if (!retired) {
			throw new StudyRefusal("cards_refused", [
				problem("already_retired", "/id", `card ${card.id} is already retired`),
			]);
		}
		await resolveCardFlags(tx, card.id, options.now);
		const pagesChanged = await rewriteDecks(tx, tracker, card, replacement, {
			...options,
			note: replacement
				? `card ${card.id} replaced by ${replacement.id}`
				: `card ${card.id} retired`,
		});
		const [withTopic] = await withTopics(tx, [retired]);
		return { card: withTopic as CardWithTopic, pagesChanged };
	});
}

/** Deletes a card with its reviews and flags, taking it out of its decks first. */
export async function deleteCard(
	db: Db,
	tracker: Tracker,
	id: number,
	options: { startedBy: StartedBy; now: Date; timeZone: string },
): Promise<void> {
	await db.transaction(async (tx) => {
		const [card] = await lockCards(tx, [id]);
		if (!card) throw new StudyNotFound(`No card with ID ${id}`);
		await rewriteDecks(tx, tracker, card, null, {
			...options,
			note: `card ${id} deleted`,
		});
		await tx.delete(studyCards).where(eq(studyCards.id, id));
	});
}

export type GradeInput = {
	id: number;
	rating: RatingName;
	session?: string;
	/** 0 for the card's first showing in the session (the default), 1 for its re-show. */
	pass?: number;
	durationMs?: number;
};

export type ReviewRow = typeof studyReviews.$inferSelect;

export type GradeResult = {
	card: CardWithTopic;
	/** Null when nothing was recorded (an AI caller). */
	review: ReviewRow | null;
	/** False for an AI caller: the card did not move and no review was stored. */
	recorded: boolean;
	/** The due date each grade would give the card next, for a re-show. */
	next: Record<RatingName, Date>;
};

/**
 * Grades a card with FSRS: the card takes `f.next(card, now, rating)` and the
 * review log is stored. A repeated grade of the same pass in the same session
 * returns what was stored and records nothing new.
 */
export async function grade(
	db: Db,
	input: GradeInput,
	options: { startedBy: StartedBy; now: Date },
): Promise<GradeResult> {
	return db.transaction(async (tx) => {
		const [card] = await tx
			.select()
			.from(studyCards)
			.where(eq(studyCards.id, input.id))
			.for("update");
		if (!card) throw new StudyNotFound(`No card with ID ${input.id}`);
		const attended = ATTENDED.includes(options.startedBy);
		if (input.session !== undefined && attended) {
			const [done] = await tx
				.select()
				.from(studyReviews)
				.where(
					and(
						eq(studyReviews.sessionId, input.session),
						eq(studyReviews.cardId, card.id),
						eq(studyReviews.pass, input.pass ?? 0),
					),
				);
			if (done) {
				const [withTopic] = await withTopics(tx, [card]);
				return {
					card: withTopic as CardWithTopic,
					review: done,
					recorded: true,
					next: nextDue(card, options.now),
				};
			}
		}
		if (card.retiredAt) {
			throw new StudyRefusal("card_retired", [
				problem(
					"card_retired",
					"/id",
					`card ${card.id} is retired${card.replacedBy ? `; it was replaced by ${card.replacedBy}` : ""}`,
				),
			]);
		}
		if (!attended) {
			const [withTopic] = await withTopics(tx, [card]);
			return {
				card: withTopic as CardWithTopic,
				review: null,
				recorded: false,
				next: nextDue(card, options.now),
			};
		}
		// A clock behind the card's last review (moved back, another machine)
		// grades at the last review: FSRS takes no negative elapsed time.
		const at =
			card.lastReview && card.lastReview.getTime() > options.now.getTime()
				? card.lastReview
				: options.now;
		const next = scheduler.next(toCard(card), at, GRADE_OF[input.rating]);
		const [updated] = await tx
			.update(studyCards)
			.set(fromCard(next.card))
			.where(eq(studyCards.id, card.id))
			.returning();
		const [review] = await tx
			.insert(studyReviews)
			.values({
				cardId: card.id,
				...fromLog(next.log),
				sessionId: input.session ?? null,
				pass: input.pass ?? 0,
				durationMs: input.durationMs ?? null,
				startedBy: options.startedBy,
			})
			.returning();
		const [withTopic] = await withTopics(tx, [updated as CardRow]);
		return {
			card: withTopic as CardWithTopic,
			review: review as ReviewRow,
			recorded: true,
			next: nextDue(updated as CardRow, at),
		};
	});
}

/**
 * Deletes the reviews and attempts of a topic (or of all), and puts its cards
 * back to new. Returns how many of each it touched.
 */
export async function resetProgress(
	db: Db,
	options: { topic?: string; now: Date },
): Promise<{ cards: number; reviews: number; attempts: number }> {
	return db.transaction(async (tx) => {
		let topicId: number | undefined;
		if (options.topic !== undefined) {
			const [topic] = await tx
				.select()
				.from(studyTopics)
				.where(eq(studyTopics.slug, options.topic));
			if (!topic) throw new StudyNotFound(`No study topic "${options.topic}"`);
			topicId = topic.id;
		}
		const ofTopic =
			topicId === undefined ? undefined : eq(studyCards.topicId, topicId);
		const cardIds = (
			await tx.select({ id: studyCards.id }).from(studyCards).where(ofTopic)
		).map((c) => c.id);
		const reviews = cardIds.length
			? await tx
					.delete(studyReviews)
					.where(inArray(studyReviews.cardId, cardIds))
					.returning({ id: studyReviews.id })
			: [];
		const attempts = await tx
			.delete(studyAttempts)
			.where(
				topicId === undefined ? undefined : eq(studyAttempts.topicId, topicId),
			)
			.returning({ id: studyAttempts.id });
		const cards = cardIds.length
			? await tx
					.update(studyCards)
					.set(emptyCard(options.now))
					.where(inArray(studyCards.id, cardIds))
					.returning({ id: studyCards.id })
			: [];
		return {
			cards: cards.length,
			reviews: reviews.length,
			attempts: attempts.length,
		};
	});
}
