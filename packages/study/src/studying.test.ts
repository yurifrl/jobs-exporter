// Studying against Postgres: grading with FSRS, answers, flags, the reset,
// home, and the plan's scenario through `loadSnapshot`.
import type { PageDocument } from "@exporter/blocks";
import {
	type Card,
	createEmptyCard,
	fsrs,
	generatorParameters,
	Rating,
} from "ts-fsrs";
import { describe, expect, test } from "vitest";
import { answer } from "./attempts.ts";
import { addCards, grade, resetProgress, retireCard } from "./cards.ts";
import { setDemand, setInterview } from "./demand.ts";
import { addFlag, listFlags } from "./flags.ts";
import { fromCard, type RatingName, scheduler, toCard } from "./fsrs.ts";
import { home, minutesByDay } from "./home.ts";
import { putPage } from "./pages.ts";
import { progress } from "./progress.ts";
import { StudyNotFound, StudyRefusal } from "./refusal.ts";
import { itemTopic, nextSession } from "./session.ts";
import { loadSnapshot } from "./snapshot.ts";
import { putSources } from "./sources.ts";
import {
	databaseUrl,
	fakeTracker,
	seedFixtures,
	TZ,
	useDatabase,
} from "./testdb.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests edit arbitrary JSON
type Json = any;

const NOW = new Date("2026-12-02T12:00:00Z");
const DAY = 86_400_000;
const later = (days: number) => new Date(NOW.getTime() + days * DAY);
const cli = { startedBy: "cli" as const, now: NOW, timeZone: TZ };

async function failure(promise: Promise<unknown>): Promise<unknown> {
	return promise.then(
		() => undefined,
		(e: unknown) => e,
	);
}

/** The card and review columns `f.next` gives, to compare with what was stored. */
function expected(
	card: Card,
	at: Date,
	rating: Rating.Again | Rating.Hard | Rating.Good | Rating.Easy,
) {
	const f = fsrs(generatorParameters({ enable_fuzz: false }));
	const next = f.next(card, at, rating);
	return {
		card: fromCard(next.card),
		log: {
			rating: next.log.rating,
			state: next.log.state,
			due: next.log.due,
			stability: next.log.stability,
			difficulty: next.log.difficulty,
			elapsedDays: next.log.elapsed_days,
			lastElapsedDays: next.log.last_elapsed_days,
			scheduledDays: next.log.scheduled_days,
			learningSteps: next.log.learning_steps,
			reviewedAt: next.log.review,
		},
	};
}

const RATING: Record<
	RatingName,
	Rating.Again | Rating.Hard | Rating.Good | Rating.Easy
> = {
	again: Rating.Again,
	hard: Rating.Hard,
	good: Rating.Good,
	easy: Rating.Easy,
};

describe.skipIf(!databaseUrl)("studying (Postgres)", () => {
	const state = useDatabase();

	test("grading moves the card as ts-fsrs says, from a new card and from a Review card, for each rating", async () => {
		const tracker = fakeTracker();
		const { k8sCards } = await seedFixtures(state.db, tracker, NOW);
		const ratings = Object.keys(RATING) as RatingName[];
		for (const [i, rating] of ratings.entries()) {
			// From new.
			const fresh = k8sCards[i] as number;
			const { card, review } = await grade(
				state.db,
				{ id: fresh, rating, durationMs: 4000 },
				cli,
			);
			const want = expected(createEmptyCard(NOW), NOW, RATING[rating]);
			expect(card).toMatchObject(want.card);
			expect(review).toMatchObject({
				...want.log,
				cardId: fresh,
				durationMs: 4000,
				startedBy: "cli",
			});

			// From Review: Easy on a new card goes to Review; grade again 9 days later.
			const other = k8sCards[i + 4] as number;
			const first = await grade(state.db, { id: other, rating: "easy" }, cli);
			expect(first.card.state).toBe(2);
			const reviewCard = expected(createEmptyCard(NOW), NOW, Rating.Easy).card;
			const second = await grade(
				state.db,
				{ id: other, rating },
				{ startedBy: "page", now: later(9) },
			);
			const fromReview = expected(
				{
					due: reviewCard.due,
					stability: reviewCard.stability,
					difficulty: reviewCard.difficulty,
					elapsed_days: reviewCard.elapsedDays,
					scheduled_days: reviewCard.scheduledDays,
					learning_steps: reviewCard.learningSteps,
					reps: reviewCard.reps,
					lapses: reviewCard.lapses,
					state: reviewCard.state,
					last_review: reviewCard.lastReview ?? undefined,
				},
				later(9),
				RATING[rating],
			);
			expect(second.card).toMatchObject(fromReview.card);
			expect(second.review).toMatchObject(fromReview.log);
		}
	});

	test("a repeated grade of the same pass records nothing new; the re-show (pass 1) is recorded; a retired card is refused", async () => {
		const { k8sCards } = await seedFixtures(state.db, fakeTracker(), NOW);
		const session = "7a6f1b5e-2b8c-4a7e-9a51-0c9f9c1e2d3f";
		const id = k8sCards[0] as number;
		const first = await grade(state.db, { id, rating: "again", session }, cli);
		const retry = await grade(
			state.db,
			{ id, rating: "good", session, pass: 0 },
			{ ...cli, now: later(1) },
		);
		expect(retry.review?.id).toBe(first.review?.id);
		expect(retry.card).toEqual(first.card);
		const tenMinutes = new Date(NOW.getTime() + 10 * 60_000);
		const reshow = await grade(
			state.db,
			{ id, rating: "good", session, pass: 1 },
			{ ...cli, now: tenMinutes },
		);
		expect(reshow.review?.id).not.toBe(first.review?.id);
		expect(reshow.card.reps).toBe(first.card.reps + 1);
		const reshowRetry = await grade(
			state.db,
			{ id, rating: "easy", session, pass: 1 },
			cli,
		);
		expect(reshowRetry.review?.id).toBe(reshow.review?.id);
		expect(
			(await state.client`select count(*)::int as n from study_reviews`)[0]?.n,
		).toBe(2);
		// The due date each grade would give next, for the card as graded.
		const want = scheduler.repeat(toCard(reshow.card), tenMinutes);
		expect(reshow.next.good).toEqual(want[Rating.Good].card.due);
		expect(reshow.next.again).toEqual(want[Rating.Again].card.due);

		await retireCard(
			state.db,
			fakeTracker(),
			{ id: k8sCards[1] as number },
			cli,
		);
		const refused = await failure(
			grade(state.db, { id: k8sCards[1] as number, rating: "good" }, cli),
		);
		expect(refused).toBeInstanceOf(StudyRefusal);
		expect((refused as StudyRefusal).reason).toBe("card_retired");
	});

	test("a grade with the clock before the card's last review is graded at the last review, not refused", async () => {
		const { k8sCards } = await seedFixtures(state.db, fakeTracker(), NOW);
		const id = k8sCards[0] as number;
		const first = await grade(state.db, { id, rating: "easy" }, cli);
		const earlier = new Date(NOW.getTime() - 3_600_000);
		const second = await grade(
			state.db,
			{ id, rating: "good" },
			{ ...cli, now: earlier },
		);
		expect(second.review?.reviewedAt).toEqual(NOW);
		expect(second.card.reps).toBe(first.card.reps + 1);
	});

	test("an AI caller's grade and answer get their result but record nothing and move no card", async () => {
		const tracker = fakeTracker();
		const { k8sCards } = await seedFixtures(state.db, tracker, NOW);
		const id = k8sCards[0] as number;
		for (const startedBy of ["chat", "mcp", "agent"] as const) {
			const graded = await grade(
				state.db,
				{ id, rating: "easy", session: "7a6f1b5e-2b8c-4a7e-9a51-0c9f9c1e2d3f" },
				{ startedBy, now: NOW },
			);
			expect(graded.recorded, startedBy).toBe(false);
			expect(graded.review).toBeNull();
			expect(graded.card.state).toBe(0);
			expect(graded.next.easy).toEqual(
				scheduler.repeat(toCard(graded.card), NOW)[Rating.Easy].card.due,
			);
			const answered = await answer(
				state.db,
				{
					topic: "k8s-networking",
					block: "dns",
					answer: { kind: "choice", choice: 1 },
				},
				{ startedBy, now: NOW },
			);
			expect(answered).toEqual({
				verdict: { kind: "choice", correct: true, chosen: 1, right: 1 },
				attemptId: null,
				recorded: false,
			});
			const clip = await answer(
				state.db,
				{
					topic: "k8s-networking",
					block: "kube-proxy",
					answer: { kind: "clip", watched: true },
				},
				{ startedBy, now: NOW },
			);
			expect(clip.recorded).toBe(false);
		}
		const counts = await state.client`
			select (select count(*)::int from study_reviews) as reviews,
			       (select count(*)::int from study_attempts) as attempts`;
		expect(counts[0]).toEqual({ reviews: 0, attempts: 0 });
		const snapshot = await loadSnapshot(state.db, tracker, {
			now: NOW,
			timeZone: TZ,
		});
		const k8s = snapshot.topics.find((t) => t.row.slug === "k8s-networking");
		expect(k8s?.mastery).toBeNull();
		expect([...(k8s?.latest.values() ?? [])].some((r) => r.watched)).toBe(
			false,
		);
		expect(snapshot.introducedToday).toBe(0);
		const fromPage = await answer(
			state.db,
			{
				topic: "k8s-networking",
				block: "dns",
				answer: { kind: "choice", choice: 1 },
			},
			cli,
		);
		expect(fromPage.recorded).toBe(true);
		expect(fromPage.attemptId).toEqual(expect.any(Number));
	});

	test("answer records an attempt graded against the version given; a bad answer records nothing", async () => {
		const tracker = fakeTracker();
		const { document } = await seedFixtures(state.db, tracker, NOW);
		// Version 2 changes the right option of "dns" from 1 to 2.
		const v2 = structuredClone(document) as PageDocument & {
			elements: Record<string, Json>;
		};
		v2.elements.dns.props.options = [
			"kube-proxy",
			"the kubelet",
			"CoreDNS",
			"etcd",
		];
		v2.elements.dns.props.correct = 2;
		await putPage(
			state.db,
			tracker,
			{ topic: "k8s-networking", document: v2 },
			{ ...cli, timeZone: TZ },
		);

		const old = await answer(
			state.db,
			{
				topic: "k8s-networking",
				block: "dns",
				answer: { kind: "choice", choice: 1 },
				version: 1,
			},
			cli,
		);
		expect(old.verdict).toEqual({
			kind: "choice",
			correct: true,
			chosen: 1,
			right: 1,
		});
		const current = await answer(
			state.db,
			{
				topic: "k8s-networking",
				block: "dns",
				answer: { kind: "choice", choice: 1 },
			},
			cli,
		);
		expect(current.verdict).toMatchObject({ correct: false, right: 2 });
		const numeric = await answer(
			state.db,
			{
				topic: "k8s-networking",
				block: "mtu",
				answer: { kind: "numeric", text: "14,4 min" },
				durationMs: 9000,
			},
			cli,
		);
		expect(numeric.verdict).toMatchObject({
			kind: "numeric",
			correct: true,
			value: 14.4,
		});
		const clip = await answer(
			state.db,
			{
				topic: "k8s-networking",
				block: "kube-proxy",
				answer: { kind: "clip", watched: true },
			},
			cli,
		);
		expect(clip.verdict).toBeNull();

		for (const bad of [
			{
				block: "mtu",
				answer: { kind: "numeric" as const, text: "1,000.5" },
				code: "not_a_number",
			},
			{
				block: "dns",
				answer: { kind: "choice" as const, choice: 9 },
				code: "bad_choice",
			},
			{
				block: "packet-path",
				answer: { kind: "order" as const, order: [0, 0, 1, 2] },
				code: "not_a_permutation",
			},
			{
				block: "dns",
				answer: { kind: "clip" as const, watched: true },
				code: "wrong_kind",
			},
		]) {
			const error = await failure(
				answer(
					state.db,
					{ topic: "k8s-networking", block: bad.block, answer: bad.answer },
					cli,
				),
			);
			expect(error).toBeInstanceOf(StudyRefusal);
			expect((error as StudyRefusal).reason).toBe("bad_answer");
			expect((error as StudyRefusal).problems.map((p) => p.code)).toEqual([
				bad.code,
			]);
		}
		const rows =
			await state.client`select page_version, block_key, kind, correct from study_attempts order by id`;
		expect(
			rows.map((r) => [r.page_version, r.block_key, r.kind, r.correct]),
		).toEqual([
			[1, "dns", "choice", true],
			[2, "dns", "choice", false],
			[2, "mtu", "numeric", true],
			[2, "kube-proxy", "clip", null],
		]);
	});

	test("an answer repeated in the same session returns the stored one", async () => {
		await seedFixtures(state.db, fakeTracker(), NOW);
		const session = "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d";
		const first = await answer(
			state.db,
			{
				topic: "k8s-networking",
				block: "dns",
				answer: { kind: "choice", choice: 1 },
				session,
			},
			cli,
		);
		const again = await answer(
			state.db,
			{
				topic: "k8s-networking",
				block: "dns",
				answer: { kind: "choice", choice: 0 },
				session,
			},
			cli,
		);
		expect(again).toEqual(first);
		expect(
			(await state.client`select count(*)::int as n from study_attempts`)[0]?.n,
		).toBe(1);
	});

	test("flags on a card and on a block; listFlags by open or resolved", async () => {
		const { k8sCards } = await seedFixtures(state.db, fakeTracker(), NOW);
		const card = await addFlag(
			state.db,
			{ cardId: k8sCards[0] as number, note: "wrong port" },
			cli,
		);
		expect(card).toMatchObject({
			topic: "k8s-networking",
			cardId: k8sCards[0],
			blockKey: null,
			note: "wrong port",
		});
		const block = await addFlag(
			state.db,
			{ topic: "k8s-networking", block: "dns" },
			cli,
		);
		expect(block).toMatchObject({
			topic: "k8s-networking",
			blockKey: "dns",
			cardId: null,
		});
		expect(
			await failure(
				addFlag(state.db, { topic: "k8s-networking", block: "nope" }, cli),
			),
		).toBeInstanceOf(StudyNotFound);
		await retireCard(
			state.db,
			fakeTracker(),
			{ id: k8sCards[0] as number },
			cli,
		);
		expect((await listFlags(state.db)).map((f) => f.id)).toEqual([block.id]);
		expect((await listFlags(state.db, "no")).map((f) => f.resolution)).toEqual([
			"card_retired",
		]);
		expect(await listFlags(state.db, "all")).toHaveLength(2);
	});

	test("resetProgress deletes reviews and attempts and puts cards back to new", async () => {
		const { k8sCards, cards } = await seedFixtures(
			state.db,
			fakeTracker(),
			NOW,
		);
		await grade(state.db, { id: k8sCards[0] as number, rating: "good" }, cli);
		const sqlCard = cards.find((c) => c.topic === "sql-indexes")?.id as number;
		await grade(state.db, { id: sqlCard, rating: "easy" }, cli);
		await answer(
			state.db,
			{
				topic: "k8s-networking",
				block: "dns",
				answer: { kind: "choice", choice: 1 },
			},
			cli,
		);
		const counts = await resetProgress(state.db, {
			topic: "k8s-networking",
			now: later(1),
		});
		expect(counts).toEqual({ cards: 8, reviews: 1, attempts: 1 });
		const rows =
			await state.client`select id, state, reps, due from study_cards order by id`;
		const k8s = rows.find((r) => r.id === k8sCards[0]);
		expect(k8s).toMatchObject({ state: 0, reps: 0 });
		expect(new Date(k8s?.due)).toEqual(later(1));
		expect(rows.find((r) => r.id === sqlCard)?.state).toBe(2);
		expect(await resetProgress(state.db, { now: later(1) })).toEqual({
			cards: 12,
			reviews: 1,
			attempts: 0,
		});
	});

	test("a stored page that no longer passes is left out of the session and flagged, and the other reads still work", async () => {
		const tracker = fakeTracker();
		const { document, cards } = await seedFixtures(state.db, tracker, NOW);
		// A healthy second page, so there is something left to study.
		const sqlCard = cards.find((c) => c.topic === "sql-indexes")?.id as number;
		const sqlSource = cards.find((c) => c.topic === "sql-indexes")
			?.sourceId as number;
		const why = { kind: "source", ref: `source:${sqlSource}` };
		await putPage(
			state.db,
			tracker,
			{
				topic: "sql-indexes",
				document: {
					root: "page",
					elements: {
						page: {
							type: "Page",
							props: { topic: "sql-indexes", title: "SQL indexes" },
							children: ["deck", "sources"],
						},
						deck: {
							type: "Deck",
							props: { topic: "sql-indexes", why, cards: [sqlCard] },
						},
						sources: { type: "Sources", props: { items: [sqlSource] } },
					},
				},
			},
			{ ...cli, timeZone: TZ },
		);
		const broken = structuredClone(document) as Json;
		delete broken.elements.summary.props.why;
		await state.client`update study_pages set document = ${JSON.stringify(broken)}::jsonb where version = 1 and topic_id = (select id from study_topics where slug = 'k8s-networking')`;

		const snapshot = await loadSnapshot(state.db, tracker, {
			now: NOW,
			timeZone: TZ,
		});
		const view = home(
			snapshot,
			await minutesByDay(state.db, { now: NOW, timeZone: TZ }),
		);
		const k8s = view.topics.find((t) => t.slug === "k8s-networking");
		expect(k8s?.pageProblems.map((p) => p.code)).toEqual(["invalid_block"]);
		expect(
			view.topics.find((t) => t.slug === "sql-indexes")?.pageProblems,
		).toEqual([]);
		const session = nextSession(30, snapshot);
		const topics = session.items.map((i) => itemTopic(i));
		expect(topics).toContain("sql-indexes");
		expect(topics).not.toContain("k8s-networking");
		expect(progress(snapshot)).toHaveLength(2);
	});

	test("home with an empty database: zero counts, no interview, 14 days of zeros", async () => {
		const snapshot = await loadSnapshot(state.db, fakeTracker(), {
			now: NOW,
			timeZone: TZ,
		});
		const history = await minutesByDay(state.db, { now: NOW, timeZone: TZ });
		const view = home(snapshot, history);
		expect(view.counts).toEqual({ topics: 0, pages: 0, cards: 0, due: 0 });
		expect(view.interview).toBeNull();
		expect(view.nextDueAt).toBeNull();
		expect(view.readiness).toEqual([]);
		expect(view.topics).toEqual([]);
		expect(view.previews[12]).toEqual({
			cards: 0,
			clips: 0,
			checks: 0,
			handsOn: 0,
			drills: 0,
			readings: 0,
			stories: 0,
			probes: 0,
			minutes: 0,
		});
		expect(view.minutesByDay).toHaveLength(14);
		expect(view.minutesByDay.at(-1)).toEqual({ day: "2026-12-02", minutes: 0 });
		expect(view.today).toBe("2026-12-02");
	});

	test("the plan's scenario from stored data: due cards first, then the interview's weakest topic; minutes by day", async () => {
		const tracker = fakeTracker([
			{
				id: 1,
				title: "SRE",
				companyName: "Acme Bank",
				companyId: null,
				stage: "interviewing",
				stageIds: [11],
				stages: ["interviewing"],
				createdAt: new Date("2026-11-25T12:00:00Z"),
				enteredAt: [new Date("2026-11-25T12:00:00Z")],
			},
			{
				id: 2,
				title: "Platform",
				companyName: "Acme",
				companyId: null,
				stage: "saved",
				stageIds: [21],
				stages: ["saved"],
				createdAt: new Date("2026-11-25T12:00:00Z"),
				enteredAt: [new Date("2026-11-25T12:00:00Z")],
			},
			{
				id: 3,
				title: "Infra",
				companyName: "Beta",
				companyId: null,
				stage: "saved",
				stageIds: [31],
				stages: ["saved"],
				createdAt: new Date("2026-11-25T12:00:00Z"),
				enteredAt: [new Date("2026-11-25T12:00:00Z")],
			},
			{
				id: 4,
				title: "Ops",
				companyName: "Gamma",
				companyId: null,
				stage: "saved",
				stageIds: [41],
				stages: ["saved"],
				createdAt: new Date("2026-11-25T12:00:00Z"),
				enteredAt: [new Date("2026-11-25T12:00:00Z")],
			},
			{
				id: 5,
				title: "SRE II",
				companyName: "Delta",
				companyId: null,
				stage: "saved",
				stageIds: [51],
				stages: ["saved"],
				createdAt: new Date("2026-11-25T12:00:00Z"),
				enteredAt: [new Date("2026-11-25T12:00:00Z")],
			},
		]);
		const [primary] = await putSources(
			state.db,
			[{ url: "https://kubernetes.io/docs/a", title: "Docs", tier: "primary" }],
			NOW,
		);
		const src = primary?.id as number;
		await setDemand(
			state.db,
			tracker,
			[
				{
					slug: "topic-a",
					title: "A",
					demand: [{ submissionId: 1, quote: "a" }],
				},
				{
					slug: "topic-b",
					title: "B",
					demand: [{ submissionId: 1, quote: "b" }],
				},
				{
					slug: "topic-c",
					title: "C",
					demand: [{ submissionId: 1, quote: "c" }],
				},
				{
					slug: "topic-d",
					title: "D",
					demand: [2, 3, 4, 5].map((submissionId) => ({
						submissionId,
						quote: "d",
					})),
				},
			],
			NOW,
		);
		await setInterview(state.db, tracker, {
			submissionId: 1,
			at: later(3),
			setBy: "cli",
			now: NOW,
		});
		const add = (topic: string, n: number) =>
			addCards(
				state.db,
				Array.from({ length: n }, (_, i) => ({
					topic,
					front: `${topic} ${i}`,
					back: "x",
					source: src,
				})),
				{ ...cli, timeZone: TZ },
			);
		const aCards = (await add("topic-a", 3)).map((c) => c.id);
		const cCards = (await add("topic-c", 3)).map((c) => c.id);
		const dCards = (await add("topic-d", 2)).map((c) => c.id);
		const page = (
			topic: string,
			blocks: Record<string, unknown>,
		): PageDocument =>
			({
				root: "page",
				elements: {
					page: {
						type: "Page",
						props: { topic, title: topic },
						children: [...Object.keys(blocks), "sources"],
					},
					...blocks,
					sources: { type: "Sources", props: { items: [src] } },
				},
			}) as PageDocument;
		const check = (topic: string) => ({
			type: "Check",
			props: {
				topic,
				why: { kind: "source", ref: `source:${src}` },
				kind: "choice",
				prompt: "?",
				options: ["yes", "no"],
				correct: 0,
				source: src,
				explain: "!",
			},
		});
		const deck = (topic: string, cards: number[]) => ({
			type: "Deck",
			props: { topic, why: { kind: "source", ref: `source:${src}` }, cards },
		});
		const put = (topic: string, blocks: Record<string, unknown>) =>
			putPage(
				state.db,
				tracker,
				{ topic, document: page(topic, blocks) },
				{ ...cli, timeZone: TZ },
			);
		await put("topic-a", {
			deck: deck("topic-a", aCards),
			"check-a": check("topic-a"),
		});
		const bChecks = Object.fromEntries(
			Array.from({ length: 10 }, (_, i) => [`check-${i}`, check("topic-b")]),
		);
		await put("topic-b", bChecks);
		await put("topic-c", {
			deck: deck("topic-c", cCards),
			"check-c": check("topic-c"),
		});
		await put("topic-d", {
			deck: deck("topic-d", dCards),
			"check-d": check("topic-d"),
		});
		// B: 3 of 10 checks right, 10 days ago: mastery 0.30.
		for (let i = 0; i < 10; i++) {
			await answer(
				state.db,
				{
					topic: "topic-b",
					block: `check-${i}`,
					answer: { kind: "choice", choice: i < 3 ? 0 : 1 },
					durationMs: 60_000,
				},
				{ ...cli, now: later(-10) },
			);
		}
		// C: three Review cards that were due yesterday.
		for (const id of cCards)
			await grade(
				state.db,
				{ id, rating: "easy", durationMs: 30_000 },
				{ ...cli, now: later(-20) },
			);
		await state.client`update study_cards set due = ${later(-1).toISOString()} where id in ${state.client(cCards)}`;

		const snapshot = await loadSnapshot(state.db, tracker, {
			now: NOW,
			timeZone: TZ,
		});
		const mastery = Object.fromEntries(
			snapshot.topics.map((t) => [t.row.slug, t.mastery]),
		);
		expect(mastery["topic-a"]).toBeNull();
		expect(mastery["topic-b"]).toBeCloseTo(0.3, 12);
		expect(mastery["topic-c"]).toBeGreaterThan(0.3);
		const session = nextSession(12, snapshot);
		const shapes = session.items.map((i) => `${i.kind}:${itemTopic(i)}`);
		expect(shapes.slice(0, 3)).toEqual([
			"card:topic-c",
			"card:topic-c",
			"card:topic-c",
		]);
		expect(shapes.slice(3, 7)).toEqual([
			"card:topic-a",
			"card:topic-a",
			"card:topic-a",
			"check:topic-a",
		]);
		expect(shapes.indexOf("card:topic-d")).toBe(-1);
		const all = nextSession(60, snapshot).items.map((i) => itemTopic(i));
		expect(all.indexOf("topic-d")).toBeGreaterThan(all.lastIndexOf("topic-c"));
		expect(all.indexOf("topic-d")).toBeGreaterThan(all.lastIndexOf("topic-b"));

		const view = home(
			snapshot,
			await minutesByDay(state.db, { now: NOW, timeZone: TZ }),
		);
		expect(view.interview?.submissionId).toBe(1);
		expect(view.counts).toEqual({ topics: 4, pages: 4, cards: 8, due: 3 });
		// The earliest due of the reviewed cards; the new ones do not count.
		expect(view.nextDueAt).toEqual(later(-1));
		expect(view.readiness.map((r) => [r.submissionId, r.weakest])).toEqual([
			[1, "topic-a"],
			[2, "topic-d"],
			[3, "topic-d"],
			[4, "topic-d"],
			[5, "topic-d"],
		]);
		// Ten one-minute answers 10 days ago; three 30 s grades 20 days ago fall outside the 14 days.
		const tenDaysAgo = view.minutesByDay.find((d) => d.day === "2026-11-22");
		expect(tenDaysAgo?.minutes).toBe(10);
		const b = progress(snapshot, "topic-b")[0];
		expect(b?.failedChecks).toHaveLength(7);
		expect(b?.lastStudiedAt).toEqual(later(-10));
	});
});
