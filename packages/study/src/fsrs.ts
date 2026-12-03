// The FSRS scheduler (L9) and the mapping between a `study_cards` row and a
// `ts-fsrs` 5.x `Card`. Fuzz is off so tests and interval previews are exact.
import {
	type Card,
	createEmptyCard,
	fsrs,
	type Grade,
	generatorParameters,
	Rating,
	type ReviewLog,
	State,
} from "ts-fsrs";

export const scheduler = fsrs(generatorParameters({ enable_fuzz: false }));

export const RATINGS = ["again", "hard", "good", "easy"] as const;
export type RatingName = (typeof RATINGS)[number];

export const GRADE_OF: Record<RatingName, Grade> = {
	again: Rating.Again,
	hard: Rating.Hard,
	good: Rating.Good,
	easy: Rating.Easy,
};

/** The FSRS columns of a `study_cards` row. */
export type CardState = {
	due: Date;
	stability: number;
	difficulty: number;
	elapsedDays: number;
	scheduledDays: number;
	learningSteps: number;
	reps: number;
	lapses: number;
	state: number;
	lastReview: Date | null;
};

export function toCard(row: CardState): Card {
	return {
		due: row.due,
		stability: row.stability,
		difficulty: row.difficulty,
		elapsed_days: row.elapsedDays,
		scheduled_days: row.scheduledDays,
		learning_steps: row.learningSteps,
		reps: row.reps,
		lapses: row.lapses,
		state: row.state as State,
		...(row.lastReview ? { last_review: row.lastReview } : {}),
	};
}

export function fromCard(card: Card): CardState {
	return {
		due: card.due,
		stability: card.stability,
		difficulty: card.difficulty,
		elapsedDays: card.elapsed_days,
		scheduledDays: card.scheduled_days,
		learningSteps: card.learning_steps,
		reps: card.reps,
		lapses: card.lapses,
		state: card.state,
		lastReview: card.last_review ?? null,
	};
}

/** The due date each grade would give the card at `now`, from `f.repeat`. */
export function nextDue(card: CardState, now: Date): Record<RatingName, Date> {
	const preview = scheduler.repeat(toCard(card), now);
	return {
		again: preview[Rating.Again].card.due,
		hard: preview[Rating.Hard].card.due,
		good: preview[Rating.Good].card.due,
		easy: preview[Rating.Easy].card.due,
	};
}

/** A new card's state. */
export function emptyCard(now: Date): CardState {
	return fromCard(createEmptyCard(now));
}

/** The `study_reviews` columns of a `ReviewLog`. */
export function fromLog(log: ReviewLog) {
	return {
		rating: log.rating as number,
		state: log.state as number,
		due: log.due,
		stability: log.stability,
		difficulty: log.difficulty,
		elapsedDays: log.elapsed_days,
		lastElapsedDays: log.last_elapsed_days,
		scheduledDays: log.scheduled_days,
		learningSteps: log.learning_steps,
		reviewedAt: log.review,
	};
}

/** Whether the card has ever been graded. */
export function isNew(card: CardState): boolean {
	return card.state === State.New;
}

/** The chance of recalling a reviewed card now; 0 for a new one. */
export function retrievability(card: CardState, now: Date): number {
	if (isNew(card)) return 0;
	return scheduler.get_retrievability(toCard(card), now, false);
}
