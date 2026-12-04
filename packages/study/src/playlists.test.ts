// ST4 playlists and readings against Postgres: the page gates, the FOSDEM and
// InfoQ source rules, answers by item, and their effect on progress and
// mastery. See slices A and C of docs/designs/study-st4-video.md and section 4
// of docs/designs/study-st4.md.
import { attemptKey, checkPage, STOPS_CLIP } from "@exporter/blocks";
import { describe, expect, test } from "vitest";
import { answer } from "./attempts.ts";
import {
	FIXTURE_SOURCES,
	fixturePlaylists,
	fixtureReading,
} from "./fixtures.ts";
import { latestAttempts, topicMastery } from "./mastery.ts";
import { getPage, putPage } from "./pages.ts";
import { progress } from "./progress.ts";
import { StudyRefusal } from "./refusal.ts";
import { loadSnapshot } from "./snapshot.ts";
import { listSources, putSources } from "./sources.ts";
import type { StartedBy } from "./tables.ts";
import {
	databaseUrl,
	fakeTracker,
	seedFixtures,
	TZ,
	useDatabase,
} from "./testdb.ts";

const NOW = new Date("2026-12-02T12:00:00Z");
const LATER = new Date("2026-12-02T13:00:00Z");
const K = "k8s-networking";
const S = "sql-indexes";
const SLUG =
	"fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation";
const SESSION = "6f1c2a7e-8a4b-4c1e-9d2f-0a1b2c3d4e5f";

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

/** A passage of exactly `n` characters. */
const passage = (n: number) =>
	`${"Paging wakes you up. ".repeat(80)}`.slice(0, n);

describe.skipIf(!databaseUrl)("playlists and readings (Postgres)", () => {
	const state = useDatabase();
	const tracker = fakeTracker();
	const as = (startedBy: StartedBy, now = NOW) => ({
		startedBy,
		now,
		timeZone: TZ,
	});
	const cli = as("cli");
	const OTEL = {
		url: "https://opentelemetry.io/docs/concepts/signals/traces/",
		title: "OpenTelemetry docs: Traces",
		tier: "primary" as const,
	};

	async function seed() {
		const seeded = await seedFixtures(state.db, tracker, NOW);
		const all = await listSources(state.db);
		const infoq = all.find((s) => s.url.includes("infoq.com"))?.id as number;
		const [otelRow] = await putSources(state.db, [OTEL], NOW);
		const otel = (otelRow as { id: number }).id;
		const ids = { ...seeded.sources, infoq, otel };
		/** The fixture page with the three playlists, the reading and their sources. */
		const doc = (): Json => {
			const d: Json = structuredClone(seeded.document);
			const lists = fixturePlaylists({ primary: otel, video: ids.video });
			d.elements["otel-stops"] = lists.stops;
			d.elements["otel-steps"] = lists["per-clip"];
			d.elements["otel-watch"] = lists.plain;
			d.elements.tracing = fixtureReading({ reading: infoq });
			const children: string[] = d.elements.page.children;
			children.splice(
				children.indexOf("sources"),
				0,
				"otel-stops",
				"otel-steps",
				"otel-watch",
				"tracing",
			);
			d.elements.sources.props.items.push(otel, infoq);
			return d;
		};
		const put = (document: unknown, topic = K, options = cli) =>
			putPage(state.db, tracker, { topic, document }, options);
		const read = (topic = K) =>
			getPage(state.db, tracker, { topic }, { now: NOW, timeZone: TZ });
		return { ...seeded, ids, doc, put, read };
	}

	/** The stored fixture page plus the playlists and the reading. */
	async function seedFull() {
		const s = await seed();
		await s.put(s.doc());
		return s;
	}

	const rows = () =>
		state.client`select block_key, item, kind, correct, answer, session_id from study_attempts order by id`;

	describe("the fixture page with playlists and a reading", () => {
		test("is accepted, and getPage lists every video by attempt key", async () => {
			const { doc, put, read } = await seed();
			expect(checkPage(doc()).ok).toBe(true);
			await put(doc());
			const page = await read();
			expect(page.version).toBe(2);
			const media = (room: string) => {
				const base = `https://video.fosdem.org/2025/${room}/${SLUG}`;
				return {
					year: 2025,
					talkUrl: `https://archive.fosdem.org/2025/schedule/event/${SLUG}`,
					webm: `${base}.av1.webm`,
					mp4: `${base}.mp4`,
					vtt: `${base}.vtt`,
				};
			};
			expect(Object.keys(page.videos).sort()).toEqual(
				[
					"kube-proxy",
					attemptKey("otel-stops", STOPS_CLIP),
					"otel-steps#zero-code",
					"otel-steps#manual",
					"otel-watch#intro",
					"otel-watch#agents",
				].sort(),
			);
			for (const video of Object.values(page.videos))
				expect(video).toEqual(media("ud2120"));
			expect(page.videos["otel-stops#clip"]?.webm).toBe(
				`https://video.fosdem.org/2025/ud2120/${SLUG}.av1.webm`,
			);
		});
	});

	describe("sources", () => {
		test("fosdem.org talk pages are stored at the archive address, one row", async () => {
			const { ids } = await seed();
			const before = (await listSources(state.db)).length;
			const slug = "fosdem-2025-9999-another-talk";
			const [a] = await putSources(
				state.db,
				[
					{
						url: `https://fosdem.org/2025/schedule/event/${slug}/`,
						title: "Another",
						tier: "curated",
					},
				],
				NOW,
			);
			expect(a?.url).toBe(
				`https://archive.fosdem.org/2025/schedule/event/${slug}`,
			);
			const [b] = await putSources(
				state.db,
				[
					{
						url: `https://archive.fosdem.org/2025/schedule/event/${slug}`,
						title: "Another",
						tier: "curated",
					},
				],
				NOW,
			);
			expect(b?.id).toBe(a?.id);
			expect(await listSources(state.db)).toHaveLength(before + 1);
			// The fixture's own talk, put in the fosdem.org form, is the same row.
			const [same] = await putSources(
				state.db,
				[
					{
						url: `https://fosdem.org/2025/schedule/event/${SLUG}/`,
						title: "Talk",
						tier: "curated",
					},
				],
				NOW,
			);
			expect(same?.id).toBe(ids.video);
		});

		test("a talk page without a slug or with a bad one is invalid_url", async () => {
			await seed();
			for (const url of [
				"https://archive.fosdem.org/2025/schedule/event/",
				"https://fosdem.org/2025/schedule/event/bad slug!",
			]) {
				expect(
					await codes(
						putSources(state.db, [{ url, title: "t", tier: "curated" }], NOW),
						"sources_refused",
					),
					url,
				).toEqual(["invalid_url"]);
			}
		});

		test("a talk page is curated at most: primary is tier_not_allowed, curated is accepted", async () => {
			await seed();
			const talks = [
				"https://archive.fosdem.org/2025/schedule/event/fosdem-2025-1111-primary-try",
				"https://www.infoq.com/presentations/observability-layers",
			];
			for (const url of talks) {
				expect(
					await codes(
						putSources(state.db, [{ url, title: "t", tier: "primary" }], NOW),
						"sources_refused",
					),
					url,
				).toEqual(["tier_not_allowed"]);
				const [row] = await putSources(
					state.db,
					[{ url, title: "t", tier: "curated" }],
					NOW,
				);
				expect(row?.tier).toBe("curated");
			}
		});

		test("source_in_use: a stop check's source cannot go curated, nor a reading's source anecdotal", async () => {
			const { put, doc } = await seed();
			await put(doc());
			const primary = await refusal(
				putSources(state.db, [{ ...OTEL, tier: "curated" }], NOW),
			);
			expect(primary.reason).toBe("sources_refused");
			expect(primary.problems.map((p) => p.code)).toEqual(["source_in_use"]);
			expect(primary.problems[0]?.message).toContain("otel-stops");
			const infoq = FIXTURE_SOURCES[5] as (typeof FIXTURE_SOURCES)[number];
			const reading = await refusal(
				putSources(state.db, [{ ...infoq, tier: "anecdotal" }], NOW),
			);
			expect(reading.problems.map((p) => p.code)).toEqual(["source_in_use"]);
			expect(reading.problems[0]?.message).toContain("tracing");
		});
	});

	describe("playlist gates", () => {
		test("a stop check citing a curated source is source_tier", async () => {
			const { put, doc, ids } = await seed();
			const d = doc();
			d.elements["otel-stops"].props.stops[0].source = ids.blog;
			d.elements.sources.props.items.push(ids.blog);
			expect(await codes(put(d))).toEqual(["source_tier"]);
		});

		test("a playlist clip citing an anecdotal source is source_tier", async () => {
			const { put, doc, ids } = await seed();
			const d = doc();
			d.elements["otel-watch"].props.items[0].clip.source = ids.forum;
			d.elements.sources.props.items.push(ids.forum);
			const found = await codes(put(d));
			expect(found).toContain("source_tier");
		});

		test("a playlist clip citing the blog is clip_not_fosdem", async () => {
			const { put, doc, ids } = await seed();
			const d = doc();
			d.elements["otel-watch"].props.items[0].clip.source = ids.blog;
			d.elements.sources.props.items.push(ids.blog);
			expect(await codes(put(d))).toEqual(["clip_not_fosdem"]);
		});

		test("a playlist clip of a 2024 talk is clip_no_subtitles", async () => {
			const { put, doc } = await seed();
			const [old] = await putSources(
				state.db,
				[
					{
						url: "https://archive.fosdem.org/2024/schedule/event/old-talk",
						title: "Old talk (FOSDEM 2024)",
						tier: "curated",
					},
				],
				NOW,
			);
			const d = doc();
			d.elements["otel-steps"].props.items[0].clip.source = old?.id;
			d.elements.sources.props.items.push(old?.id);
			expect(await codes(put(d))).toEqual(["clip_no_subtitles"]);
		});

		test("a playlist check's source missing from Sources is source_not_on_page", async () => {
			const { put, doc, ids } = await seed();
			const d = doc();
			d.elements["otel-steps"].props.items[0].checks[0].source = ids.sql;
			expect(await codes(put(d))).toEqual(["source_not_on_page"]);
		});

		test("a per-clip item's own why that does not resolve is ref_unresolved", async () => {
			const { put, doc } = await seed();
			const d = doc();
			d.elements["otel-steps"].props.items[1].why = {
				kind: "demand",
				ref: "topic:k8s-networking/demand",
			};
			expect(await codes(put(d))).toEqual(["ref_unresolved"]);
		});
	});

	describe("reading gates", () => {
		const reading = (d: Json, key: string, n: number, source: number) => {
			const r = structuredClone(d.elements.tracing);
			r.props.source = source;
			r.props.why = { kind: "source", ref: `source:${source}` };
			r.props.passage = passage(n);
			d.elements[key] = r;
			d.elements.page.children.splice(
				d.elements.page.children.indexOf("sources"),
				0,
				key,
			);
		};

		test("a reading citing the blog is reading_host", async () => {
			const { put, doc, ids } = await seed();
			const d = doc();
			d.elements.tracing.props.source = ids.blog;
			d.elements.tracing.props.why = {
				kind: "source",
				ref: `source:${ids.blog}`,
			};
			d.elements.sources.props.items.push(ids.blog);
			expect(await codes(put(d))).toEqual(["reading_host"]);
		});

		test("a reading citing an anecdotal source is source_tier", async () => {
			const { put, doc, ids } = await seed();
			const d = doc();
			d.elements.tracing.props.source = ids.forum;
			d.elements.tracing.props.why = {
				kind: "source",
				ref: `source:${ids.forum}`,
			};
			d.elements.sources.props.items.push(ids.forum);
			expect(await codes(put(d))).toContain("source_tier");
		});

		test("three readings of one source on a page are reading_source_overused", async () => {
			const { put, doc, ids } = await seed();
			const d = doc();
			reading(d, "tracing-2", 300, ids.infoq);
			reading(d, "tracing-3", 300, ids.infoq);
			expect(await codes(put(d))).toEqual(["reading_source_overused"]);
		});

		test("more than 2,000 characters of one source on a page is reading_source_overused", async () => {
			const { put, doc, ids } = await seed();
			const d = doc();
			d.elements.tracing.props.passage = passage(1100);
			reading(d, "tracing-2", 1100, ids.infoq);
			expect(await codes(put(d))).toEqual(["reading_source_overused"]);
			// 1,000 + 1,000 is exactly the limit and passes.
			d.elements.tracing.props.passage = passage(1000);
			d.elements["tracing-2"].props.passage = passage(1000);
			await put(d);
		});

		test("one refusal lists every cap a source breaks: three readings, over 2,000 on the page and over 3,000 in all", async () => {
			const { put, doc, ids } = await seed();
			const d = doc();
			d.elements.tracing.props.passage = passage(1100);
			reading(d, "tracing-2", 1100, ids.infoq);
			reading(d, "tracing-3", 1100, ids.infoq);
			const error = await put(d).then(
				() => undefined,
				(e: unknown) => e as StudyRefusal,
			);
			const overused = (error?.problems ?? []).filter(
				(p) => p.code === "reading_source_overused",
			);
			expect(overused.map((p) => p.message)).toEqual([
				expect.stringContaining("3 readings"),
				expect.stringContaining("3300 characters"),
				expect.stringContaining("3300 characters"),
			]);
		});

		test("more than 3,000 characters of one source across pages is refused on the second write", async () => {
			const { put, doc, ids } = await seed();
			const d = doc();
			d.elements.tracing.props.passage = passage(1200);
			await put(d);
			const sqlPage = (lengths: number[]): Json => {
				const why = { kind: "source", ref: `source:${ids.sql}` };
				const elements: Json = {
					page: {
						type: "Page",
						props: { topic: S, title: "SQL indexes" },
						children: [
							"summary",
							...lengths.map((_, i) => `quote-${i}`),
							"sources",
						],
					},
					summary: {
						type: "Summary",
						props: {
							topic: S,
							why,
							lines: [
								"A B-tree is the default index.",
								"An index-only scan can skip the table.",
								"A partial index covers the rows its WHERE clause matches.",
							],
						},
					},
					sources: {
						type: "Sources",
						props: { items: [ids.sql, ids.infoq] },
					},
				};
				lengths.forEach((n, i) => {
					const r = structuredClone(d.elements.tracing);
					r.props.topic = S;
					r.props.source = ids.infoq;
					r.props.why = { kind: "source", ref: `source:${ids.infoq}` };
					r.props.passage = passage(n);
					elements[`quote-${i}`] = r;
				});
				return { root: "page", elements };
			};
			// This page alone: 2,000 (at the limit). With the other page's 1,200: 3,200.
			expect(await codes(put(sqlPage([1000, 1000]), S))).toEqual([
				"reading_source_overused",
			]);
			// One reading of 1,000 brings the total to 2,200: accepted.
			await put(sqlPage([1000]), S);
			expect(
				(
					await getPage(
						state.db,
						tracker,
						{ topic: S },
						{ now: NOW, timeZone: TZ },
					)
				).version,
			).toBe(1);
		});
	});

	describe("answers by item", () => {
		const base = (block: string, item?: string) => ({
			topic: K,
			block,
			...(item === undefined ? {} : { item }),
		});
		const page = { startedBy: "page" as const, now: NOW };

		test("a stop answer is recorded with its item and its check kind", async () => {
			await seedFull();
			const result = await answer(
				state.db,
				{
					...base("otel-stops", "inject"),
					answer: { kind: "choice", choice: 0 },
				},
				page,
			);
			expect(result).toMatchObject({ recorded: true });
			expect(result.verdict).toMatchObject({ kind: "choice", correct: true });
			expect(await rows()).toMatchObject([
				{
					block_key: "otel-stops",
					item: "inject",
					kind: "choice",
					correct: true,
				},
			]);
			await answer(
				state.db,
				{
					...base("otel-stops", "export"),
					answer: { kind: "order", order: [0, 1, 2] },
				},
				page,
			);
			expect((await rows())[1]).toMatchObject({
				item: "export",
				kind: "order",
			});
		});

		test("a per-clip check answer is recorded with its item", async () => {
			await seedFull();
			await answer(
				state.db,
				{
					...base("otel-steps", "manual-q"),
					answer: { kind: "numeric", text: "1" },
				},
				page,
			);
			expect(await rows()).toMatchObject([
				{
					block_key: "otel-steps",
					item: "manual-q",
					kind: "numeric",
					correct: true,
				},
			]);
		});

		test("a plain tick and then an untick are recorded as clip attempts, the latest winning", async () => {
			const { read } = await seedFull();
			await answer(
				state.db,
				{
					...base("otel-watch", "intro"),
					answer: { kind: "clip", watched: true },
				},
				page,
			);
			const page1 = await read();
			expect(page1.lastAttempts["otel-watch#intro"]).toBeDefined();
			await answer(
				state.db,
				{
					...base("otel-watch", "intro"),
					answer: { kind: "clip", watched: false },
				},
				{ startedBy: "page", now: LATER },
			);
			expect(await rows()).toMatchObject([
				{
					block_key: "otel-watch",
					item: "intro",
					kind: "clip",
					answer: { watched: true },
				},
				{
					block_key: "otel-watch",
					item: "intro",
					kind: "clip",
					answer: { watched: false },
				},
			]);
			const [latest] = (await latestAttempts(state.db, [1])).filter(
				(a) => a.blockKey === "otel-watch",
			);
			expect(latest).toMatchObject({ item: "intro", watched: false });
		});

		test("tick, untick, tick in one session: one row that holds the latest tick, each call recorded", async () => {
			await seedFull();
			const input = (watched: boolean) => ({
				...base("otel-watch", "intro"),
				session: SESSION,
				answer: { kind: "clip", watched } as const,
			});
			const first = await answer(state.db, input(true), page);
			const off = await answer(state.db, input(false), {
				startedBy: "page",
				now: LATER,
			});
			expect(off).toMatchObject({ recorded: true, attemptId: first.attemptId });
			expect(await rows()).toMatchObject([
				{ item: "intro", kind: "clip", answer: { watched: false } },
			]);
			let [latest] = (await latestAttempts(state.db, [1])).filter(
				(a) => a.blockKey === "otel-watch",
			);
			expect(latest).toMatchObject({ item: "intro", watched: false });
			await answer(state.db, input(true), page);
			expect(await rows()).toMatchObject([
				{ item: "intro", kind: "clip", answer: { watched: true } },
			]);
			[latest] = (await latestAttempts(state.db, [1])).filter(
				(a) => a.blockKey === "otel-watch",
			);
			expect(latest).toMatchObject({ item: "intro", watched: true });
		});

		test("a retry in the same session records once; two stops in one session record two rows", async () => {
			await seedFull();
			const input = {
				...base("otel-stops", "inject"),
				session: SESSION,
				answer: { kind: "choice", choice: 0 } as const,
			};
			const first = await answer(state.db, input, page);
			const retry = await answer(state.db, input, page);
			expect(retry.attemptId).toBe(first.attemptId);
			expect(retry.recorded).toBe(true);
			expect(await rows()).toHaveLength(1);
			const second = await answer(
				state.db,
				{
					...input,
					item: "export",
					answer: { kind: "order", order: [0, 1, 2] },
				},
				page,
			);
			expect(second.attemptId).not.toBe(first.attemptId);
			expect(await rows()).toHaveLength(2);
		});

		test("item_unknown: no item, a foreign item, and a per-clip item key", async () => {
			await seedFull();
			const choice = { kind: "choice", choice: 0 } as const;
			for (const [block, item] of [
				["otel-stops", undefined],
				["otel-stops", "nope"],
				["otel-stops", "zero-code-q"],
				["otel-steps", "zero-code"],
				["otel-watch", "nope"],
			] as const) {
				expect(
					await codes(
						answer(state.db, { ...base(block, item), answer: choice }, page),
						"bad_answer",
					),
					`${block}/${item}`,
				).toEqual(["item_unknown"]);
			}
			expect(await rows()).toEqual([]);
		});

		test("wrong_kind: a clip answer to a stop, a choice answer to a plain item", async () => {
			await seedFull();
			expect(
				await codes(
					answer(
						state.db,
						{
							...base("otel-stops", "inject"),
							answer: { kind: "clip", watched: true },
						},
						page,
					),
					"bad_answer",
				),
			).toEqual(["wrong_kind"]);
			expect(
				await codes(
					answer(
						state.db,
						{
							...base("otel-watch", "intro"),
							answer: { kind: "choice", choice: 0 },
						},
						page,
					),
					"bad_answer",
				),
			).toEqual(["wrong_kind"]);
			expect(await rows()).toEqual([]);
		});

		test("a reading check answer is recorded with its item; without one it is item_unknown", async () => {
			await seedFull();
			const result = await answer(
				state.db,
				{
					...base("tracing", "product"),
					answer: { kind: "choice", choice: 0 },
				},
				page,
			);
			expect(result.verdict).toMatchObject({ correct: true });
			expect(await rows()).toMatchObject([
				{
					block_key: "tracing",
					item: "product",
					kind: "choice",
					correct: true,
				},
			]);
			expect(
				await codes(
					answer(
						state.db,
						{ ...base("tracing"), answer: { kind: "choice", choice: 0 } },
						page,
					),
					"bad_answer",
				),
			).toEqual(["item_unknown"]);
		});

		test("an AI caller gets the verdict and nothing is stored", async () => {
			await seedFull();
			const stop = await answer(
				state.db,
				{
					...base("otel-stops", "inject"),
					answer: { kind: "choice", choice: 0 },
				},
				{ startedBy: "mcp", now: NOW },
			);
			const read = await answer(
				state.db,
				{
					...base("tracing", "product"),
					answer: { kind: "choice", choice: 1 },
				},
				{ startedBy: "mcp", now: NOW },
			);
			expect(stop).toMatchObject({ recorded: false, attemptId: null });
			expect(stop.verdict).toMatchObject({ correct: true });
			expect(read).toMatchObject({ recorded: false, attemptId: null });
			expect(read.verdict).toMatchObject({ correct: false });
			expect(await rows()).toEqual([]);
		});
	});

	describe("progress and mastery", () => {
		const page = { startedBy: "page" as const, now: NOW };
		const snapshotOf = () =>
			loadSnapshot(state.db, tracker, { now: NOW, timeZone: TZ });

		test("a wrong stop answer lists its item in failedChecks", async () => {
			await seedFull();
			await answer(
				state.db,
				{
					topic: K,
					block: "otel-stops",
					item: "inject",
					answer: { kind: "choice", choice: 1 },
				},
				page,
			);
			const [k8s] = progress(await snapshotOf(), K);
			expect(k8s?.failedChecks).toEqual([
				{
					block: "otel-stops",
					item: "inject",
					kind: "choice",
					prompt: expect.any(String),
					lastAt: NOW,
				},
			]);
		});

		test("mastery moves with a right stop answer and not with a reading check, a tick or a wrong reading answer", async () => {
			const { ids } = await seedFull();
			const topic = (
				await state.client`select id from study_topics where slug = ${K}`
			)[0]?.id as number;
			expect(await topicMastery(state.db, topic, NOW)).toBeNull();
			await answer(
				state.db,
				{
					topic: K,
					block: "otel-stops",
					item: "inject",
					answer: { kind: "choice", choice: 0 },
				},
				page,
			);
			// 8 live cards (new, 0) and 7 checks: three blocks, two stops, two per-clip checks.
			const after = await topicMastery(state.db, topic, NOW);
			expect(after).toBeCloseTo(1 / 15, 10);
			await answer(
				state.db,
				{
					topic: K,
					block: "tracing",
					item: "product",
					answer: { kind: "choice", choice: 0 },
				},
				page,
			);
			await answer(
				state.db,
				{
					topic: K,
					block: "otel-watch",
					item: "intro",
					answer: { kind: "clip", watched: true },
				},
				page,
			);
			expect(await topicMastery(state.db, topic, NOW)).toBeCloseTo(1 / 15, 10);
			const [k8s] = progress(await snapshotOf(), K);
			expect(k8s?.mastery).toBeCloseTo(1 / 15, 10);
			expect(ids.infoq).toBeGreaterThan(0);
		});
	});
});
