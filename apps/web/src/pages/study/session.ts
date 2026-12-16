// The session player's pure part (ST2, "Progress through a reload"): the
// stored session in localStorage, the reducer (start, record, advance,
// resume), the keyboard map and the interval text under each grade. No React
// and no DOM here, so the tests call it with literal sessions and clocks.

import type { CardView, Chip, Outcome, StudySession } from "@exporter/contract";

export const SESSION_KEY = "exporter.study.session";
export const MINUTES_KEY = "exporter.study.minutes";
/** A stored session older than this starts over instead of resuming. */
export const RESUME_MS = 6 * 60 * 60 * 1000;
export const LENGTHS = [5, 12, 30] as const;

/**
 * A session item as the server sends it: a card, a check, a clip, a playlist
 * part, a reading, a drill, or (ST6) a story to tell or a CV probe to answer.
 */
type ServerItem = StudySession["items"][number];

export type Rating = "again" | "hard" | "good" | "easy";
export const RATINGS: readonly Rating[] = ["again", "hard", "good", "easy"];

/** The due date each grade would give a card, as the server previews it. */
export type NextDue = Record<Rating, string>;

/**
 * An item of the player: a session item, or a card graded Again shown once
 * more at the end, with the interval previews `study.grade` returned (null
 * in a session stored before they were kept).
 */
export type PlayerItem =
	| ServerItem
	| {
			kind: "card";
			card: CardView;
			why: Chip[];
			next: NextDue | null;
			again: true;
	  };

/**
 * The `pass` a grade of this item sends: 0 for a card's first showing in the
 * session, 1 for its re-show. A retry repeats the pass, so the server records
 * it once; the re-show is a new pass, so it is recorded too.
 */
export function passOf(item: PlayerItem): 0 | 1 {
	return "again" in item ? 1 : 0;
}

/** What happened to an item, kept so a reload shows the same thing. */
export type ItemResult =
	| { kind: "grade"; rating: Rating; durationMs: number }
	| { kind: "check"; correct: boolean; durationMs: number }
	| { kind: "clip"; watched: boolean; durationMs: number }
	| {
			/** A playlist part (stops, per-clip) or a reading: its checks answered and right. */
			kind: "playlist" | "reading";
			answered: number;
			right: number;
			durationMs: number;
	  }
	| {
			/** A story told or a probe answered (ST6): the points ticked and the user's own grade. */
			kind: "practice";
			outcome: Outcome;
			covered: number[];
			durationMs: number;
	  }
	| {
			kind: "drill";
			score: number;
			max: number;
			choices: number[];
			durationMs: number;
	  };

/**
 * Where a drill run is (ST4): the option picked on each step so far, and the
 * step on screen, an index into the steps visited (`choices.length - 1` while
 * a consequence shows, `choices.length` for the next decision or, once the
 * run has ended, the debrief). Kept in the stored session, so a reload
 * resumes at the same decision; `sent` once the run is recorded.
 */
export type DrillProgress = {
	choices: number[];
	step: number;
	/** Epoch ms the run started, for its duration; left out until the first move, then the drill's mount time. */
	startedAt?: number;
	sent?: boolean;
};

export type StoredSession = {
	id: string;
	minutes: number;
	/** ISO time the session started. */
	startedAt: string;
	items: PlayerItem[];
	/** The item on screen; `items.length` is the end screen. */
	index: number;
	/** By item index; null until the item is done. */
	results: (ItemResult | null)[];
	/** The session's topics with their mastery at the start, for the end screen. */
	topics: StudySession["topics"];
	moreDue: number;
	/** Cards graded Again, waiting until they are due to be shown once more. */
	pending: { card: CardView; why: Chip[]; next?: NextDue | null }[];
	/** The run of the drill on screen; cleared when the player moves on. */
	drill?: DrillProgress;
	/**
	 * The stops or checks already answered in the playlist part or reading on
	 * screen (their keys), so a reload does not ask them again; cleared when
	 * the player moves on.
	 */
	parts?: string[];
	/** Of `parts`, the ones answered right, so the item's tally survives a reload. */
	partsRight?: string[];
	/** What is typed in the exercise on screen (ST5); cleared when the player moves on. */
	draft?: Draft;
	/**
	 * What the session was asked for besides its length (ST6): its scope and
	 * preset as a hash query (`companyId=3&preset=mock&round=technical`), so
	 * "Continue" opens the same session and another scope starts a new one.
	 * Empty or left out for an ordinary session.
	 */
	scope?: string;
};

/** The parts of a session request besides its length (ST6). */
export type SessionScope = {
	companyId?: number;
	submissionId?: number;
	round?: StudySession["round"] & string;
	preset?: "mock";
};

/** The scope as a stable hash query: `companyId=3&preset=mock&round=technical`. */
export function scopeQuery(scope: SessionScope): string {
	const query = new URLSearchParams();
	for (const key of ["companyId", "submissionId", "preset", "round"] as const) {
		const value = scope[key];
		if (value !== undefined) query.set(key, String(value));
	}
	return query.toString();
}

/**
 * An exercise's typed state: the query or YAML in its editor, or a shell
 * exercise's answer, and the terminal lines typed (run again on a reload,
 * since the simulated terminal is pure).
 */
export type Draft = { text: string; lines?: string[] };

/** Check kinds done by hand (ST5): an editor or a terminal, Run and Check. */
export const HANDS_ON_KINDS: readonly string[] = ["sql", "manifest", "shell"];

/** Whether a session item is a hands-on check. */
export function isHandsOn(item: PlayerItem): boolean {
	return (
		item.kind === "check" && HANDS_ON_KINDS.includes(String(item.props.kind))
	);
}

export function startSession(
	session: StudySession,
	id: string,
	now: Date,
	scope = "",
): StoredSession {
	const items = session.items;
	return {
		...(scope === "" ? {} : { scope }),
		id,
		minutes: session.minutes,
		startedAt: now.toISOString(),
		items,
		index: 0,
		results: items.map(() => null),
		topics: session.topics,
		moreDue: session.moreDue,
		pending: [],
	};
}

/**
 * Records the current item's result. A card graded Again (not already a
 * re-show) waits in `pending` with the card and interval previews as the
 * server returned them, so its new due date decides when it comes back.
 */
export function record(
	state: StoredSession,
	result: ItemResult,
	graded?: { card: CardView; next: NextDue },
): StoredSession {
	const item = state.items[state.index];
	if (item === undefined) return state;
	const results = state.results.slice();
	results[state.index] = result;
	const reshow =
		item.kind === "card" &&
		result.kind === "grade" &&
		result.rating === "again" &&
		!("again" in item);
	return {
		...state,
		results,
		pending: reshow
			? [
					...state.pending,
					{
						card: graded?.card ?? item.card,
						why: item.why,
						next: graded?.next ?? null,
					},
				]
			: state.pending,
	};
}

/**
 * Moves to the next item. Past the last one, the cards graded Again whose
 * due date has passed are appended, each once; the rest stay pending.
 */
export function advance(state: StoredSession, now: Date): StoredSession {
	const index = Math.min(state.index + 1, state.items.length);
	const {
		drill: _done,
		parts: _parts,
		partsRight: _partsRight,
		draft: _draft,
		...rest
	} = state;
	if (index < state.items.length) return { ...rest, index };
	return appendDue({ ...rest, index }, now);
}

/** Keeps the drill run on screen, so a reload resumes it. */
export function setDrill(
	state: StoredSession,
	drill: DrillProgress,
): StoredSession {
	return { ...state, drill };
}

/** Keeps what is typed in the exercise on screen, so a reload shows it. */
export function setDraft(state: StoredSession, draft: Draft): StoredSession {
	return { ...state, draft };
}

/** Keeps the parts answered in the item on screen, and those right, so a reload skips them and keeps the tally. */
export function setParts(
	state: StoredSession,
	parts: string[],
	partsRight: string[] = state.partsRight ?? [],
): StoredSession {
	return { ...state, parts, partsRight };
}

/** Appends the pending Again cards that are due by `now`. */
export function appendDue(state: StoredSession, now: Date): StoredSession {
	const due = state.pending.filter(
		(entry) => Date.parse(entry.card.due) <= now.getTime(),
	);
	if (due.length === 0) return state;
	const added: PlayerItem[] = due.map((entry) => ({
		kind: "card",
		card: entry.card,
		why: entry.why,
		next: entry.next ?? null,
		again: true,
	}));
	return {
		...state,
		items: [...state.items, ...added],
		results: [...state.results, ...added.map(() => null)],
		pending: state.pending.filter((entry) => !due.includes(entry)),
	};
}

export function isDone(state: StoredSession): boolean {
	return state.index >= state.items.length;
}

function isStored(value: unknown): value is StoredSession {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Partial<StoredSession>;
	return (
		typeof v.id === "string" &&
		typeof v.minutes === "number" &&
		typeof v.startedAt === "string" &&
		Array.isArray(v.items) &&
		Array.isArray(v.results) &&
		Array.isArray(v.topics) &&
		Array.isArray(v.pending) &&
		typeof v.index === "number" &&
		Number.isInteger(v.index) &&
		v.index >= 0 &&
		v.results.length === v.items.length &&
		(v.drill === undefined ||
			(typeof v.drill === "object" &&
				v.drill !== null &&
				Array.isArray(v.drill.choices) &&
				typeof v.drill.step === "number")) &&
		(v.parts === undefined ||
			(Array.isArray(v.parts) &&
				v.parts.every((p) => typeof p === "string"))) &&
		(v.partsRight === undefined ||
			(Array.isArray(v.partsRight) &&
				v.partsRight.every((p) => typeof p === "string"))) &&
		(v.draft === undefined ||
			(typeof v.draft === "object" &&
				v.draft !== null &&
				typeof v.draft.text === "string" &&
				(v.draft.lines === undefined ||
					(Array.isArray(v.draft.lines) &&
						v.draft.lines.every((l) => typeof l === "string"))))) &&
		(v.scope === undefined || typeof v.scope === "string")
	);
}

/**
 * The stored session to resume: younger than 6 hours and not finished.
 * Anything else (missing, broken, old, done) is null.
 */
export function resume(stored: unknown, now: Date): StoredSession | null {
	if (!isStored(stored)) return null;
	const age = now.getTime() - Date.parse(stored.startedAt);
	if (!(age >= 0 && age < RESUME_MS)) return null;
	return stored.index < stored.items.length ? stored : null;
}

type KeyStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function loadSession(
	storage: KeyStore,
	now: Date,
): StoredSession | null {
	const text = storage.getItem(SESSION_KEY);
	if (text === null) return null;
	try {
		return resume(JSON.parse(text), now);
	} catch {
		return null;
	}
}

export function saveSession(storage: KeyStore, state: StoredSession): void {
	try {
		storage.setItem(SESSION_KEY, JSON.stringify(state));
	} catch {
		// A full or blocked storage loses only the resume, not the answers.
	}
}

export function clearSession(storage: KeyStore): void {
	storage.removeItem(SESSION_KEY);
}

/** The remembered session length, 12 by default. */
export function loadMinutes(storage: KeyStore): number {
	const value = Number(storage.getItem(MINUTES_KEY));
	return (LENGTHS as readonly number[]).includes(value) ? value : 12;
}

/** How long the session took: the items' own durations, at least a minute. */
export function sessionMinutes(state: StoredSession): number {
	const ms = state.results.reduce((sum, r) => sum + (r?.durationMs ?? 0), 0);
	return Math.max(1, Math.round(ms / 60_000));
}

// Keyboard ---------------------------------------------------------------

/** Where an item is: not yet answered (card not flipped) or answered. */
export type Phase = "ask" | "answered";

export type KeyAction =
	| { type: "flip" }
	| { type: "grade"; rating: Rating }
	| { type: "choose"; index: number }
	| { type: "check" }
	| { type: "continue" }
	| { type: "watched" }
	| { type: "play" }
	| { type: "skip" }
	| { type: "flag" }
	| { type: "end" }
	/** A story or probe (ST6): show the checklist, tick a point, grade. */
	| { type: "reveal" }
	| { type: "tick"; index: number }
	| { type: "rate"; outcome: Outcome };

type KeyItem =
	| { kind: "card" }
	| { kind: "clip" }
	| { kind: "drill" }
	// Playlist parts by mode, and a reading.
	| { kind: "stops" }
	| { kind: "per-clip" }
	| { kind: "plain" }
	| { kind: "reading" }
	/** A hands-on check (sql, manifest, shell): its editor or terminal has its own keys. */
	| { kind: "exercise" }
	/** A story to tell (four STAR points) or a probe (2 to 5 points), ST6. */
	| { kind: "story" }
	| { kind: "probe"; points: number }
	| { kind: "check"; check: "choice" | "numeric" | "order"; options?: number };

/**
 * What a key does on an item (design, "Keyboard and touch"). The player
 * ignores keys typed into fields and keys with ⌘ or Ctrl before calling it.
 */
export function keyAction(
	item: KeyItem,
	phase: Phase,
	key: string,
): KeyAction | null {
	if (key === "Escape") return { type: "end" };
	const lower = key.toLowerCase();
	if (item.kind === "story" || item.kind === "probe") {
		// Space shows the checklist; then 1 to 4 (5 for a probe) tick a point,
		// N, S and B grade, and Enter saves the grade and goes on.
		if (phase === "ask") return key === " " ? { type: "reveal" } : null;
		if (key === "Enter") return { type: "continue" };
		if (key.length !== 1) return null;
		const points = item.kind === "story" ? 4 : item.points;
		const n = "12345".indexOf(key);
		if (n >= 0 && n < points) return { type: "tick", index: n };
		const outcome = OUTCOME_KEYS[lower];
		return outcome === undefined ? null : { type: "rate", outcome };
	}
	if (lower === "f" && item.kind !== "clip") return { type: "flag" };
	if (item.kind === "card") {
		if (phase === "ask") return key === " " ? { type: "flip" } : null;
		const n = "1234".indexOf(key);
		return n >= 0 && key.length === 1
			? { type: "grade", rating: RATINGS[n] as Rating }
			: null;
	}
	// Space plays or pauses a video in every mode.
	if (
		key === " " &&
		item.kind !== "drill" &&
		item.kind !== "reading" &&
		item.kind !== "exercise"
	)
		return { type: "play" };
	if (item.kind === "clip" || item.kind === "plain") {
		if (key === "Enter") return { type: "watched" };
		return lower === "s" ? { type: "skip" } : null;
	}
	if (
		item.kind === "stops" ||
		item.kind === "per-clip" ||
		item.kind === "reading"
	) {
		// The open check's kind lives in the item, so Enter checks and letters
		// pick; the item ignores what does not fit the check on screen.
		if (key === "Enter")
			return phase === "answered" ? { type: "continue" } : { type: "check" };
		if (phase !== "ask" || key.length !== 1) return null;
		const letter = "abcdef".indexOf(lower);
		const index = letter >= 0 ? letter : "123456".indexOf(key);
		return index >= 0 ? { type: "choose", index } : null;
	}
	if (item.kind === "exercise") {
		// Enter in the editor is a new line; Run and Check are ⌘⏎ and ⌘⇧⏎ there.
		return key === "Enter" && phase === "answered"
			? { type: "continue" }
			: null;
	}
	if (item.kind === "drill") {
		// A to D or 1 to 4 pick a move; Enter goes on once its consequence shows.
		if (key === "Enter")
			return phase === "answered" ? { type: "continue" } : null;
		if (phase !== "ask" || key.length !== 1) return null;
		const letter = "abcd".indexOf(lower);
		const index = letter >= 0 ? letter : "1234".indexOf(key);
		return index >= 0 ? { type: "choose", index } : null;
	}
	if (key === "Enter") {
		return phase === "answered"
			? { type: "continue" }
			: item.check === "choice"
				? null
				: { type: "check" };
	}
	if (item.check === "choice" && phase === "ask" && key.length === 1) {
		const options = item.options ?? 6;
		const letter = "abcdef".indexOf(lower);
		const digit = "123456".indexOf(key);
		const index = letter >= 0 ? letter : digit;
		if (index >= 0 && index < options) return { type: "choose", index };
	}
	return null;
}

const OUTCOME_KEYS: Record<string, Outcome> = {
	n: "nailed",
	s: "shaky",
	b: "blanked",
};

/** The key item for a player item. */
export function keyItem(item: PlayerItem): KeyItem {
	if (item.kind === "playlist") {
		const mode = item.part.mode;
		return mode === "stops"
			? { kind: "stops" }
			: mode === "per-clip"
				? { kind: "per-clip" }
				: { kind: "plain" };
	}
	if (item.kind === "probe")
		return { kind: "probe", points: item.probe.points.length };
	if (item.kind !== "check") return { kind: item.kind };
	if (isHandsOn(item)) return { kind: "exercise" };
	const kind = item.props.kind;
	const check = kind === "numeric" || kind === "order" ? kind : "choice";
	const options = Array.isArray(item.props.options)
		? item.props.options.length
		: undefined;
	return options === undefined
		? { kind: "check", check }
		: { kind: "check", check, options };
}

// Practice (ST6) -------------------------------------------------------------

/**
 * The grade the ticks suggest: every point said is nailed; half or more
 * (2 or 3 of a story's 4) is shaky; fewer is blanked. The user may change it.
 */
export function suggestedOutcome(ticked: number, points: number): Outcome {
	if (points > 0 && ticked >= points) return "nailed";
	if (ticked >= Math.max(1, Math.ceil(points / 2))) return "shaky";
	return "blanked";
}

// Text -------------------------------------------------------------------

/** "1 min", "10 min", "5 h", "3 days", "2 mo", "1 yr": from `now` until `due`. */
export function formatInterval(now: Date, due: string): string {
	const ms = Date.parse(due) - now.getTime();
	const minutes = Math.max(1, Math.round(ms / 60_000));
	if (minutes < 60) return `${minutes} min`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours} h`;
	const days = Math.round(hours / 24);
	if (days < 31) return days === 1 ? "1 day" : `${days} days`;
	const months = Math.round(days / 30.4);
	if (months < 12) return `${months} mo`;
	const years = Math.round(days / 365);
	return `${years} yr`;
}

/** "4:10" from seconds. */
export function clock(seconds: number): string {
	const h = Math.floor(seconds / 3600);
	const m = Math.floor((seconds % 3600) / 60);
	const s = seconds % 60;
	const ss = String(s).padStart(2, "0");
	return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** "4:10, from 12:32 to 16:42". */
export function clipSpan(start: number, end: number): string {
	return `${clock(end - start)}, from ${clock(start)} to ${clock(end)}`;
}

/** "45%", or "not started" for no evidence. */
export function pct(mastery: number | null): string {
	return mastery === null ? "not started" : `${Math.round(mastery * 100)}%`;
}
