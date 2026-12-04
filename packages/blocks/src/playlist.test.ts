import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { checkPage, checkProps, type PlaylistProps } from "./page.ts";
import { playlistState } from "./playlist.ts";
import { examplePage, examplePlaylists } from "./rules.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests edit arbitrary JSON
type Json = any;

/** The example page with `props` as one more block, "pl". */
function withBlock(type: string, props: unknown): Json {
	const doc: Json = structuredClone(examplePage);
	doc.elements.pl = { type, props: structuredClone(props) };
	doc.elements.page.children.push("pl");
	return doc;
}
const playlist = (mode: PlaylistProps["mode"]): Json =>
	structuredClone(examplePlaylists[mode]);
const reading = (): Json =>
	structuredClone(examplePage.elements["tracing-reading"]?.props);

function codes(doc: unknown): string[] {
	const result = checkPage(doc);
	return result.ok ? [] : result.problems.map((p) => p.code);
}

describe("the split of Check into parts", () => {
	test("the JSON Schema of checkProps is the stored one (regenerated on purpose when a kind is added), field order included", () => {
		const before = readFileSync(
			new URL("./check-props.schema.json", import.meta.url),
			"utf8",
		);
		expect(JSON.stringify(z.toJSONSchema(checkProps))).toBe(
			JSON.stringify(JSON.parse(before)),
		);
	});
});

describe("Clip", () => {
	test("the room is lower-case letters and digits, 2 to 24", () => {
		for (const room of ["ud2120", "k1105", "h2215"]) {
			const doc: Json = structuredClone(examplePage);
			doc.elements["otel-clip"].props.room = room;
			expect(codes(doc), room).toEqual([]);
		}
		for (const room of ["UD2120", "ud2.120", "u", "ud-2120", "x".repeat(25)]) {
			const doc: Json = structuredClone(examplePage);
			doc.elements["otel-clip"].props.room = room;
			expect(codes(doc), room).toEqual(["invalid_block"]);
		}
	});

	test("room and speakers are required", () => {
		for (const field of ["room", "speakers"]) {
			const doc: Json = structuredClone(examplePage);
			delete doc.elements["otel-clip"].props[field];
			expect(codes(doc), field).toEqual(["invalid_block"]);
		}
	});
});

describe("Playlist: the three modes", () => {
	test("each mode's example passes and the input comes back", () => {
		for (const mode of ["stops", "per-clip", "plain"] as const) {
			const doc = withBlock("Playlist", playlist(mode));
			const result = checkPage(doc);
			expect(result.ok, mode).toBe(true);
			if (result.ok) expect(result.document).toBe(doc);
		}
	});

	test("a stops playlist with items, a plain item with checks and a per-clip item without checks are invalid_block", () => {
		const stops = playlist("stops");
		stops.items = playlist("plain").items;
		expect(codes(withBlock("Playlist", stops))).toContain("invalid_block");
		const plain = playlist("plain");
		plain.items[0].checks = playlist("per-clip").items[0].checks;
		expect(codes(withBlock("Playlist", plain))).toContain("invalid_block");
		const perClip = playlist("per-clip");
		delete perClip.items[0].checks;
		expect(codes(withBlock("Playlist", perClip))).toContain("invalid_block");
	});

	test("clip_too_long: 361 s for a per-clip item and 901 s for a stops clip; 360 and 900 accepted", () => {
		const perClip = playlist("per-clip");
		perClip.items[0].clip.end = perClip.items[0].clip.start + 360;
		expect(codes(withBlock("Playlist", perClip))).toEqual([]);
		perClip.items[0].clip.end += 1;
		expect(codes(withBlock("Playlist", perClip))).toEqual(["clip_too_long"]);
		const plain = playlist("plain");
		plain.items[1].clip.end = plain.items[1].clip.start + 361;
		expect(codes(withBlock("Playlist", plain))).toEqual(["clip_too_long"]);

		const stops = playlist("stops");
		stops.clip.start = 0;
		stops.clip.end = 900;
		stops.stops[0].at = 300;
		stops.stops[1].at = 600;
		expect(codes(withBlock("Playlist", stops))).toEqual([]);
		stops.clip.end = 901;
		expect(codes(withBlock("Playlist", stops))).toEqual(["clip_too_long"]);
	});

	test("clip_bad_range on a playlist clip", () => {
		const plain = playlist("plain");
		plain.items[0].clip.end = plain.items[0].clip.start;
		expect(codes(withBlock("Playlist", plain))).toEqual(["clip_bad_range"]);
	});

	test("stop_outside_clip at the start, at the end and past it", () => {
		for (const at of [300, 1000, 1200]) {
			const stops = playlist("stops");
			stops.stops[1].at = at;
			expect(codes(withBlock("Playlist", stops)), String(at)).toContain(
				"stop_outside_clip",
			);
		}
	});

	test("stops_out_of_order, stops_too_close", () => {
		const order = playlist("stops");
		order.stops[1].at = 590;
		expect(codes(withBlock("Playlist", order))).toContain("stops_out_of_order");
		const close = playlist("stops");
		close.clip.end = 950;
		close.stops[1].at = 619;
		expect(codes(withBlock("Playlist", close))).toEqual(["stops_too_close"]);
		close.stops[1].at = 620;
		expect(codes(withBlock("Playlist", close))).toEqual([]);
	});

	test("stop_gap_too_long from the start, between stops and to the end; 360 s accepted", () => {
		const base = () => {
			const p = playlist("stops");
			p.clip.start = 0;
			p.clip.end = 900;
			return p;
		};
		const ok = base();
		ok.stops[0].at = 360;
		ok.stops[1].at = 720;
		expect(codes(withBlock("Playlist", ok))).toEqual([]);
		const head = base();
		head.stops[0].at = 361;
		head.stops[1].at = 700;
		expect(codes(withBlock("Playlist", head))).toEqual(["stop_gap_too_long"]);
		const middle = base();
		middle.stops[0].at = 100;
		middle.stops[1].at = 461;
		expect(codes(withBlock("Playlist", middle))).toEqual([
			"stop_gap_too_long",
			"stop_gap_too_long",
		]);
		const tail = base();
		tail.stops[0].at = 300;
		tail.stops[1].at = 539;
		expect(codes(withBlock("Playlist", tail))).toEqual(["stop_gap_too_long"]);
	});

	test("playlist_too_long over 2,700 s of video", () => {
		const plain = playlist("plain");
		plain.items = Array.from({ length: 8 }, (_, i) => ({
			key: `part-${i}`,
			clip: { ...plain.items[0].clip, start: 0, end: 330 },
		}));
		expect(codes(withBlock("Playlist", plain))).toEqual([]);
		plain.items.push({
			key: "part-8",
			clip: { ...plain.items[0].clip, start: 0, end: 100 },
		});
		expect(codes(withBlock("Playlist", plain))).toEqual(["playlist_too_long"]);
	});

	test("duplicate_key across items and checks, and across stops", () => {
		const perClip = playlist("per-clip");
		perClip.items[1].checks[0].key = "zero-code";
		expect(codes(withBlock("Playlist", perClip))).toEqual(["duplicate_key"]);
		const stops = playlist("stops");
		stops.stops[1].key = "inject";
		expect(codes(withBlock("Playlist", stops))).toEqual(["duplicate_key"]);
	});

	test("reference_fails on a stop and on a per-clip check", () => {
		const stops = playlist("stops");
		stops.stops[0].correct = 5;
		expect(codes(withBlock("Playlist", stops))).toEqual(["reference_fails"]);
		const perClip = playlist("per-clip");
		perClip.items[0].checks[0].options = ["Same", "same"];
		perClip.items[0].checks[0].correct = 0;
		expect(codes(withBlock("Playlist", perClip))).toEqual([
			"duplicate_options",
		]);
	});

	test("an item's why must name the block's topic", () => {
		const perClip = playlist("per-clip");
		perClip.items[1].why = { kind: "demand", ref: "topic:other/demand" };
		expect(codes(withBlock("Playlist", perClip))).toEqual([
			"ref_topic_mismatch",
		]);
	});
});

describe("playlistState", () => {
	const none = () => undefined;
	test("stops: nothing done, one done (wrong counts), all done", () => {
		const props = examplePlaylists.stops;
		expect(playlistState(props, none)).toEqual({
			done: [],
			current: "inject",
			locked: [],
			right: { clip: { right: 0, of: 2 } },
		});
		const one = playlistState(props, (k) =>
			k === "inject" ? { correct: false } : undefined,
		);
		expect(one.done).toEqual(["inject"]);
		expect(one.current).toBe("export");
		const all = playlistState(props, (k) => ({ correct: k === "export" }));
		expect(all).toMatchObject({
			done: ["inject", "export"],
			current: null,
			right: { clip: { right: 1, of: 2 } },
		});
	});

	test("per-clip: an item is done when all its checks have an attempt; later items are locked", () => {
		const props = structuredClone(examplePlaylists["per-clip"]) as Json;
		props.items.push({ ...structuredClone(props.items[1]), key: "third" });
		props.items[2].checks[0].key = "third-q";
		expect(playlistState(props, none)).toMatchObject({
			done: [],
			current: "zero-code",
			locked: ["manual", "third"],
		});
		const part = playlistState(props, (k) =>
			k === "zero-code-q" ? { correct: true } : undefined,
		);
		expect(part).toMatchObject({
			done: ["zero-code"],
			current: "manual",
			locked: ["third"],
			right: { "zero-code": { right: 1, of: 1 }, manual: { right: 0, of: 1 } },
		});
		const all = playlistState(props, () => ({ correct: false }));
		expect(all).toMatchObject({ current: null, locked: [] });
	});

	test("plain: done when the latest attempt says watched; an untick undoes it", () => {
		const props = examplePlaylists.plain;
		expect(playlistState(props, none).current).toBe("intro");
		const ticked = playlistState(props, (k) =>
			k === "intro" ? { correct: null, watched: true } : undefined,
		);
		expect(ticked).toMatchObject({ done: ["intro"], current: "agents" });
		const unticked = playlistState(props, (k) =>
			k === "intro" ? { correct: null, watched: false } : undefined,
		);
		expect(unticked.current).toBe("intro");
	});
});

describe("Reading", () => {
	test("the example reading passes", () => {
		expect(codes(structuredClone(examplePage))).toEqual([]);
	});

	test("a passage of 200 to 1,200 characters, 1 to 3 checks", () => {
		const short = reading();
		short.passage = "x".repeat(199);
		expect(codes(withBlock("Reading", short))).toEqual(["invalid_block"]);
		const long = reading();
		long.passage = "x".repeat(1201);
		expect(codes(withBlock("Reading", long))).toEqual(["invalid_block"]);
		const none = reading();
		none.checks = [];
		expect(codes(withBlock("Reading", none))).toEqual(["invalid_block"]);
		const sourced = reading();
		sourced.checks[0].source = 1;
		expect(codes(withBlock("Reading", sourced))).toEqual(["invalid_block"]);
	});

	test("duplicate_key and reference_fails on its checks", () => {
		const dup = reading();
		dup.checks.push(structuredClone(dup.checks[0]));
		expect(codes(withBlock("Reading", dup))).toEqual(["duplicate_key"]);
		const wrong = reading();
		wrong.checks[0].correct = 4;
		expect(codes(withBlock("Reading", wrong))).toEqual(["reference_fails"]);
	});

	test("too_many_readings: a fourth Reading on a page", () => {
		const doc: Json = structuredClone(examplePage);
		for (const key of ["r2", "r3"]) {
			doc.elements[key] = structuredClone(doc.elements["tracing-reading"]);
			doc.elements.page.children.push(key);
		}
		expect(codes(doc)).toEqual([]);
		doc.elements.r4 = structuredClone(doc.elements["tracing-reading"]);
		doc.elements.page.children.push("r4");
		expect(codes(doc)).toEqual(["too_many_readings"]);
	});
});
