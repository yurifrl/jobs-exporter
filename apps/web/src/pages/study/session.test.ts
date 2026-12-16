import { describe, expect, test } from "bun:test";
import { exampleDataset, exampleDrill } from "@exporter/blocks";
import type { CardView, StudySession } from "@exporter/contract";
import {
	advance,
	formatInterval,
	isDone,
	keyAction,
	keyItem,
	loadMinutes,
	loadSession,
	type PlayerItem,
	passOf,
	RESUME_MS,
	record,
	resume,
	SESSION_KEY,
	saveSession,
	scopeQuery,
	sessionMinutes,
	setDraft,
	setDrill,
	setParts,
	startSession,
	suggestedOutcome,
} from "./session.ts";

const NOW = new Date("2026-12-02T12:00:00.000Z");

function card(id: number, due = NOW.toISOString()): CardView {
	return {
		id,
		topic: "k8s-networking",
		sourceId: 1,
		front: `front ${id}`,
		back: `back ${id}`,
		state: "new",
		due,
		stability: 0,
		difficulty: 0,
		reps: 0,
		lapses: 0,
		lastReview: null,
		retiredAt: null,
		replacedBy: null,
		createdBy: "cli",
		createdAt: NOW.toISOString(),
	};
}

const next = {
	again: "2026-12-02T12:01:00.000Z",
	hard: "2026-12-02T12:06:00.000Z",
	good: "2026-12-02T12:10:00.000Z",
	easy: "2026-12-10T12:00:00.000Z",
};

const session: StudySession = {
	minutes: 12,
	plannedMinutes: 3,
	moreDue: 0,
	interview: null,
	scope: [],
	preset: null,
	round: null,
	topics: [
		{ slug: "k8s-networking", title: "Kubernetes networking", mastery: null },
	],
	items: [
		{ kind: "card", card: card(1), why: [], next },
		{
			kind: "check",
			topic: "k8s-networking",
			pageVersion: 1,
			block: "dns",
			props: { kind: "choice", options: ["a", "b", "c", "d"], correct: 1 },
			source: null,
			why: [],
			lastCorrect: null,
		},
		{
			kind: "check",
			topic: "k8s-networking",
			pageVersion: 1,
			block: "mtu",
			props: { kind: "numeric", answer: { value: 1450, tolerance: 0 } },
			source: null,
			why: [],
			lastCorrect: null,
		},
	],
};

class MemoryStorage {
	map = new Map<string, string>();
	getItem(key: string) {
		return this.map.get(key) ?? null;
	}
	setItem(key: string, value: string) {
		this.map.set(key, value);
	}
	removeItem(key: string) {
		this.map.delete(key);
	}
}

describe("the stored session", () => {
	test("resumes from storage at the same item with its results", () => {
		const storage = new MemoryStorage();
		let state = startSession(session, "s-1", NOW);
		state = record(state, { kind: "grade", rating: "good", durationMs: 4000 });
		state = advance(state, NOW);
		saveSession(storage, state);
		const later = new Date(NOW.getTime() + 60_000);
		const resumed = loadSession(storage, later);
		expect(resumed?.index).toBe(1);
		expect(resumed?.id).toBe("s-1");
		expect(resumed?.results[0]).toEqual({
			kind: "grade",
			rating: "good",
			durationMs: 4000,
		});
	});

	test("keeps hands-on checks (sql, manifest, shell) for the player to draw", () => {
		const exercise = (block: string, kind: string) => ({
			kind: "check" as const,
			topic: "k8s-networking",
			pageVersion: 1,
			block,
			props: { kind },
			source: null,
			why: [],
			lastCorrect: null,
		});
		const state = startSession(
			{
				...session,
				items: [
					...session.items,
					exercise("per-service", "sql"),
					exercise("probe-fix", "manifest"),
					exercise("oom-pod", "shell"),
				],
			},
			"s-1",
			NOW,
		);
		expect(state.items).toHaveLength(session.items.length + 3);
		expect(state.results).toHaveLength(session.items.length + 3);
	});

	test("the text typed in an exercise survives a reload, and moving on clears it", () => {
		const storage = new MemoryStorage();
		let state = startSession(session, "s-1", NOW);
		state = setDraft(state, {
			text: "SELECT service\nFROM incidents",
			lines: ["kubectl get ns"],
		});
		saveSession(storage, state);
		const resumed = loadSession(storage, NOW);
		expect(resumed?.draft).toEqual({
			text: "SELECT service\nFROM incidents",
			lines: ["kubectl get ns"],
		});
		const moved = advance(
			record(state, { kind: "grade", rating: "good", durationMs: 1 }),
			NOW,
		);
		expect(moved.draft).toBeUndefined();
		// A draft of the wrong shape is a broken session, not a crash.
		expect(resume({ ...state, draft: { text: 4 } }, NOW)).toBeNull();
	});

	test("keeps stories and CV probes, and the scope it was asked for (ST6)", () => {
		const story = {
			kind: "story" as const,
			story: {
				id: 1,
				title: "Cut the bill",
				situation: "S",
				task: "T",
				action: "A",
				result: "R",
				competencies: ["ownership" as const],
				cvItemId: null,
				origin: "user" as const,
				originNote: null,
				reviewed: true,
				reviewedAt: NOW.toISOString(),
				createdAt: NOW.toISOString(),
				updatedAt: NOW.toISOString(),
			},
			picked: false,
			why: [],
			last: null,
		};
		const probe = {
			kind: "probe" as const,
			probe: { id: 2, question: "How did you measure it?", points: ["a", "b"] },
			cvItem: { id: 3, slug: "cut-costs", title: null, text: "Cut costs 37%" },
			why: [],
			last: null,
		};
		const state = startSession(
			{ ...session, items: [story, ...session.items, probe] },
			"s-1",
			NOW,
			scopeQuery({ companyId: 3, preset: "mock", round: "technical" }),
		);
		expect(state.items).toEqual([story, ...session.items, probe]);
		expect(state.results).toHaveLength(session.items.length + 2);
		expect(state.scope).toBe("companyId=3&preset=mock&round=technical");
		const storage = new MemoryStorage();
		saveSession(storage, state);
		expect(loadSession(storage, NOW)?.scope).toBe(state.scope);
		expect(resume({ ...state, scope: 3 }, NOW)).toBeNull();
		// An ordinary session stores no scope.
		expect(startSession(session, "s-2", NOW).scope).toBeUndefined();
	});

	test("expires after 6 hours", () => {
		const state = startSession(session, "s-1", NOW);
		expect(
			resume(state, new Date(NOW.getTime() + RESUME_MS - 1)),
		).not.toBeNull();
		expect(resume(state, new Date(NOW.getTime() + RESUME_MS))).toBeNull();
	});

	test("a finished, broken or missing session does not resume", () => {
		const storage = new MemoryStorage();
		expect(loadSession(storage, NOW)).toBeNull();
		storage.setItem(SESSION_KEY, "{not json");
		expect(loadSession(storage, NOW)).toBeNull();
		storage.setItem(SESSION_KEY, JSON.stringify({ id: 3 }));
		expect(loadSession(storage, NOW)).toBeNull();
		const done = { ...startSession(session, "s-1", NOW), index: 3 };
		expect(resume(done, NOW)).toBeNull();
	});

	test("the length is remembered, 12 by default", () => {
		const storage = new MemoryStorage();
		expect(loadMinutes(storage)).toBe(12);
		storage.setItem("exporter.study.minutes", "30");
		expect(loadMinutes(storage)).toBe(30);
		storage.setItem("exporter.study.minutes", "7");
		expect(loadMinutes(storage)).toBe(12);
	});
});

describe("the Again re-show", () => {
	test("a card graded Again comes back once at the end when its new due has passed", () => {
		let state = startSession(session, "s-1", NOW);
		const regraded = card(1, "2026-12-02T12:01:00.000Z");
		const regradedNext = {
			again: "2026-12-02T12:06:00.000Z",
			hard: "2026-12-02T12:10:00.000Z",
			good: "2026-12-02T12:15:00.000Z",
			easy: "2026-12-04T12:00:00.000Z",
		};
		expect(passOf(state.items[0] as PlayerItem)).toBe(0);
		state = record(
			state,
			{ kind: "grade", rating: "again", durationMs: 3000 },
			{ card: regraded, next: regradedNext },
		);
		expect(state.pending).toHaveLength(1);
		state = advance(state, NOW);
		state = record(state, { kind: "check", correct: true, durationMs: 1 });
		state = advance(state, NOW);
		state = record(state, { kind: "check", correct: false, durationMs: 1 });
		// The end, before the card is due: it stays pending.
		const early = advance(state, NOW);
		expect(isDone(early)).toBe(true);
		expect(early.pending).toHaveLength(1);
		// After its due: appended once, as a re-show.
		const late = advance(state, new Date("2026-12-02T12:02:00.000Z"));
		expect(isDone(late)).toBe(false);
		expect(late.items).toHaveLength(4);
		expect(late.items[3]).toMatchObject({
			kind: "card",
			again: true,
			next: regradedNext,
		});
		expect(passOf(late.items[3] as PlayerItem)).toBe(1);
		expect(late.items[3]?.kind === "card" && late.items[3].card.due).toBe(
			regraded.due,
		);
		expect(late.pending).toHaveLength(0);
		// Graded Again again: not queued a second time.
		const again = record(late, {
			kind: "grade",
			rating: "again",
			durationMs: 1,
		});
		expect(again.pending).toHaveLength(0);
		expect(isDone(advance(again, new Date("2026-12-02T13:00:00.000Z")))).toBe(
			true,
		);
	});

	test("the session's minutes are the items' own durations", () => {
		let state = startSession(session, "s-1", NOW);
		state = record(state, {
			kind: "grade",
			rating: "good",
			durationMs: 100_000,
		});
		state = advance(state, NOW);
		state = record(state, {
			kind: "check",
			correct: false,
			durationMs: 80_000,
		});
		expect(sessionMinutes(state)).toBe(3);
	});
});

describe("keyAction", () => {
	const cardKey = { kind: "card" } as const;
	test("card: space flips; 1 to 4 grade only after the flip", () => {
		expect(keyAction(cardKey, "ask", " ")).toEqual({ type: "flip" });
		expect(keyAction(cardKey, "ask", "1")).toBeNull();
		expect(keyAction(cardKey, "answered", "1")).toEqual({
			type: "grade",
			rating: "again",
		});
		expect(keyAction(cardKey, "answered", "4")).toEqual({
			type: "grade",
			rating: "easy",
		});
		expect(keyAction(cardKey, "answered", "5")).toBeNull();
	});

	test("choice: A to F or 1 to 6 answer within the options; Enter continues once answered", () => {
		const choice = { kind: "check", check: "choice", options: 4 } as const;
		expect(keyAction(choice, "ask", "b")).toEqual({ type: "choose", index: 1 });
		expect(keyAction(choice, "ask", "C")).toEqual({ type: "choose", index: 2 });
		expect(keyAction(choice, "ask", "4")).toEqual({ type: "choose", index: 3 });
		expect(keyAction(choice, "ask", "e")).toBeNull();
		expect(keyAction(choice, "ask", "Enter")).toBeNull();
		expect(keyAction(choice, "answered", "a")).toBeNull();
		expect(keyAction(choice, "answered", "Enter")).toEqual({
			type: "continue",
		});
	});

	test("numeric and order: Enter checks, then continues", () => {
		for (const check of ["numeric", "order"] as const) {
			const item = { kind: "check", check } as const;
			expect(keyAction(item, "ask", "Enter")).toEqual({ type: "check" });
			expect(keyAction(item, "answered", "Enter")).toEqual({
				type: "continue",
			});
		}
	});

	test("clip: Enter is watched, S skips", () => {
		const clip = { kind: "clip" } as const;
		expect(keyAction(clip, "ask", "Enter")).toEqual({ type: "watched" });
		expect(keyAction(clip, "ask", "s")).toEqual({ type: "skip" });
		expect(keyAction(clip, "ask", "f")).toBeNull();
	});

	test("Esc ends any item; F flags a card or a check", () => {
		expect(keyAction(cardKey, "ask", "Escape")).toEqual({ type: "end" });
		expect(keyAction({ kind: "clip" }, "ask", "Escape")).toEqual({
			type: "end",
		});
		expect(keyAction(cardKey, "answered", "f")).toEqual({ type: "flag" });
		expect(keyAction({ kind: "check", check: "order" }, "ask", "F")).toEqual({
			type: "flag",
		});
	});
});

describe("keyAction for a story and a probe (ST6)", () => {
	const story = { kind: "story" } as const;
	const probe = { kind: "probe", points: 3 } as const;
	test("Space reveals the checklist; nothing else works before it", () => {
		expect(keyAction(story, "ask", " ")).toEqual({ type: "reveal" });
		expect(keyAction(probe, "ask", " ")).toEqual({ type: "reveal" });
		expect(keyAction(story, "ask", "1")).toBeNull();
		expect(keyAction(story, "ask", "n")).toBeNull();
		expect(keyAction(story, "ask", "Enter")).toBeNull();
		expect(keyAction(story, "ask", "Escape")).toEqual({ type: "end" });
	});
	test("then 1 to 4 tick a STAR part, and a probe only its own points", () => {
		expect(keyAction(story, "answered", "1")).toEqual({
			type: "tick",
			index: 0,
		});
		expect(keyAction(story, "answered", "4")).toEqual({
			type: "tick",
			index: 3,
		});
		expect(keyAction(story, "answered", "5")).toBeNull();
		expect(keyAction(probe, "answered", "3")).toEqual({
			type: "tick",
			index: 2,
		});
		expect(keyAction(probe, "answered", "4")).toBeNull();
	});
	test("N, S and B grade; Enter saves and goes on; F flags nothing", () => {
		expect(keyAction(story, "answered", "n")).toEqual({
			type: "rate",
			outcome: "nailed",
		});
		expect(keyAction(probe, "answered", "S")).toEqual({
			type: "rate",
			outcome: "shaky",
		});
		expect(keyAction(story, "answered", "b")).toEqual({
			type: "rate",
			outcome: "blanked",
		});
		expect(keyAction(story, "answered", "Enter")).toEqual({
			type: "continue",
		});
		expect(keyAction(story, "answered", "f")).toBeNull();
		expect(keyAction(story, "answered", " ")).toBeNull();
	});
	test("keyItem names a probe's points", () => {
		expect(
			keyItem({
				kind: "probe",
				probe: { id: 2, question: "Q?", points: ["a", "b"] },
				cvItem: { id: 3, slug: "x", title: null, text: "x" },
				why: [],
				last: null,
			}),
		).toEqual({ kind: "probe", points: 2 });
	});
	test("the grade the ticks suggest", () => {
		expect(suggestedOutcome(4, 4)).toBe("nailed");
		expect(suggestedOutcome(3, 4)).toBe("shaky");
		expect(suggestedOutcome(2, 4)).toBe("shaky");
		expect(suggestedOutcome(1, 4)).toBe("blanked");
		expect(suggestedOutcome(0, 4)).toBe("blanked");
		expect(suggestedOutcome(2, 2)).toBe("nailed");
		expect(suggestedOutcome(1, 2)).toBe("shaky");
		expect(suggestedOutcome(2, 5)).toBe("blanked");
		expect(suggestedOutcome(3, 5)).toBe("shaky");
	});
});

describe("formatInterval", () => {
	test("minutes, hours, days, months", () => {
		expect(formatInterval(NOW, "2026-12-02T12:01:00.000Z")).toBe("1 min");
		expect(formatInterval(NOW, "2026-12-02T12:10:00.000Z")).toBe("10 min");
		expect(formatInterval(NOW, "2026-12-02T17:00:00.000Z")).toBe("5 h");
		expect(formatInterval(NOW, "2026-12-03T12:00:00.000Z")).toBe("1 day");
		expect(formatInterval(NOW, "2026-12-10T12:00:00.000Z")).toBe("8 days");
		expect(formatInterval(NOW, "2027-03-02T12:00:00.000Z")).toBe("3 mo");
	});
});

describe("drills in the session (ST4)", () => {
	const drillSession: StudySession = {
		...session,
		items: [
			...session.items,
			{
				kind: "drill",
				topic: "incident-response",
				pageVersion: 1,
				block: "checkout",
				props: exampleDrill,
				dataset: exampleDataset,
				cards: [card(7)],
				source: null,
				why: [],
				last: null,
			},
		],
	};

	test("a drill item is kept, not left out", () => {
		const state = startSession(drillSession, "s-1", NOW);
		expect(state.items.map((i) => i.kind)).toEqual([
			"card",
			"check",
			"check",
			"drill",
		]);
		expect(state.results).toHaveLength(4);
	});

	test("clip, playlist and reading items are kept for the player to draw", () => {
		const clip = {
			kind: "clip" as const,
			topic: "k8s-networking",
			pageVersion: 1,
			block: "otel",
			props: { start: 490, end: 700 },
			video: null,
			source: null,
			why: [],
		};
		const playlist = {
			kind: "playlist" as const,
			topic: "k8s-networking",
			pageVersion: 1,
			block: "tour",
			props: { mode: "plain" },
			part: { mode: "plain" as const, item: "intro" },
			videos: { "tour#intro": null },
			sources: [],
			why: [],
			done: [],
		};
		const reading = {
			kind: "reading" as const,
			topic: "k8s-networking",
			pageVersion: 1,
			block: "quote",
			props: {},
			source: null,
			why: [],
			done: [],
		};
		const state = startSession(
			{ ...session, items: [clip, ...session.items, playlist, reading] },
			"s-1",
			NOW,
		);
		expect(state.items.map((i) => i.kind)).toEqual([
			"clip",
			"card",
			"check",
			"check",
			"playlist",
			"reading",
		]);
		expect(state.results).toHaveLength(6);
		expect(keyItem(playlist)).toEqual({ kind: "plain" });
		expect(keyItem({ ...playlist, part: { mode: "stops" } })).toEqual({
			kind: "stops",
		});
		expect(keyItem(reading)).toEqual({ kind: "reading" });
	});

	test("the parts answered in a playlist or reading item survive a reload, and moving on clears them", () => {
		const storage = new MemoryStorage();
		let state = startSession(drillSession, "s-1", NOW);
		state = setParts(state, ["inject", "export"], ["export"]);
		saveSession(storage, state);
		const resumed = loadSession(storage, new Date(NOW.getTime() + 60_000));
		expect(resumed?.parts).toEqual(["inject", "export"]);
		expect(resumed?.partsRight).toEqual(["export"]);
		expect(advance(state, NOW).parts).toBeUndefined();
		expect(advance(state, NOW).partsRight).toBeUndefined();
		// A broken parts list is not a stored session.
		storage.setItem(SESSION_KEY, JSON.stringify({ ...state, parts: "inject" }));
		expect(loadSession(storage, NOW)).toBeNull();
	});

	test("keyAction for stops: Space plays, letters answer, Enter checks then continues", () => {
		const stops = { kind: "stops" } as const;
		expect(keyAction(stops, "ask", " ")).toEqual({ type: "play" });
		expect(keyAction(stops, "ask", "b")).toEqual({ type: "choose", index: 1 });
		expect(keyAction(stops, "ask", "6")).toEqual({ type: "choose", index: 5 });
		expect(keyAction(stops, "ask", "Enter")).toEqual({ type: "check" });
		expect(keyAction(stops, "answered", "b")).toBeNull();
		expect(keyAction(stops, "answered", "Enter")).toEqual({
			type: "continue",
		});
		expect(keyAction(stops, "ask", "f")).toEqual({ type: "flag" });
		expect(keyAction({ kind: "per-clip" }, "ask", " ")).toEqual({
			type: "play",
		});
	});

	test("keyAction for a plain item: Space plays, Enter is watched, S skips", () => {
		const plain = { kind: "plain" } as const;
		expect(keyAction(plain, "ask", " ")).toEqual({ type: "play" });
		expect(keyAction(plain, "ask", "Enter")).toEqual({ type: "watched" });
		expect(keyAction(plain, "ask", "S")).toEqual({ type: "skip" });
		expect(keyAction({ kind: "clip" }, "ask", " ")).toEqual({ type: "play" });
	});

	test("keyAction for a reading: no video, so Space does nothing; letters answer", () => {
		const reading = { kind: "reading" } as const;
		expect(keyAction(reading, "ask", " ")).toBeNull();
		expect(keyAction(reading, "ask", "a")).toEqual({
			type: "choose",
			index: 0,
		});
		expect(keyAction(reading, "answered", "Enter")).toEqual({
			type: "continue",
		});
	});

	test("a reload resumes the drill at its step with the choices so far", () => {
		const storage = new MemoryStorage();
		let state = startSession(drillSession, "s-1", NOW);
		state = { ...state, index: 3 };
		state = setDrill(state, {
			choices: [2, 0],
			step: 1,
			startedAt: NOW.getTime(),
		});
		saveSession(storage, state);
		const resumed = loadSession(storage, new Date(NOW.getTime() + 60_000));
		expect(resumed?.index).toBe(3);
		expect(resumed?.drill).toEqual({
			choices: [2, 0],
			step: 1,
			startedAt: NOW.getTime(),
		});
	});

	test("moving on clears the drill run and records its result", () => {
		let state = startSession(drillSession, "s-1", NOW);
		state = setDrill(
			{ ...state, index: 3 },
			{ choices: [0, 0, 0], step: 3, startedAt: NOW.getTime(), sent: true },
		);
		state = record(state, {
			kind: "drill",
			score: 4,
			max: 4,
			choices: [0, 0, 0],
			durationMs: 300_000,
		});
		state = advance(state, NOW);
		expect(state.drill).toBeUndefined();
		expect(isDone(state)).toBe(true);
		expect(state.results[3]).toMatchObject({ kind: "drill", score: 4 });
		expect(keyItem(drillSession.items[3] as PlayerItem)).toEqual({
			kind: "drill",
		});
	});

	test("keyAction: A to D or 1 to 4 pick a move; Enter goes on after it", () => {
		const drill = { kind: "drill" } as const;
		expect(keyAction(drill, "ask", "a")).toEqual({ type: "choose", index: 0 });
		expect(keyAction(drill, "ask", "D")).toEqual({ type: "choose", index: 3 });
		expect(keyAction(drill, "ask", "3")).toEqual({ type: "choose", index: 2 });
		expect(keyAction(drill, "ask", "e")).toBeNull();
		expect(keyAction(drill, "ask", "Enter")).toBeNull();
		expect(keyAction(drill, "answered", "b")).toBeNull();
		expect(keyAction(drill, "answered", "Enter")).toEqual({
			type: "continue",
		});
		expect(keyAction(drill, "ask", "Escape")).toEqual({ type: "end" });
	});
});

describe("hands-on exercises in the player (ST5)", () => {
	const item = (kind: string): PlayerItem => ({
		kind: "check",
		topic: "sql-indexes",
		pageVersion: 1,
		block: "b",
		props: { kind },
		source: null,
		why: [],
		lastCorrect: null,
	});

	test("keyItem names each hands-on kind an exercise", () => {
		for (const kind of ["sql", "manifest", "shell"])
			expect(keyItem(item(kind))).toEqual({ kind: "exercise" });
		expect(keyItem(item("choice"))).toEqual({ kind: "check", check: "choice" });
	});

	test("keyAction: Enter neither checks nor runs before the answer, then continues; F flags; Esc ends; letters and Space do nothing", () => {
		const ex = { kind: "exercise" } as const;
		expect(keyAction(ex, "ask", "Enter")).toBeNull();
		expect(keyAction(ex, "answered", "Enter")).toEqual({ type: "continue" });
		expect(keyAction(ex, "ask", "f")).toEqual({ type: "flag" });
		expect(keyAction(ex, "ask", "Escape")).toEqual({ type: "end" });
		expect(keyAction(ex, "ask", "a")).toBeNull();
		expect(keyAction(ex, "ask", "1")).toBeNull();
		expect(keyAction(ex, "ask", " ")).toBeNull();
	});
});
