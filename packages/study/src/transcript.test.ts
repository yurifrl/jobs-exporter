import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	type Cue,
	parseVtt,
	TRANSCRIPT_CUT_MARK,
	windowCues,
} from "./transcript.ts";

const cue = (start: number, end: number, text: string): Cue => ({
	start,
	end,
	text,
});

describe("parseVtt", () => {
	it("parses the FOSDEM fixture", () => {
		const cues = parseVtt(
			readFileSync(
				new URL("./transcript.fixture.vtt", import.meta.url),
				"utf8",
			),
		);
		expect(cues).not.toBeNull();
		// 200 cues, the two opening "Thank you." merged into one.
		expect(cues).toHaveLength(199);
		expect(cues?.[0]).toEqual(cue(0, 13, "Thank you."));
		expect(cues?.[1]).toEqual(cue(13, 14, "Thank you, folks."));
		expect(cues?.some((c) => c.text.includes("Whisper"))).toBe(false);
		expect(cues?.some((c) => c.text.startsWith("Source:"))).toBe(false);
	});

	it("reads hh:mm:ss.mmm and mm:ss.mmm", () => {
		expect(
			parseVtt(
				"WEBVTT\n\n01:02:03.500 --> 01:02:04.000\na\n\n00:01.250 --> 00:02.000\nb\n",
			),
		).toEqual([cue(1.3, 2, "b"), cue(3723.5, 3724, "a")]);
	});

	it("ignores cue settings and reads an identifier line", () => {
		expect(
			parseVtt(
				"WEBVTT\n\nintro\n00:01.000 --> 00:02.000 align:start position:10%\nhello\n",
			),
		).toEqual([cue(1, 2, "hello")]);
	});

	it("strips tags, decodes entities, collapses whitespace", () => {
		const text =
			"WEBVTT\n\n00:01.000 --> 00:05.000\n<v Ann><c.yellow>Tom</c> &amp; <i>Jerry</i></v>\n<00:02.000><b>&lt;ok&gt;</b>&nbsp; <ruby>a<rt>b</rt></ruby> <lang en>x</lang> <u>y</u>\n";
		expect(parseVtt(text)).toEqual([cue(1, 5, "Tom & Jerry <ok> ab x y")]);
	});

	it("skips NOTE, STYLE and REGION blocks and the header settings", () => {
		const text = [
			"WEBVTT",
			"X-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000",
			"",
			"NOTE a comment",
			"more comment",
			"",
			"STYLE",
			"::cue { color: red }",
			"",
			"REGION",
			"id:r1",
			"",
			"00:01.000 --> 00:02.000",
			"real",
			"",
		].join("\n");
		expect(parseVtt(text)).toEqual([cue(1, 2, "real")]);
	});

	it("merges consecutive cues with the same text", () => {
		expect(
			parseVtt(
				"WEBVTT\n\n00:00.000 --> 00:07.000\nHi\n\n00:07.000 --> 00:13.000\nHi\n\n00:13.000 --> 00:14.000\nBye\n\n00:14.000 --> 00:15.000\nHi\n",
			),
		).toEqual([cue(0, 13, "Hi"), cue(13, 14, "Bye"), cue(14, 15, "Hi")]);
	});

	it("sorts cues by start", () => {
		expect(
			parseVtt(
				"WEBVTT\n\n00:05.000 --> 00:06.000\nb\n\n00:01.000 --> 00:02.000\na\n",
			),
		).toEqual([cue(1, 2, "a"), cue(5, 6, "b")]);
	});

	it("handles CRLF and a BOM", () => {
		expect(
			parseVtt(
				"﻿WEBVTT - title\r\n\r\n00:01.000 --> 00:02.000\r\nline one\r\nline two\r\n",
			),
		).toEqual([cue(1, 2, "line one line two")]);
	});

	it("skips bad timings, empty cues and an end not after the start", () => {
		expect(
			parseVtt(
				"WEBVTT\n\nnope --> 00:02.000\nx\n\n00:03.000 --> 00:03.000\ny\n\n00:04.000 --> 00:05.000\n<c></c>\n\n00:06.000 --> 00:07.000\nz\n",
			),
		).toEqual([cue(6, 7, "z")]);
	});

	it("returns null without a valid cue or without WEBVTT", () => {
		expect(parseVtt("WEBVTT\n\nNOTE only a note\n")).toBeNull();
		expect(parseVtt("WEBVTT\n")).toBeNull();
		expect(parseVtt("00:01.000 --> 00:02.000\nhi\n")).toBeNull();
		expect(parseVtt("<html>no</html>")).toBeNull();
	});
});

describe("windowCues", () => {
	const cues = [cue(0, 10, "aaaa"), cue(10, 20, "bbbb"), cue(20, 30, "cccc")];

	it("keeps the cues that start in [from, to)", () => {
		expect(windowCues(cues, 10, 20)).toEqual({
			cues: [cue(10, 20, "bbbb")],
			truncated: false,
			nextFrom: null,
		});
		expect(windowCues(cues, 5, 25).cues).toEqual([cues[1], cues[2]]);
		expect(windowCues(cues, 30, 40).cues).toEqual([]);
	});

	it("truncates by cue count with nextFrom", () => {
		expect(windowCues(cues, 0, 100, { cues: 2, chars: 1000 })).toEqual({
			cues: [cues[0], cues[1]],
			truncated: true,
			nextFrom: 20,
		});
	});

	it("truncates by characters with nextFrom", () => {
		expect(windowCues(cues, 0, 100, { cues: 10, chars: 9 })).toEqual({
			cues: [cues[0], cues[1]],
			truncated: true,
			nextFrom: 20,
		});
	});

	it("does not truncate at exactly the caps", () => {
		expect(windowCues(cues, 0, 100, { cues: 3, chars: 12 }).truncated).toBe(
			false,
		);
	});

	/** Calls windowCues from 0, then from each nextFrom, until the end. */
	function pageAll(all: readonly Cue[], caps: { cues: number; chars: number }) {
		const seen: string[] = [];
		const froms: number[] = [];
		let from: number | null = 0;
		while (from !== null) {
			expect(froms.length).toBeLessThan(10_000);
			froms.push(from);
			const page = windowCues(all, from, 86_400, caps);
			seen.push(...page.cues.map((c) => c.text));
			if (page.nextFrom !== null) {
				expect(Number.isInteger(page.nextFrom)).toBe(true);
				expect(page.nextFrom).toBeGreaterThan(from);
			}
			from = page.nextFrom;
		}
		return { seen, froms };
	}

	it("pages cues that start between whole seconds to the end, every cue exactly once", () => {
		// Starts at 0.4, 1.7, 3.0, 4.3, ...; every cue lasts to the end of the talk.
		const many = Array.from({ length: 400 }, (_, i) =>
			cue(Math.round((i * 1.3 + 0.4) * 10) / 10, 86_000, `cue ${i}`),
		);
		const expected = many.map((c) => c.text);
		for (const caps of [
			{ cues: 7, chars: 100_000 },
			{ cues: 1000, chars: 40 },
			{ cues: 1, chars: 100_000 },
		]) {
			const { seen } = pageAll(many, caps);
			expect(seen, JSON.stringify(caps)).toEqual(expected);
		}
	});

	it("a single cue longer than the character cap comes back cut, with a marker, and the next call moves on", () => {
		const all = [cue(1, 2, "x".repeat(100)), cue(3, 4, "next")];
		const first = windowCues(all, 0, 100, { cues: 10, chars: 20 });
		expect(first.truncated).toBe(true);
		expect(first.cues).toHaveLength(1);
		expect(first.cues[0]?.text.length).toBeLessThanOrEqual(20);
		expect(first.cues[0]?.text.endsWith(TRANSCRIPT_CUT_MARK)).toBe(true);
		expect(first.nextFrom).toBe(2);
		expect(windowCues(all, 2, 100, { cues: 10, chars: 20 })).toEqual({
			cues: [all[1]],
			truncated: false,
			nextFrom: null,
		});
		expect(pageAll(all, { cues: 10, chars: 20 }).froms).toEqual([0, 2]);
	});
});
