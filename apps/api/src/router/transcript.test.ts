// study.transcript's reader (L34) with an injected HTTP: no network.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { StudyTranscriptInput } from "@exporter/contract";
import { ORPCError } from "@orpc/server";
import {
	TRANSCRIPT_CACHE_MS,
	TRANSCRIPT_GAP_MS,
	TRANSCRIPT_TALKS_PER_HOUR,
	transcriptReader,
} from "./study.ts";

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
		const read = transcriptReader(http, {
			clock: () => now,
			sleep: async (ms) => {
				now += ms;
			},
		});
		await read({ url: `${BASE}.vtt` });
		await read({ url: `${BASE}.mp4`, from: 100, to: 200 });
		expect(requests).toHaveLength(3);
		now += TRANSCRIPT_CACHE_MS;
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

	/** A fake clock that the reader's sleep moves forward, and requests stamped with it. */
	function pacedHttp(
		answers: { vtt?: Answer; webm?: Answer | "throw"; mp4?: Answer } = {},
	) {
		let now = 0;
		const requests: { at: number; request: string }[] = [];
		let webmThrows = answers.webm === "throw";
		const http = async (input: string | URL, init?: RequestInit) => {
			const url = String(input);
			requests.push({ at: now, request: `${init?.method ?? "GET"} ${url}` });
			// Let other callers run while this request is "in flight".
			await new Promise((resolve) => setTimeout(resolve, 0));
			if (url.endsWith(".av1.webm") && webmThrows) {
				webmThrows = false;
				throw new Error("connection reset");
			}
			const a: Answer = url.endsWith(".vtt")
				? (answers.vtt ?? { status: 200, body: FIXTURE })
				: url.endsWith(".mp4")
					? (answers.mp4 ?? { status: 200 })
					: answers.webm && answers.webm !== "throw"
						? answers.webm
						: { status: 200 };
			return new Response(a.body ?? null, {
				status: a.status,
				headers: a.location ? { location: a.location } : {},
			});
		};
		const read = transcriptReader(http, {
			clock: () => now,
			sleep: async (ms) => {
				now += ms;
			},
		});
		return {
			read,
			requests,
			advance: (ms: number) => {
				now += ms;
			},
		};
	}
	const talk = (i: number) => `https://video.fosdem.org/2025/ud2120/talk-${i}`;

	test("5 simultaneous calls on one talk share one fetch: 3 requests", async () => {
		const { read, requests } = pacedHttp();
		const outs = await Promise.all(
			[1, 2, 3, 4, 5].map(() => read({ url: `${BASE}.vtt`, from: 0, to: 30 })),
		);
		expect(requests).toHaveLength(3);
		for (const out of outs) expect(out.total.cues).toBe(199);
	});

	test("3 distinct talks at once are fetched one after another, at least 1 s between requests", async () => {
		const { read, requests } = pacedHttp();
		await Promise.all([1, 2, 3].map((i) => read({ url: `${talk(i)}.vtt` })));
		expect(requests.map((r) => r.request)).toEqual(
			[1, 2, 3].flatMap((i) => [
				`GET ${talk(i)}.vtt`,
				`HEAD ${talk(i)}.av1.webm`,
				`HEAD ${talk(i)}.mp4`,
			]),
		);
		for (let i = 1; i < requests.length; i++)
			expect(
				(requests[i]?.at ?? 0) - (requests[i - 1]?.at ?? 0),
			).toBeGreaterThanOrEqual(TRANSCRIPT_GAP_MS);
	});

	test("the 31st distinct talk in an hour is refused as transcript_busy, with no request; a cached talk still answers", async () => {
		const { read, requests, advance } = pacedHttp();
		expect(TRANSCRIPT_TALKS_PER_HOUR).toBe(30);
		for (let i = 0; i < 30; i++) await read({ url: `${talk(i)}.vtt` });
		const before = requests.length;
		const error = await failure(read({ url: `${talk(30)}.vtt` }));
		expect(error.code).toBe("TOO_MANY_REQUESTS");
		expect(error.data.reason).toBe("transcript_busy");
		expect(requests).toHaveLength(before);
		await read({ url: `${talk(29)}.vtt` });
		expect(requests).toHaveLength(before);
		advance(60 * 60_000);
		await read({ url: `${talk(30)}.vtt` });
		expect(requests).toHaveLength(before + 3);
	});

	test("a HEAD that threw is not cached: the next call asks again", async () => {
		const { read, requests } = pacedHttp({ webm: "throw" });
		const first = await read({ url: `${BASE}.vtt` });
		expect(first.media).toEqual({ webm: false, mp4: true });
		const second = await read({ url: `${BASE}.vtt` });
		expect(second.media).toEqual({ webm: true, mp4: true });
		expect(requests).toHaveLength(6);
	});

	test("a 404 on a HEAD is cached as missing", async () => {
		const { read, requests } = pacedHttp({ webm: { status: 404 } });
		await read({ url: `${BASE}.vtt` });
		const again = await read({ url: `${BASE}.vtt` });
		expect(again.media).toEqual({ webm: false, mp4: true });
		expect(requests).toHaveLength(3);
	});

	test("a redirect's Location is never put in an error message", async () => {
		const { read } = pacedHttp({
			vtt: { status: 302, location: "https://evil.example/x" },
		});
		const error = await failure(read({ url: `${BASE}.vtt` }));
		expect(error.data.reason).toBe("transcript_failed");
		expect(error.message).not.toContain("evil.example");
	});
});
