// Playlists and readings in the session and in mastery, over literal
// snapshots. See "4. Session and mastery" in docs/designs/study-st4.md and
// slices A and C of docs/designs/study-st4-video.md.
import { examplePage, examplePlaylists } from "@exporter/blocks";
import { describe, expect, test } from "vitest";
import { home } from "./home.ts";
import { masteryOf, pageResults } from "./mastery.ts";
import { progress } from "./progress.ts";
import {
	itemMinutes,
	nextSession,
	playlistMinutes,
	readingMinutes,
	type SessionItem,
} from "./session.ts";
import type { BlockResult } from "./snapshot.ts";
import {
	type BlockSpec,
	NOW,
	pageOf,
	snapshotOf,
	topicOf,
} from "./testsnapshot.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests edit arbitrary JSON
type Json = any;

const result = (correct: boolean | null, extra: Partial<BlockResult> = {}) => ({
	correct,
	at: NOW,
	...extra,
});
const tick = (watched: boolean) => result(null, { watched });

const session = (
	minutes: number,
	page: BlockSpec[],
	latest: Record<string, BlockResult> = {},
) =>
	nextSession(
		minutes,
		snapshotOf({ topics: [topicOf("topic-t", { page, latest })] }),
	);
const video = (item: SessionItem) =>
	item.kind === "clip" || item.kind === "playlist";
const playlists = (items: SessionItem[]) =>
	items.flatMap((i) => (i.kind === "playlist" ? [i] : []));

describe("mastery counts playlist checks, not readings or plain items", () => {
	const spec: BlockSpec[] = [
		{ playlist: "stops", key: "stops" },
		{ playlist: "per-clip", key: "steps" },
		{ playlist: "plain", key: "watch" },
		{ reading: true, key: "reading" },
		{ check: "choice", key: "c" },
	];

	test("pageResults lists stops, per-clip checks and Check blocks in page order", () => {
		const latest = new Map<string, BlockResult>([
			["stops#inject", result(true)],
			["stops#export", result(false)],
			["steps#zero-code-q", result(true)],
			["watch#intro", tick(true)],
			["reading#product", result(true)],
		]);
		expect(pageResults(pageOf("topic-t", spec), latest)).toEqual({
			checks: [true, false, true, null, null],
			drills: [],
		});
	});

	test("masteryOf over them is right answers over all five", () => {
		const { checks } = pageResults(
			pageOf("topic-t", spec),
			new Map<string, BlockResult>([
				["stops#inject", result(true)],
				["stops#export", result(false)],
				["steps#zero-code-q", result(true)],
				["reading#product", result(true)],
			]),
		);
		expect(masteryOf([], checks, [], NOW)).toBeCloseTo(2 / 5, 10);
		// A reading check alone is no evidence.
		expect(
			masteryOf(
				[],
				pageResults(
					pageOf("topic-t", spec),
					new Map([["reading#product", result(true)]]),
				).checks,
				[],
				NOW,
			),
		).toBeNull();
	});
});

describe("minutes", () => {
	test("playlistMinutes follows the formulas on the examples", () => {
		const { stops } = examplePlaylists;
		// Stops: the whole clip (700 s) plus its checks (choice 1, order 1.5).
		expect(playlistMinutes(stops, { mode: "stops" })).toBeCloseTo(
			700 / 60 + 2.5,
			10,
		);
		const perClip = examplePlaylists["per-clip"];
		// Per-clip: the item's clip plus its checks.
		expect(
			playlistMinutes(perClip, { mode: "per-clip", item: "zero-code" }),
		).toBeCloseTo(210 / 60 + 1, 10);
		expect(
			playlistMinutes(perClip, { mode: "per-clip", item: "manual" }),
		).toBeCloseTo(300 / 60 + 1.5, 10);
		const plain = examplePlaylists.plain;
		// Plain: the clip plus half a minute.
		expect(
			playlistMinutes(plain, { mode: "plain", item: "intro" }),
		).toBeCloseTo(177 / 60 + 0.5, 10);
		expect(
			playlistMinutes(plain, { mode: "plain", item: "agents" }),
		).toBeCloseTo(210 / 60 + 0.5, 10);
		expect(playlistMinutes(plain, { mode: "plain", item: "none" })).toBe(0);
	});

	test("readingMinutes is the passage at 1,000 characters a minute (at least one) plus its checks", () => {
		const reading = examplePage.elements["tracing-reading"];
		if (reading?.type !== "Reading") throw new Error("no reading");
		const { passage } = reading.props;
		expect(passage.length).toBeLessThan(1000);
		// One choice check: 1 minute of reading, 1 of check.
		expect(readingMinutes(reading.props)).toBe(2);
		const long = { ...reading.props, passage: "x".repeat(1200) };
		expect(readingMinutes(long)).toBeCloseTo(1.2 + 1, 10);
	});
});

describe("allowances", () => {
	const rich: BlockSpec[] = [
		{ playlist: "plain", key: "watch" },
		{ playlist: "per-clip", key: "steps" },
		{ clip: 4, key: "clip" },
		{ reading: true, key: "reading" },
		{ check: "choice", key: "c" },
	];
	const count = (items: SessionItem[], f: (i: SessionItem) => boolean) =>
		items.filter(f).length;

	test("5 minutes: no video item and no reading", () => {
		const { items } = session(5, rich);
		expect(count(items, video)).toBe(0);
		expect(count(items, (i) => i.kind === "reading")).toBe(0);
		expect(items.map((i) => i.kind)).toEqual(["check"]);
	});

	test("12 minutes: at most one video item and one reading", () => {
		const { items } = session(12, rich);
		expect(count(items, video)).toBe(1);
		expect(count(items, (i) => i.kind === "reading")).toBe(1);
	});

	test("30 minutes: at most two video items and one reading", () => {
		const { items } = session(30, rich);
		expect(count(items, video)).toBe(2);
		expect(count(items, (i) => i.kind === "reading")).toBe(1);
	});

	test("a reading comes after video items and before checks", () => {
		const { items } = session(30, [
			{ check: "choice", key: "c" },
			{ reading: true, key: "reading" },
			{ playlist: "plain", key: "watch" },
		]);
		expect(items.map((i) => i.kind)).toEqual(["playlist", "reading", "check"]);
	});

	test("the same snapshot gives the same items", () => {
		const snapshot = snapshotOf({
			topics: [topicOf("topic-t", { page: rich })],
		});
		expect(nextSession(30, snapshot)).toEqual(nextSession(30, snapshot));
	});

	test("itemMinutes of the offered parts match the formulas", () => {
		const { items } = session(30, [
			{ playlist: "plain", key: "watch" },
			{ reading: true, key: "reading" },
		]);
		expect(items.map(itemMinutes)).toEqual([177 / 60 + 0.5, 2]);
	});
});

describe("stops", () => {
	const page: BlockSpec[] = [{ playlist: "stops", key: "stops" }];

	test("offered while a stop is undone, with the answered stops done", () => {
		const fresh = playlists(session(30, page).items);
		expect(fresh).toHaveLength(1);
		expect(fresh[0]).toMatchObject({ part: { mode: "stops" }, done: [] });
		const half = playlists(
			session(30, page, { "stops#inject": result(false) }).items,
		);
		expect(half[0]).toMatchObject({
			part: { mode: "stops" },
			done: ["inject"],
		});
	});

	test("not offered once every stop is answered, a wrong one included", () => {
		expect(
			session(30, page, {
				"stops#inject": result(true),
				"stops#export": result(false),
			}).items,
		).toEqual([]);
	});

	test("its failed stops appear in progress", () => {
		const topic = topicOf("topic-t", {
			page,
			latest: { "stops#export": result(false) },
		});
		expect(
			progress(snapshotOf({ topics: [topic] }))[0]?.failedChecks,
		).toMatchObject([{ block: "stops", item: "export" }]);
	});
});

describe("per-clip", () => {
	const page: BlockSpec[] = [{ playlist: "per-clip", key: "steps" }];
	const offered = (
		latest: Record<string, BlockResult>,
		edit?: (doc: Json) => void,
	) => {
		const topic = topicOf("topic-t", { page, latest });
		if (edit) edit(topic.page?.document);
		const found = playlists(
			nextSession(30, snapshotOf({ topics: [topic] })).items,
		);
		return found.map((p) => (p.part as { item?: string }).item);
	};
	const third = (doc: Json) => {
		const { items } = doc.elements.steps.props;
		const copy = structuredClone(items[1]);
		copy.key = "third";
		copy.clip.start = 1000;
		copy.clip.end = 1100;
		copy.checks[0].key = "third-q";
		items.push(copy);
	};

	test("offers the first item whose checks are not all answered", () => {
		expect(offered({})).toEqual(["zero-code"]);
		expect(offered({ "steps#zero-code-q": result(false) })).toEqual(["manual"]);
		expect(
			offered({
				"steps#zero-code-q": result(true),
				"steps#manual-q": result(true),
			}),
		).toEqual([]);
	});

	test("a page whose item-2 check keys changed still offers item 2", () => {
		expect(
			offered({ "steps#zero-code-q": result(true) }, (doc) => {
				doc.elements.steps.props.items[1].checks[0].key = "manual-q2";
			}),
		).toEqual(["manual"]);
	});

	test("item 3 never comes before item 2 is done", () => {
		expect(offered({ "steps#zero-code-q": result(true) }, third)).toEqual([
			"manual",
		]);
		expect(
			offered(
				{ "steps#zero-code-q": result(true), "steps#third-q": result(true) },
				third,
			),
		).toEqual(["manual"]);
		expect(
			offered(
				{ "steps#zero-code-q": result(true), "steps#manual-q": result(false) },
				third,
			),
		).toEqual(["third"]);
	});
});

describe("plain", () => {
	const page: BlockSpec[] = [{ playlist: "plain", key: "watch" }];
	const offered = (latest: Record<string, BlockResult>) =>
		playlists(session(30, page, latest).items).map(
			(p) => (p.part as { item?: string }).item,
		);

	test("item 2 follows a ticked item 1; an untick brings item 1 back", () => {
		expect(offered({})).toEqual(["intro"]);
		expect(offered({ "watch#intro": tick(true) })).toEqual(["agents"]);
		expect(offered({ "watch#intro": tick(false) })).toEqual(["intro"]);
		expect(
			offered({ "watch#intro": tick(true), "watch#agents": tick(true) }),
		).toEqual([]);
	});
});

describe("readings", () => {
	const page: BlockSpec[] = [{ reading: true, key: "reading" }];

	test("offered until all its checks are answered", () => {
		const fresh = session(12, page).items;
		expect(fresh).toMatchObject([
			{ kind: "reading", block: "reading", done: [] },
		]);
		expect(
			session(12, page, { "reading#product": result(false) }).items,
		).toEqual([]);
	});

	test("home previews count it, and playlists under clips", () => {
		const snapshot = snapshotOf({
			topics: [
				topicOf("topic-t", {
					page: [...page, { playlist: "plain", key: "watch" }],
				}),
			],
		});
		const view = home(snapshot, []);
		expect(view.previews[5]).toMatchObject({ readings: 0, clips: 0 });
		expect(view.previews[12]).toMatchObject({ readings: 1, clips: 1 });
		expect(home(snapshot, [])).toEqual(view);
	});
});
