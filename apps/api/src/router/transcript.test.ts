// study.transcript's reader (L34) with an injected HTTP: no network.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { StudyTranscriptInput } from "@exporter/contract";
import { ORPCError } from "@orpc/server";
import { TRANSCRIPT_CACHE_MS, transcriptReader } from "./study.ts";

const FIXTURE = readFileSync(
	new URL(
		"../../../../packages/study/src/transcript.fixture.vtt",
		import.meta.url,
	),
	"utf8",
);
const SLUG =
	"fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation";
const BASE = `https://video.fosdem.org/2025/ud2120/${SLUG}`;

type Answer = { status: number; body?: string; location?: string };

/** A fake HTTP: answers by method and extension, and records every request. */
function fakeHttp(answers: { vtt?: Answer; webm?: Answer; mp4?: Answer } = {}) {
	const requests: string[] = [];
	const http = async (input: string | URL, init?: RequestInit) => {
		const url = String(input);
		requests.push(`${init?.method ?? "GET"} ${url}`);
		const a: Answer = url.endsWith(".vtt")
			? (answers.vtt ?? { status: 200, body: FIXTURE })
			: url.endsWith(".mp4")
				? (answers.mp4 ?? {
						status: 302,
						location: "https://ftp.belnet.be/x.mp4",
					})
				: (answers.webm ?? {
						status: 302,
						location: "https://mirror.cyberbits.eu/x.webm",
					});
		return new Response(a.body ?? null, {
			status: a.status,
			headers: a.location ? { location: a.location } : {},
		});
	};
	return { http, requests };
}

async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, { reason: string }>;
}

describe("study.transcript", () => {
	test("a window of the real FOSDEM file: only cues that start in [from, to), the talk and its media", async () => {
		const { http, requests } = fakeHttp();
		const read = transcriptReader(http);
		const out = await read({ url: `${BASE}.av1.webm`, from: 20, to: 30 });
		expect(out.talk).toEqual({
			year: 2025,
			room: "ud2120",
			slug: SLUG,
			talkUrl: `https://archive.fosdem.org/2025/schedule/event/${SLUG}`,
		});
		expect(out.media).toEqual({ webm: true, mp4: true });
		expect(out.cues.map((c) => c.start)).toEqual([20, 23, 27]);
		expect(out.cues[1]?.text).toBe(
			"So here we're here to talk about open telemetry instrumentation.",
		);
		expect(out).toMatchObject({
			from: 20,
			to: 30,
			truncated: false,
			nextFrom: null,
		});
		expect(out.total.cues).toBe(199);
		expect(requests).toEqual([
			`GET ${BASE}.vtt`,
			`HEAD ${BASE}.av1.webm`,
			`HEAD ${BASE}.mp4`,
		]);
	});

	test("the cache: a second call on the same talk, from any of its addresses, makes no request", async () => {
		let now = 0;
		const { http, requests } = fakeHttp();
		const read = transcriptReader(http, () => now);
		await read({ url: `${BASE}.vtt` });
		await read({ url: `${BASE}.mp4`, from: 100, to: 200 });
		expect(requests).toHaveLength(3);
		now = TRANSCRIPT_CACHE_MS + 1;
		await read({ url: `${BASE}.vtt` });
		expect(requests).toHaveLength(6);
	});

	test("the whole talk is cut at the caps, and paging from nextFrom (a valid input) returns every cue once", async () => {
		// Cues start between whole seconds (0.4, 1.7, 3.0, ...) and run to the end.
		const time = (t: number) => {
			const ms = Math.round(t * 1000);
			const h = Math.floor(ms / 3_600_000);
			const m = Math.floor(ms / 60_000) % 60;
			const sec = (ms % 60_000) / 1000;
			return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${sec.toFixed(3).padStart(6, "0")}`;
		};
		const many = Array.from(
			{ length: 1600 },
			(_, i) => `${time(i * 1.3 + 0.4)} --> 23:00:00.000\ncue ${i}`,
		).join("\n\n");
		const { http } = fakeHttp({
			vtt: { status: 200, body: `WEBVTT\n\n${many}\n` },
		});
		const read = transcriptReader(http);
		const out = await read({ url: `${BASE}.vtt` });
		expect(out.cues).toHaveLength(1500);
		expect(out.truncated).toBe(true);
		expect(out.total.cues).toBe(1600);
		const seen = out.cues.map((c) => c.text);
		let next = out.nextFrom;
		let calls = 1;
		while (next !== null) {
			const input = { url: `${BASE}.vtt`, from: next };
			expect(StudyTranscriptInput.safeParse(input).success).toBe(true);
			const page = await read(input);
			seen.push(...page.cues.map((c) => c.text));
			next = page.nextFrom;
			calls += 1;
			expect(calls).toBeLessThan(10);
		}
		expect(seen).toEqual(Array.from({ length: 1600 }, (_, i) => `cue ${i}`));
	});

	test("media from the HEADs: a redirect with a location is there, a 404 is not", async () => {
		const { http } = fakeHttp({ webm: { status: 404 }, mp4: { status: 200 } });
		const out = await transcriptReader(http)({ url: `${BASE}.vtt` });
		expect(out.media).toEqual({ webm: false, mp4: true });
	});

	test("no_subtitles on a 404 for the .vtt (NOT_FOUND)", async () => {
		const { http, requests } = fakeHttp({ vtt: { status: 404 } });
		const error = await failure(transcriptReader(http)({ url: `${BASE}.vtt` }));
		expect(error.code).toBe("NOT_FOUND");
		expect(error.data.reason).toBe("no_subtitles");
		expect(requests).toEqual([`GET ${BASE}.vtt`]);
	});

	test("transcript_failed on a redirect, another status, or a body that is not WebVTT", async () => {
		for (const vtt of [
			{ status: 302, location: "https://mirror.example/x.vtt" },
			{ status: 500 },
			{ status: 200, body: "<html>not vtt</html>" },
			{ status: 200, body: "WEBVTT\n\nno cues here\n" },
		]) {
			const { http } = fakeHttp({ vtt });
			const error = await failure(
				transcriptReader(http)({ url: `${BASE}.vtt` }),
			);
			expect(error.code, JSON.stringify(vtt)).toBe("BAD_GATEWAY");
			expect(error.data.reason).toBe("transcript_failed");
		}
	});

	test("transcript_refused for 2024, another host, http, a bad room or a window that ends before it starts, with no request", async () => {
		const { http, requests } = fakeHttp();
		const read = transcriptReader(http);
		for (const input of [
			{ url: "https://video.fosdem.org/2024/ud2120/fosdem-2024-1-x.vtt" },
			{ url: "https://www.youtube.com/watch?v=0Omvgd7Hg1I" },
			{ url: "https://mirror.cyberbits.eu/fosdem/2025/ud2120/x.av1.webm" },
			{ url: `http://video.fosdem.org/2025/ud2120/${SLUG}.vtt` },
			{ url: `https://video.fosdem.org/2025/UD2.120/${SLUG}.vtt` },
			{ url: `https://video.fosdem.org/2025/ud2120/${SLUG}.webm` },
			{ url: `${BASE}.vtt`, from: 30, to: 30 },
		]) {
			const error = await failure(read(input));
			expect(error.code, input.url).toBe("BAD_REQUEST");
			expect(error.data.reason).toBe("transcript_refused");
		}
		expect(requests).toEqual([]);
	});
});
