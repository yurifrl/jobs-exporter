import { describe, expect, test } from "vitest";
import {
	clipVideo,
	fosdemMedia,
	fosdemMediaUrl,
	fosdemTalk,
} from "./fosdem.ts";

const SLUG =
	"fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation";
const TALK = `https://archive.fosdem.org/2025/schedule/event/${SLUG}`;

describe("fosdemTalk", () => {
	test("reads the year and slug of the 2025 and 2026 forms", () => {
		expect(fosdemTalk(TALK)).toEqual({ year: 2025, slug: SLUG });
		expect(
			fosdemTalk(
				"https://archive.fosdem.org/2026/schedule/event/DTGNQS-k8s-checkpoint-restore-wg",
			),
		).toEqual({ year: 2026, slug: "DTGNQS-k8s-checkpoint-restore-wg" });
		expect(
			fosdemTalk(
				"https://archive.fosdem.org/2026/schedule/event/ABTDUF-the_perfect_open_source_toolkit",
			),
		).toEqual({ year: 2026, slug: "ABTDUF-the_perfect_open_source_toolkit" });
	});

	test("is null for anything that is not a stored talk page", () => {
		const bad = [
			TALK.replace("https:", "http:"),
			TALK.replace("archive.fosdem.org", "fosdem.org"),
			`${TALK}/`,
			`${TALK}?x=1`,
			`${TALK}/extra`,
			"https://www.youtube.com/watch?v=abc",
			`https://archive.fosdem.org/2025/schedule/event/${"a".repeat(201)}`,
		];
		for (const url of bad) expect(fosdemTalk(url), url).toBeNull();
		expect(
			fosdemTalk(
				`https://archive.fosdem.org/2025/schedule/event/${"a".repeat(200)}`,
			),
		).not.toBeNull();
	});
});

describe("fosdemMedia and clipVideo", () => {
	test("derives exactly the three files on video.fosdem.org", () => {
		const talk = { year: 2025, slug: SLUG };
		expect(fosdemMedia(talk, "ud2120")).toEqual({
			webm: `https://video.fosdem.org/2025/ud2120/${SLUG}.av1.webm`,
			mp4: `https://video.fosdem.org/2025/ud2120/${SLUG}.mp4`,
			vtt: `https://video.fosdem.org/2025/ud2120/${SLUG}.vtt`,
		});
	});

	test("clipVideo adds the year and talk page, and is null for a bad room or a non-FOSDEM source", () => {
		expect(clipVideo(TALK, "ud2120")).toMatchObject({
			year: 2025,
			talkUrl: TALK,
			webm: `https://video.fosdem.org/2025/ud2120/${SLUG}.av1.webm`,
		});
		expect(clipVideo(TALK, "UD2.120")).toBeNull();
		expect(clipVideo(TALK, "")).toBeNull();
		expect(clipVideo(TALK, "x")).toBeNull();
		expect(
			clipVideo("https://www.infoq.com/presentations/x-y", "ud2120"),
		).toBeNull();
		expect(clipVideo(undefined, "ud2120")).toBeNull();
	});
});

describe("fosdemMediaUrl", () => {
	const base = `https://video.fosdem.org/2025/ud2120/${SLUG}`;
	test("parses each of the three extensions", () => {
		for (const ext of ["av1.webm", "mp4", "vtt"])
			expect(fosdemMediaUrl(`${base}.${ext}`), ext).toEqual({
				year: 2025,
				room: "ud2120",
				slug: SLUG,
			});
	});

	test("refuses another host, http, a query, webm without av1 and a bad room", () => {
		const bad = [
			`https://example.com/2025/ud2120/${SLUG}.mp4`,
			`http://video.fosdem.org/2025/ud2120/${SLUG}.mp4`,
			`${base}.mp4?x=1`,
			`${base}.webm`,
			`https://video.fosdem.org/2025/UD2.120/${SLUG}.mp4`,
			`${base}.mkv`,
			`${base}.mp4/extra`,
		];
		for (const url of bad) expect(fosdemMediaUrl(url), url).toBeNull();
	});
});
