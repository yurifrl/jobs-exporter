import { describe, expect, test } from "vitest";
import {
	addCards,
	CARD_CAP,
	deleteCard,
	listCards,
	retireCard,
} from "./cards.ts";
import { orderedBlocks } from "./page-document.ts";
import { getPage, putPage } from "./pages.ts";
import { StudyRefusal } from "./refusal.ts";
import { putSources } from "./sources.ts";
import {
	databaseUrl,
	fakeTracker,
	seedFixtures,
	TZ,
	useDatabase,
} from "./testdb.ts";

const NOW = new Date("2026-12-02T12:00:00Z");

async function refusal(promise: Promise<unknown>): Promise<StudyRefusal> {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(StudyRefusal);
	return error as StudyRefusal;
}

describe.skipIf(!databaseUrl)("cards (Postgres)", () => {
	const state = useDatabase();
	const tracker = fakeTracker();
	const as = (startedBy: "cli" | "mcp" | "page", now = NOW) => ({
		startedBy,
		now,
		timeZone: TZ,
	});

	test("addCards refuses unknown_topic, source_unknown, source_tier and duplicate_card in one go", async () => {
		const { sources } = await seedFixtures(state.db, tracker, NOW);
		const error = await refusal(
			addCards(
				state.db,
				[
					{ topic: "nope", front: "Q1", back: "A", source: sources.k8s },
					{ topic: "k8s-networking", front: "Q2", back: "A", source: 999 },
					{
						topic: "k8s-networking",
						front: "Q3",
						back: "A",
						source: sources.blog,
					},
					{
						topic: "k8s-networking",
						front: "  what answers a pod's DNS query   for a Service name? ",
						back: "A",
						source: sources.k8s,
					},
					{
						topic: "sql-indexes",
						front: "New one",
						back: "A",
						source: sources.sql,
					},
					{
						topic: "sql-indexes",
						front: "new ONE",
						back: "B",
						source: sources.sql,
					},
				],
				as("cli"),
			),
		);
		expect(error.reason).toBe("cards_refused");
		expect(error.problems.map((p) => [p.code, p.path])).toEqual([
			["unknown_topic", "/cards/0/topic"],
			["source_unknown", "/cards/1/source"],
			["source_tier", "/cards/2/source"],
			["duplicate_card", "/cards/3/front"],
			["duplicate_card", "/cards/5/front"],
		]);
		expect(await listCards(state.db)).toHaveLength(12);
	});

	test("a new card starts as ts-fsrs's empty card", async () => {
		const { cards } = await seedFixtures(state.db, tracker, NOW);
		expect(cards[0]).toMatchObject({
			state: 0,
			reps: 0,
			lapses: 0,
			due: NOW,
			createdBy: "cli",
			retiredAt: null,
		});
	});

	test("card_cap: the 21st AI card of the day is refused, the page is not capped, a new day resets", async () => {
		const { sources } = await seedFixtures(state.db, tracker, NOW);
		const batch = (from: number, n: number) =>
			Array.from({ length: n }, (_, i) => ({
				topic: "sql-indexes",
				front: `Cap question ${from + i}`,
				back: "A",
				source: sources.sql,
			}));
		await addCards(state.db, batch(0, CARD_CAP), as("mcp"));
		const error = await refusal(addCards(state.db, batch(100, 1), as("mcp")));
		expect(error.problems.map((p) => p.code)).toEqual(["card_cap"]);
		await addCards(state.db, batch(200, 5), as("page"));
		// Local midnight in São Paulo is 03:00 UTC.
		await addCards(
			state.db,
			batch(300, 1),
			as("mcp", new Date("2026-12-03T03:00:01Z")),
		);
		const late = await refusal(
			addCards(
				state.db,
				batch(400, 1),
				as("mcp", new Date("2026-12-03T02:59:00Z")),
			),
		);
		expect(late.problems.map((p) => p.code)).toEqual(["card_cap"]);
	});

	test("retireCard with replacedBy swaps the ID in the deck with a new revision", async () => {
		const { k8sCards, sources } = await seedFixtures(state.db, tracker, NOW);
		const [fresh] = await addCards(
			state.db,
			[
				{
					topic: "k8s-networking",
					front: "A better question",
					back: "A",
					source: sources.k8s,
				},
			],
			as("cli"),
		);
		const old = k8sCards[1] as number;
		const later = new Date("2026-12-02T13:00:00Z");
		const result = await retireCard(
			state.db,
			tracker,
			{ id: old, replacedBy: fresh?.id },
			{ startedBy: "mcp", now: later, timeZone: TZ },
		);
		expect(result.card).toMatchObject({
			id: old,
			replacedBy: fresh?.id,
			retiredAt: later,
		});
		expect(result.pagesChanged).toEqual(["k8s-networking"]);
		const page = await getPage(
			state.db,
			tracker,
			{ topic: "k8s-networking" },
			{ now: later, timeZone: TZ },
		);
		expect(page.version).toBe(2);
		expect(page.writtenBy).toBe("mcp");
		expect(page.changed).toEqual(["cards"]);
		const deck = orderedBlocks(page.document).find(
			([key]) => key === "cards",
		)?.[1];
		expect(deck?.type === "Deck" && deck.props.cards).toEqual([
			k8sCards[0],
			fresh?.id,
			k8sCards[2],
			k8sCards[3],
		]);
		const notes =
			await state.client`select version, note from study_page_revisions order by version`;
		expect(notes.map((r) => r.note)).toEqual([
			null,
			`card ${old} replaced by ${fresh?.id}`,
		]);
	});

	test("retireCard without replacedBy removes the ID, and an emptied deck leaves the page", async () => {
		const { k8sCards } = await seedFixtures(state.db, tracker, NOW);
		for (const id of k8sCards.slice(0, 3))
			await retireCard(
				state.db,
				tracker,
				{ id },
				{ startedBy: "cli", now: NOW, timeZone: TZ },
			);
		let page = await getPage(
			state.db,
			tracker,
			{ topic: "k8s-networking" },
			{ now: NOW, timeZone: TZ },
		);
		expect(page.version).toBe(4);
		await retireCard(
			state.db,
			tracker,
			{ id: k8sCards[3] as number },
			{ startedBy: "cli", now: NOW, timeZone: TZ },
		);
		page = await getPage(
			state.db,
			tracker,
			{ topic: "k8s-networking" },
			{ now: NOW, timeZone: TZ },
		);
		expect(orderedBlocks(page.document).map(([key]) => key)).not.toContain(
			"cards",
		);
		expect(
			(page.document as { elements: Record<string, unknown> }).elements.cards,
		).toBeUndefined();
	});

	test("retireCard refuses a replacement of another topic or a retired one", async () => {
		const { k8sCards, cards } = await seedFixtures(state.db, tracker, NOW);
		const sqlCard = cards.find((c) => c.topic === "sql-indexes")?.id;
		const error = await refusal(
			retireCard(
				state.db,
				tracker,
				{ id: k8sCards[0] as number, replacedBy: sqlCard },
				{ startedBy: "cli", now: NOW, timeZone: TZ },
			),
		);
		expect(error.problems.map((p) => p.code)).toEqual(["card_topic_mismatch"]);
		await retireCard(
			state.db,
			tracker,
			{ id: k8sCards[5] as number },
			{ startedBy: "cli", now: NOW, timeZone: TZ },
		);
		const retired = await refusal(
			retireCard(
				state.db,
				tracker,
				{ id: k8sCards[0] as number, replacedBy: k8sCards[5] },
				{ startedBy: "cli", now: NOW, timeZone: TZ },
			),
		);
		expect(retired.problems.map((p) => p.code)).toEqual(["card_retired"]);
	});

	test("retireCard: 1 by 2 then 2 by 1 is refused, a card never replaces itself, a second retire says already_retired", async () => {
		const { k8sCards } = await seedFixtures(state.db, tracker, NOW);
		const [one, two] = k8sCards as [number, number];
		const cli = { startedBy: "cli" as const, now: NOW, timeZone: TZ };
		await retireCard(state.db, tracker, { id: one, replacedBy: two }, cli);
		const back = await refusal(
			retireCard(state.db, tracker, { id: two, replacedBy: one }, cli),
		);
		expect(back.problems.map((p) => p.code)).toEqual(["card_retired"]);
		const self = await refusal(
			retireCard(state.db, tracker, { id: two, replacedBy: two }, cli),
		);
		expect(self.problems.map((p) => p.code)).toEqual(["card_unknown"]);
		const twice = await refusal(
			retireCard(state.db, tracker, { id: one }, cli),
		);
		expect(twice.problems.map((p) => p.code)).toEqual(["already_retired"]);
	});

	test("two retires of one card at once: one wins, the other is refused; retire and delete at once do not deadlock", async () => {
		const { k8sCards } = await seedFixtures(state.db, tracker, NOW);
		const cli = { startedBy: "cli" as const, now: NOW, timeZone: TZ };
		const [a, b, c, d] = k8sCards as [number, number, number, number];
		const results = await Promise.allSettled([
			retireCard(state.db, tracker, { id: a, replacedBy: b }, cli),
			retireCard(state.db, tracker, { id: a, replacedBy: c }, cli),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		const [rejected] = results.filter((r) => r.status === "rejected");
		expect(
			((rejected as PromiseRejectedResult).reason as StudyRefusal).problems.map(
				(p) => p.code,
			),
		).toEqual(["already_retired"]);
		const crossed = await Promise.allSettled([
			retireCard(state.db, tracker, { id: c, replacedBy: d }, cli),
			deleteCard(state.db, tracker, d, cli),
			retireCard(state.db, tracker, { id: d, replacedBy: c }, cli),
		]);
		for (const r of crossed) {
			if (r.status === "rejected")
				expect(String(r.reason)).not.toMatch(/deadlock/);
		}
	});

	test("retireCard is refused when the server-made version would break the page: a 41st source", async () => {
		const { k8sCards, document } = await seedFixtures(state.db, tracker, NOW);
		const more = await putSources(
			state.db,
			Array.from({ length: 39 }, (_, i) => ({
				url: `https://kubernetes.io/docs/extra-${i}`,
				title: `Extra ${i}`,
				tier: "primary" as const,
			})),
			NOW,
		);
		const d = structuredClone(document) as unknown as {
			elements: { sources: { props: { items: number[] } } };
		};
		d.elements.sources.props.items.push(...more.slice(0, 38).map((s) => s.id));
		expect(d.elements.sources.props.items).toHaveLength(40);
		await putPage(
			state.db,
			tracker,
			{ topic: "k8s-networking", document: d },
			as("cli"),
		);
		const outside = more[38]?.id as number;
		const [fresh] = await addCards(
			state.db,
			[{ topic: "k8s-networking", front: "New", back: "A", source: outside }],
			as("cli"),
		);
		const error = await refusal(
			retireCard(
				state.db,
				tracker,
				{ id: k8sCards[0] as number, replacedBy: fresh?.id },
				as("cli"),
			),
		);
		expect(error.problems.map((p) => p.code)).toEqual(["retire_breaks_page"]);
		expect(error.problems[0]?.message).toContain("invalid_block");
		const [card] = await listCards(state.db, { topic: "k8s-networking" });
		expect(card?.retiredAt).toBeNull();
	});

	test("deleteCard takes the card out of its deck with a new revision, and its reviews go", async () => {
		const { k8sCards } = await seedFixtures(state.db, tracker, NOW);
		const [gone, ...rest] = k8sCards.slice(0, 4) as number[];
		await state.client`insert into study_reviews (card_id, rating, state, due, stability, difficulty, elapsed_days, last_elapsed_days, scheduled_days, learning_steps, reviewed_at, started_by)
			values (${gone as number}, 3, 1, ${NOW.toISOString()}, 1, 5, 0, 0, 0, 0, ${NOW.toISOString()}, 'cli')`;
		await deleteCard(state.db, tracker, gone as number, as("page"));
		const page = await getPage(
			state.db,
			tracker,
			{ topic: "k8s-networking" },
			{ now: NOW, timeZone: TZ },
		);
		expect(page.version).toBe(2);
		expect(page.writtenBy).toBe("page");
		const deck = orderedBlocks(page.document).find(
			([key]) => key === "cards",
		)?.[1];
		expect(deck?.type === "Deck" && deck.props.cards).toEqual(rest);
		const [revision] =
			await state.client`select note from study_page_revisions where version = 2`;
		expect(revision?.note).toBe(`card ${gone} deleted`);
		const left = await state.client`select
			(select count(*)::int from study_cards where id = ${gone as number}) as cards,
			(select count(*)::int from study_reviews) as reviews`;
		expect(left[0]).toEqual({ cards: 0, reviews: 0 });
	});
});
