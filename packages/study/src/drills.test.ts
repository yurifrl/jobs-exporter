// ST4 against Postgres: datasets, the gates of drills and diagrams, drill
// cards through retirement, drill answers, and a finished drill releasing
// its cards into sessions. See slices 1 and 2 of docs/designs/study-st4.md.
import { exampleDataset, exampleDrill } from "@exporter/blocks";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { answer } from "./attempts.ts";
import { addCards, retireCard } from "./cards.ts";
import { listDatasets, putDataset } from "./datasets.ts";
import { FIXTURE_DATASET, fixtureDiagram } from "./fixtures.ts";
import { getPage, patchPage, putPage } from "./pages.ts";
import { StudyRefusal } from "./refusal.ts";
import { nextSession } from "./session.ts";
import { loadSnapshot } from "./snapshot.ts";
import { putSources } from "./sources.ts";
import { type StartedBy, studyPages } from "./tables.ts";
import {
	databaseUrl,
	fakeTracker,
	seedDrill,
	seedFixtures,
	TZ,
	useDatabase,
} from "./testdb.ts";

const NOW = new Date("2026-12-02T12:00:00Z");
const D = "incident-response";
const K = "k8s-networking";
const BEST = [0, 0, 0];

// biome-ignore lint/suspicious/noExplicitAny: tests edit arbitrary JSON
type Json = any;

async function refusal(promise: Promise<unknown>): Promise<StudyRefusal> {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(StudyRefusal);
	return error as StudyRefusal;
}

const codes = async (promise: Promise<unknown>, reason = "page_refused") => {
	const error = await refusal(promise);
	expect(error.reason).toBe(reason);
	return error.problems.map((p) => p.code);
};

describe.skipIf(!databaseUrl)(
	"drills, diagrams and datasets (Postgres)",
	() => {
		const state = useDatabase();
		const tracker = fakeTracker();
		const as = (startedBy: StartedBy, now = NOW) => ({
			startedBy,
			now,
			timeZone: TZ,
		});
		const cli = as("cli");

		async function seed() {
			const k8s = await seedFixtures(state.db, tracker, NOW);
			const drill = await seedDrill(state.db, tracker, NOW);
			const doc = (): Json => structuredClone(drill.document);
			const put = (document: unknown, topic = D, options = cli) =>
				putPage(state.db, tracker, { topic, document }, options);
			const read = (topic = D) =>
				getPage(state.db, tracker, { topic }, { now: NOW, timeZone: TZ });
			return { k8s, drill, doc, put, read };
		}

		describe("datasets", () => {
			test("putDataset stores, then replaces an unused dataset by name", async () => {
				const first = await putDataset(state.db, FIXTURE_DATASET, cli);
				expect(first).toMatchObject({
					id: 1,
					name: "checkout-latency",
					kind: "series",
					createdBy: "cli",
					usedBy: [],
				});
				expect(first.data).toEqual(exampleDataset);
				const data: Json = structuredClone(exampleDataset);
				data.markers = [];
				const later = new Date(NOW.getTime() + 60_000);
				const second = await putDataset(
					state.db,
					{ ...FIXTURE_DATASET, title: "Renamed", data },
					{ startedBy: "mcp", now: later },
				);
				expect(second).toMatchObject({
					id: 1,
					title: "Renamed",
					createdBy: "cli",
					updatedAt: later,
				});
				expect((second.data as Json).markers).toEqual([]);
				expect(await listDatasets(state.db)).toHaveLength(1);
			});

			test("every dataset_refused code, all at once, and nothing stored", async () => {
				const data: Json = structuredClone(exampleDataset);
				data.series[0].values.pop();
				data.series[2].key = "errors";
				data.markers[0].at = "12:00";
				expect(
					(
						await codes(
							putDataset(state.db, { ...FIXTURE_DATASET, data }, cli),
							"dataset_refused",
						)
					).sort(),
				).toEqual([
					"duplicate_key",
					"marker_outside_axis",
					"series_length_mismatch",
				]);
				const late: Json = structuredClone(exampleDataset);
				late.axis.start = "23:30";
				late.markers = [];
				expect(
					await codes(
						putDataset(state.db, { ...FIXTURE_DATASET, data: late }, cli),
						"dataset_refused",
					),
				).toEqual(["axis_past_midnight"]);
				expect(
					await codes(
						putDataset(
							state.db,
							{ ...FIXTURE_DATASET, data: { ...exampleDataset, extra: 1 } },
							cli,
						),
						"dataset_refused",
					),
				).toEqual(["invalid_dataset"]);
				const big: Json = structuredClone(exampleDataset);
				big.logs = Array.from({ length: 40 }, () => ({
					at: "13:30:00",
					level: "info",
					from: "x".repeat(64),
					text: "y".repeat(300),
				}));
				// 8 series of 240 long numbers and 40 long log lines: over 64,000 characters.
				big.axis = { start: "13:30", stepSeconds: 10, points: 240 };
				big.markers = [];
				big.series = Array.from({ length: 8 }, (_, i) => ({
					key: `s${i}`,
					label: "l",
					unit: "u",
					values: Array.from({ length: 240 }, () => -1.2345678901234567e300),
				}));
				expect(
					await codes(
						putDataset(state.db, { ...FIXTURE_DATASET, data: big }, cli),
						"dataset_refused",
					),
				).toEqual(["dataset_too_large"]);
				expect(await listDatasets(state.db)).toEqual([]);
			});

			test("a dataset a stored drill uses is refused as dataset_in_use, and its kind never changes", async () => {
				const { drill } = await seed();
				expect(
					await codes(
						putDataset(state.db, { ...FIXTURE_DATASET, title: "Again" }, cli),
						"dataset_refused",
					),
				).toEqual(["dataset_in_use"]);
				// Unused once the drill leaves the page: replaced in place.
				await patchPage(
					state.db,
					tracker,
					{
						topic: D,
						ops: [
							{ op: "remove", path: "/elements/checkout" },
							{
								op: "replace",
								path: "/elements/page/children",
								value: ["summary", "sources"],
							},
						],
					},
					cli,
				);
				const replaced = await putDataset(
					state.db,
					{ ...FIXTURE_DATASET, title: "Again" },
					cli,
				);
				expect(replaced).toMatchObject({ id: drill.dataset, title: "Again" });
				expect(
					await codes(
						putDataset(
							state.db,
							{ ...FIXTURE_DATASET, kind: "sql" as Json },
							cli,
						),
						"dataset_refused",
					),
				).toContain("invalid_dataset");
				const [row] = await listDatasets(state.db);
				expect(row?.kind).toBe("series");
			});

			test("a stored page with one out-of-shape block still protects its drill's dataset", async () => {
				await seed();
				const stored = (
					await state.db
						.select({ id: studyPages.id, document: studyPages.document })
						.from(studyPages)
				).find((p) => "checkout" in (p.document as Json).elements);
				const broken: Json = structuredClone(stored?.document);
				broken.elements.summary.props.lines = "not a list";
				await state.db
					.update(studyPages)
					.set({ document: broken })
					.where(eq(studyPages.id, stored?.id as number));
				expect(
					await codes(
						putDataset(state.db, { ...FIXTURE_DATASET, title: "Again" }, cli),
						"dataset_refused",
					),
				).toEqual(["dataset_in_use"]);
				const [row] = await listDatasets(state.db);
				expect(row?.usedBy).toEqual([D]);
			});

			test("listDatasets gives usedBy: the topics whose current page's drill uses it", async () => {
				const { drill } = await seed();
				await putDataset(
					state.db,
					{ ...FIXTURE_DATASET, name: "spare-data", title: "Spare" },
					cli,
				);
				const rows = await listDatasets(state.db);
				expect(rows.map((r) => [r.name, r.usedBy])).toEqual([
					["checkout-latency", [D]],
					["spare-data", []],
				]);
				expect(rows[0]?.id).toBe(drill.dataset);
			});
		});

		describe("page gates", () => {
			test("the drill page is stored, and getPage returns its dataset and its cards", async () => {
				const { read, drill } = await seed();
				const page = await read();
				expect(page.problems).toEqual([]);
				expect(page.version).toBe(1);
				expect(Object.keys(page.datasets).map(Number)).toEqual([drill.dataset]);
				expect(page.datasets[drill.dataset]).toMatchObject({
					name: "checkout-latency",
					usedBy: [D],
				});
				expect(page.cards.map((c) => c.id).sort()).toEqual(
					drill.cards.map((c) => c.id).sort(),
				);
				expect(page.why.checkout?.text).toContain("Managing Incidents");
			});

			test("dataset_unknown, series_unknown and dataset_no_logs", async () => {
				const { put, doc } = await seed();
				const unknown = doc();
				unknown.elements.checkout.props.dataset = 99;
				expect(await codes(put(unknown))).toEqual(["dataset_unknown"]);
				const series = doc();
				series.elements.checkout.props.panels[1].series = "latency";
				expect(await codes(put(series))).toEqual(["series_unknown"]);
				const data: Json = structuredClone(exampleDataset);
				delete data.logs;
				const quiet = await putDataset(
					state.db,
					{ name: "quiet-data", title: "No logs", kind: "series", data },
					cli,
				);
				const logs = doc();
				logs.elements.checkout.props.dataset = quiet.id;
				expect(await codes(put(logs))).toEqual(["dataset_no_logs"]);
				logs.elements.checkout.props.log = false;
				expect((await put(logs)).version).toBe(2);
			});

			test("the source codes on a drill and a diagram", async () => {
				const { put, doc, k8s } = await seed();
				const unknown = doc();
				unknown.elements.checkout.props.source = 99;
				expect(await codes(put(unknown))).toEqual(["source_unknown"]);
				const off = doc();
				off.elements.checkout.props.source = k8s.sources.k8s;
				// Primary, but not in this page's Sources block.
				expect(await codes(put(off))).toEqual(["source_not_on_page"]);
				const tier = doc();
				tier.elements.checkout.props.source = k8s.sources.blog;
				tier.elements.sources.props.items.push(k8s.sources.blog);
				expect(await codes(put(tier))).toEqual(["source_tier"]);

				const diagram: Json = structuredClone(k8s.document);
				diagram.elements["pod-to-pod"] = fixtureDiagram(k8s.sources.video);
				diagram.elements.page.children.splice(-1, 0, "pod-to-pod");
				// A curated video is not primary; its why ref resolves (on the page).
				expect(await codes(put(diagram, K))).toEqual(["source_tier"]);
				diagram.elements["pod-to-pod"] = fixtureDiagram(k8s.sources.sql);
				expect((await codes(put(diagram, K))).sort()).toEqual([
					"source_not_on_page",
					"source_not_on_page",
				]);
				diagram.elements["pod-to-pod"] = fixtureDiagram(k8s.sources.k8s);
				expect((await put(diagram, K)).version).toBe(2);
			});

			test("the card codes on a drill's cards", async () => {
				const { put, doc, k8s, drill } = await seed();
				const unknown = doc();
				unknown.elements.checkout.props.cards = [999];
				expect(await codes(put(unknown))).toEqual(["card_unknown"]);
				const other = doc();
				other.elements.checkout.props.cards = [k8s.k8sCards[0]];
				expect(await codes(put(other))).toEqual(["card_topic_mismatch"]);
				await retireCard(
					state.db,
					tracker,
					{ id: (drill.cards[0] as { id: number }).id },
					cli,
				);
				// The retirement took it out of the stored drill already.
				const page = await getPage(
					state.db,
					tracker,
					{ topic: D },
					{ now: NOW, timeZone: TZ },
				);
				expect((page.document as Json).elements.checkout.props.cards).toEqual([
					drill.cards[1]?.id,
				]);
				const retired = doc();
				expect(await codes(put(retired))).toEqual(["card_retired"]);
			});

			test("retireCard with replacedBy swaps a drill card in a new revision; a drill left with no cards stays", async () => {
				const { drill, read } = await seed();
				const [replacement] = await addCards(
					state.db,
					[
						{
							topic: D,
							front: "What does an incident commander do?",
							back: "Coordinates the response and keeps everyone updated.",
							source: drill.source,
						},
					],
					cli,
				);
				const [first, second] = drill.cards.map((c) => c.id) as [
					number,
					number,
				];
				const { pagesChanged } = await retireCard(
					state.db,
					tracker,
					{ id: first, replacedBy: replacement?.id },
					cli,
				);
				expect(pagesChanged).toEqual([D]);
				const page = await read();
				expect(page.version).toBe(2);
				expect((page.document as Json).elements.checkout.props.cards).toEqual([
					replacement?.id,
					second,
				]);
				for (const id of [replacement?.id as number, second])
					await retireCard(state.db, tracker, { id }, cli);
				const emptied = await read();
				expect(
					(emptied.document as Json).elements.checkout.props.cards,
				).toEqual([]);
				expect(emptied.problems).toEqual([]);
			});

			test("source_in_use: a diagram's source cannot leave primary", async () => {
				const { put, k8s } = await seed();
				const diagram: Json = structuredClone(k8s.document);
				const source = await putSources(
					state.db,
					[
						{
							url: "https://kubernetes.io/docs/concepts/cluster-administration/networking/",
							title: "Kubernetes docs: Cluster networking",
							tier: "primary",
						},
					],
					NOW,
				);
				const id = (source[0] as { id: number }).id;
				diagram.elements["pod-to-pod"] = fixtureDiagram(id);
				diagram.elements.page.children.splice(-1, 0, "pod-to-pod");
				diagram.elements.sources.props.items.push(id);
				await put(diagram, K);
				const error = await refusal(
					putSources(
						state.db,
						[
							{
								url: "https://kubernetes.io/docs/concepts/cluster-administration/networking/",
								title: "Kubernetes docs: Cluster networking",
								tier: "curated",
							},
						],
						NOW,
					),
				);
				expect(error.problems.map((p) => p.code)).toEqual(["source_in_use"]);
				expect(error.problems[0]?.message).toContain('diagram "pod-to-pod"');
			});
		});

		describe("answers", () => {
			test("the best run from the page records one drill attempt; from MCP the same verdict, not recorded", async () => {
				const { read } = await seed();
				const session = "6f1c2a7e-8a4b-4c1e-9d2f-0a1b2c3d4e5f";
				const run = {
					topic: D,
					block: "checkout",
					session,
					durationMs: 400_000,
				};
				const fromPage = await answer(
					state.db,
					{ ...run, answer: { kind: "drill", choices: BEST } },
					{ startedBy: "page", now: NOW },
				);
				expect(fromPage.recorded).toBe(true);
				expect(fromPage.verdict).toMatchObject({
					kind: "drill",
					correct: true,
					score: 4,
					max: 4,
					path: ["triage", "mitigate", "close"],
				});
				const rows =
					await state.client`select item, kind, correct, answer, detail, duration_ms from study_attempts`;
				expect(rows).toHaveLength(1);
				expect(rows[0]).toMatchObject({
					item: "",
					kind: "drill",
					correct: true,
					answer: { choices: BEST },
					duration_ms: 400_000,
				});
				expect(rows[0]?.detail.score).toBe(4);
				// A retry in the same session records nothing new and returns the stored verdict.
				const retry = await answer(
					state.db,
					{ ...run, answer: { kind: "drill", choices: [1, 0, 0] } },
					{ startedBy: "page", now: NOW },
				);
				expect(retry).toEqual({ ...fromPage });
				const fromMcp = await answer(
					state.db,
					{
						topic: D,
						block: "checkout",
						answer: { kind: "drill", choices: BEST },
					},
					{ startedBy: "mcp", now: NOW },
				);
				expect(fromMcp).toEqual({
					verdict: fromPage.verdict,
					attemptId: null,
					recorded: false,
				});
				const page = await read();
				expect(page.lastAttempts.checkout).toMatchObject({
					correct: true,
					score: { score: 4, max: 4 },
				});
				const worse = await answer(
					state.db,
					{
						topic: D,
						block: "checkout",
						answer: { kind: "drill", choices: [1, 0, 0] },
					},
					{ startedBy: "mcp", now: NOW },
				);
				expect(worse.verdict).toMatchObject({ score: 3, correct: false });
				expect(
					(worse.verdict as Json).rubric.filter((r: Json) => !r.met),
				).toEqual([{ key: "changes", met: false }]);
			});

			test("bad_choice, drill_unfinished, drill_past_end, item_unknown and wrong_kind, nothing recorded", async () => {
				const { k8s } = await seed();
				const page = { startedBy: "page" as const, now: NOW };
				const bad = async (input: Json, topic = D) =>
					(
						await codes(
							answer(state.db, { topic, ...input }, page),
							"bad_answer",
						)
					)[0];
				expect(
					await bad({
						block: "checkout",
						answer: { kind: "drill", choices: [5, 0, 0] },
					}),
				).toBe("bad_choice");
				expect(
					await bad({
						block: "checkout",
						answer: { kind: "drill", choices: [0, 0] },
					}),
				).toBe("drill_unfinished");
				expect(
					await bad({
						block: "checkout",
						answer: { kind: "drill", choices: [0, 0, 0, 0] },
					}),
				).toBe("drill_past_end");
				expect(
					await bad({
						block: "checkout",
						answer: { kind: "choice", choice: 0 },
					}),
				).toBe("wrong_kind");
				expect(
					await bad({
						block: "checkout",
						item: "triage",
						answer: { kind: "drill", choices: BEST },
					}),
				).toBe("item_unknown");
				expect(
					await bad(
						{ block: "dns", item: "a", answer: { kind: "choice", choice: 1 } },
						K,
					),
				).toBe("item_unknown");
				expect(
					await bad(
						{ block: "dns", answer: { kind: "drill", choices: BEST } },
						K,
					),
				).toBe("wrong_kind");
				// A diagram takes no answer.
				const diagram: Json = structuredClone(k8s.document);
				diagram.elements["pod-to-pod"] = fixtureDiagram(k8s.sources.k8s);
				diagram.elements.page.children.splice(-1, 0, "pod-to-pod");
				await putPage(state.db, tracker, { topic: K, document: diagram }, cli);
				expect(
					await bad(
						{ block: "pod-to-pod", answer: { kind: "clip", watched: true } },
						K,
					),
				).toBe("wrong_kind");
				expect(
					await bad(
						{
							block: "pod-to-pod",
							item: "veth",
							answer: { kind: "clip", watched: true },
						},
						K,
					),
				).toBe("item_unknown");
				expect(
					await state.client`select count(*)::int as n from study_attempts`,
				).toEqual([{ n: 0 }]);
			});
		});

		describe("sessions", () => {
			test("a finished run from the page releases the drill's cards; a run from MCP changes nothing", async () => {
				// The drill topic alone, so the session's new-card cap leaves room.
				const drill = await seedDrill(state.db, tracker, NOW);
				const drillCards = drill.cards.map((c) => c.id);
				const session = async () =>
					nextSession(
						12,
						await loadSnapshot(state.db, tracker, { now: NOW, timeZone: TZ }),
					);
				const offeredCards = (
					items: Awaited<ReturnType<typeof session>>["items"],
				) => items.flatMap((i) => (i.kind === "card" ? [i.card.id] : []));

				const before = await session();
				expect(before.items.filter((i) => i.kind === "drill")).toHaveLength(1);
				for (const id of drillCards)
					expect(offeredCards(before.items)).not.toContain(id);

				await answer(
					state.db,
					{
						topic: D,
						block: "checkout",
						answer: { kind: "drill", choices: BEST },
					},
					{ startedBy: "mcp", now: NOW },
				);
				const afterMcp = await session();
				for (const id of drillCards)
					expect(offeredCards(afterMcp.items)).not.toContain(id);

				await answer(
					state.db,
					{
						topic: D,
						block: "checkout",
						answer: { kind: "drill", choices: BEST },
					},
					{ startedBy: "page", now: NOW },
				);
				const after = await session();
				for (const id of drillCards)
					expect(offeredCards(after.items)).toContain(id);
				// Aced just now: the drill itself is not offered again for 30 days.
				expect(after.items.filter((i) => i.kind === "drill")).toEqual([]);
				const drillCard = after.items.find(
					(i) => i.kind === "card" && i.card.id === drillCards[0],
				);
				expect(drillCard?.why[0]?.text).toContain("Managing Incidents");
			});

			test("the drill session item carries its dataset, cards and source", async () => {
				const { drill } = await seed();
				const snapshot = await loadSnapshot(state.db, tracker, {
					now: NOW,
					timeZone: TZ,
				});
				const item = nextSession(12, snapshot).items.find(
					(i) => i.kind === "drill",
				);
				expect(item).toMatchObject({
					kind: "drill",
					topic: D,
					block: "checkout",
					pageVersion: 1,
					dataset: exampleDataset,
					last: null,
				});
				if (item?.kind !== "drill") throw new Error("no drill");
				expect(item.props.title).toBe(exampleDrill.title);
				expect(item.cards.map((c) => c.id)).toEqual(
					drill.cards.map((c) => c.id),
				);
				expect(item.source?.id).toBe(drill.source);
			});
		});
	},
);
