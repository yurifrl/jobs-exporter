import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import {
	type Answer,
	bestPath,
	checkPage,
	type DrillAnswer,
	type DrillVerdict,
	exampleDataset,
	exampleDrill,
	gradeDrill,
	layoutDiagram,
	type PageDocument,
	shuffledOrder,
	type Verdict,
} from "@exporter/blocks";
import type {
	CardView,
	ClipVideo,
	SourceView,
	StageRow,
	StoryView,
	StudyCompany as StudyCompanyData,
	StudyDebriefInput,
	StudyPage,
	StudyTranscriptOutput,
} from "@exporter/contract";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// The fixture page the API tests and the seed script use (data only).
import {
	FIXTURE_SOURCES,
	fixtureDiagram,
	fixtureDrillPage,
	fixturePage,
	fixturePlaylists,
	fixtureReading,
} from "../../../packages/study/src/fixtures.ts";
import type { RunOutput } from "./pages/study/exercise.tsx";
import {
	type DrillProgress,
	type KeyAction,
	SESSION_KEY,
	type StoredSession,
} from "./pages/study/session.ts";
import { parseHash } from "./route.ts";

// The page is drawn in a fake DOM, registered before React is loaded. The
// fake DOM loads no iframe page and says so on the console for every
// iframe; that one line is dropped.
const consoleError = console.error;
beforeAll(() => {
	console.error = (...args: unknown[]) => {
		if (String(args[0]).includes("Iframe page loading is disabled")) return;
		consoleError(...args);
	};
	GlobalRegistrator.register();
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
	GlobalRegistrator.unregister();
	console.error = consoleError;
});

const NOW = new Date("2026-12-02T12:00:00.000Z");
const CARD_IDS = [11, 12, 13];

function card(id: number): CardView {
	return {
		id,
		topic: "k8s-networking",
		sourceId: 1,
		front: `Question ${id}?`,
		back: `Answer ${id}.`,
		state: "new",
		due: NOW.toISOString(),
		stability: 0,
		difficulty: 0,
		reps: 0,
		lapses: 0,
		lastReview: null,
		retiredAt: null,
		replacedBy: null,
		createdBy: "cli",
		createdAt: NOW.toISOString(),
	};
}

function source(id: number, index: number): SourceView {
	const s = FIXTURE_SOURCES[index];
	if (!s) throw new Error("no fixture source");
	return {
		id,
		url: s.url,
		title: s.title,
		tier: s.tier,
		readAt: null,
		createdAt: NOW.toISOString(),
		updatedAt: NOW.toISOString(),
	};
}

const page = fixturePage({ primary: 1, video: 3, cards: CARD_IDS });

/** A 2025 FOSDEM talk's files in a room, as study.getPage derives them. */
const SLUG =
	"fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation";
function fosdem(room = "ud2120"): ClipVideo {
	const base = `https://video.fosdem.org/2025/${room}/${SLUG}`;
	return {
		year: 2025,
		talkUrl: `https://archive.fosdem.org/2025/schedule/event/${SLUG}`,
		webm: `${base}.av1.webm`,
		mp4: `${base}.mp4`,
		vtt: `${base}.vtt`,
	};
}

type PageAnswer = (
	block: string,
	given: Answer | { kind: "clip"; watched: boolean },
	item?: string,
) => Promise<Verdict | null>;

async function draw(
	answer: PageAnswer,
	options: {
		document?: PageDocument;
		topic?: string;
		lastAttempts?: StudyPage["lastAttempts"];
		videos?: StudyPage["videos"];
		transcript?: (input: unknown) => Promise<StudyTranscriptOutput>;
		datasets?: StudyPage["datasets"];
		run?: (block: string, query: string) => Promise<RunOutput>;
	} = {},
) {
	const { act } = await import("react");
	const { createRoot } = await import("react-dom/client");
	const { StudyBlocks } = await import("./pages/study/StudyBlocks.tsx");
	const { TranscriptContext } = await import("./pages/study/video.tsx");
	const transcript =
		options.transcript ??
		(async () => {
			throw new Error("no transcript in this test");
		});
	const checked = checkPage(options.document ?? page);
	if (!checked.ok) throw new Error("the fixture page does not pass");
	const document_: PageDocument = checked.document;
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(
			<TranscriptContext.Provider value={transcript}>
				<StudyBlocks
					document={document_}
					data={{
						topic: options.topic ?? "k8s-networking",
						cards: Object.fromEntries(
							CARD_IDS.map((id) => [String(id), card(id)]),
						),
						sources: {
							"1": source(1, 0),
							"3": source(3, 2),
							"6": source(6, 5),
						},
						why: {
							summary: {
								kind: "source",
								text: "source: Kubernetes docs: Service",
							},
						},
						changed: [],
						lastAttempts: options.lastAttempts ?? {},
						videos: options.videos ?? { "kube-proxy": fosdem() },
						datasets: options.datasets ?? {},
						sqlExercises: true,
						now: NOW,
						answer,
						run:
							options.run ??
							(async () => {
								throw new Error("no run in this test");
							}),
					}}
				/>
			</TranscriptContext.Provider>,
		);
	});
	const click = async (element: Element) => {
		await act(async () => {
			element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
	};
	const type = async (input: HTMLInputElement, text: string) => {
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set;
			setter?.call(input, text);
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
	};
	const block = (key: string) => {
		const found = host.querySelector(`[data-block="${key}"]`);
		if (!found) throw new Error(`no block ${key}`);
		return found;
	};
	return { host, click, type, block, act };
}

/**
 * The server's verdict is the page's own, as the shared checker gives it:
 * a Check block's, or a stop's, a per-clip check's or a reading check's by
 * its item key. A clip's tick has none.
 */
function echo(document: PageDocument = page) {
	return mock(
		async (
			block: string,
			given: Answer | { kind: "clip"; watched: boolean },
			item?: string,
		): Promise<Verdict | null> => {
			const { gradeCheck } = await import("@exporter/blocks");
			if (given.kind === "clip") return null;
			const element = document.elements[block];
			const check =
				element?.type === "Check"
					? element.props
					: element?.type === "Reading"
						? element.props.checks.find((c) => c.key === item)
						: element?.type === "Playlist"
							? element.props.mode === "stops"
								? element.props.stops.find((c) => c.key === item)
								: element.props.mode === "per-clip"
									? element.props.items
											.flatMap((i) => i.checks)
											.find((c) => c.key === item)
									: undefined
							: undefined;
			if (check === undefined) return null;
			const verdict = gradeCheck(check, given);
			return "invalid" in verdict ? null : verdict;
		},
	);
}

describe("the topic page", () => {
	test("draws a summary of three lines", async () => {
		const { block } = await draw(echo());
		const lines = block("summary").querySelectorAll(".st-summary-lines li");
		expect(lines).toHaveLength(3);
		expect(block("summary").querySelector("h3")?.textContent).toContain(
			"What an interviewer wants to hear",
		);
	});

	test("draws a deck whose mini card flips on click", async () => {
		const { block, click } = await draw(echo());
		const minis = block("cards").querySelectorAll(".st-mini");
		expect(minis).toHaveLength(3);
		const first = minis[0] as HTMLElement;
		expect(first.classList.contains("flipped")).toBe(false);
		await click(first);
		expect(first.classList.contains("flipped")).toBe(true);
		await click(first);
		expect(first.classList.contains("flipped")).toBe(false);
	});

	test("a choice click marks right or wrong and sends { kind: choice, choice }", async () => {
		const answer = echo();
		const { block, click } = await draw(answer);
		const choices = block("dns").querySelectorAll(".st-choice");
		expect(choices).toHaveLength(4);
		// The explanation is laid out before the answer, hidden.
		const explain = block("dns").querySelector(".st-explain");
		expect(explain).not.toBeNull();
		expect(explain?.classList.contains("shown")).toBe(false);
		await click(choices[0] as Element);
		expect(answer.mock.calls).toEqual([["dns", { kind: "choice", choice: 0 }]]);
		expect(choices[0]?.classList.contains("wrong")).toBe(true);
		expect(choices[1]?.classList.contains("right")).toBe(true);
		expect(
			block("dns").querySelector(".st-explain")?.classList.contains("shown"),
		).toBe(true);
		// A second click changes nothing: one answer per check.
		await click(choices[1] as Element);
		expect(answer.mock.calls).toHaveLength(1);
	});

	test('a numeric check takes "14,4" as correct', async () => {
		const answer = echo();
		const { block, click, type } = await draw(answer);
		const input = block("mtu").querySelector("input") as HTMLInputElement;
		expect(input.getAttribute("inputmode")).toBe("decimal");
		expect(block("mtu").querySelector(".st-explain")).not.toBeNull();
		await type(input, "14,4");
		const check = [...block("mtu").querySelectorAll("button")].find(
			(b) => b.textContent === "Check",
		) as HTMLButtonElement;
		await click(check);
		expect(answer.mock.calls).toEqual([
			["mtu", { kind: "numeric", text: "14,4" }],
		]);
		expect(input.classList.contains("right")).toBe(true);
		const shown = block("mtu").querySelector(".st-explain p.shown");
		expect(shown?.textContent).toContain("Correct: 14.4 min.");
	});

	test("a numeric answer that is not a number is refused on the page, not sent", async () => {
		const answer = echo();
		const { block, click, type } = await draw(answer);
		const input = block("mtu").querySelector("input") as HTMLInputElement;
		await type(input, "1,000.5");
		const check = [...block("mtu").querySelectorAll("button")].find(
			(b) => b.textContent === "Check",
		) as HTMLButtonElement;
		await click(check);
		expect(answer).not.toHaveBeenCalled();
		expect(block("mtu").querySelector(".st-invalid")?.textContent).toContain(
			"Type a number",
		);
	});

	test("an order check is shown shuffled, as shuffledOrder gives it", async () => {
		const { block } = await draw(echo());
		const element = page.elements["packet-path"];
		if (element?.type !== "Check" || element.props.kind !== "order")
			throw new Error("no order check");
		const items = element.props.items;
		const rows = [...block("packet-path").querySelectorAll(".st-order li")].map(
			(li) => li.children[2]?.textContent,
		);
		const expected = shuffledOrder("packet-path", items.length).map(
			(i) => items[i],
		);
		expect(rows).toEqual(expected);
		expect(rows).not.toEqual([...items]);
	});
});

// ST4 video: the FOSDEM player, playlists and readings ----------------------

/** The fixture page with a playlist of each mode (per-clip with a third, locked item) and a reading. */
function videoPage(): PageDocument {
	const document_ = fixturePage({ primary: 1, video: 3, cards: CARD_IDS });
	const lists = fixturePlaylists({ primary: 1, video: 3 });
	const perClip = lists["per-clip"];
	if (perClip.type !== "Playlist" || perClip.props.mode !== "per-clip")
		throw new Error("no per-clip playlist");
	const [first, second] = perClip.props.items;
	if (!first || !second) throw new Error("no per-clip items");
	perClip.props.items = [
		first,
		second,
		{
			...second,
			key: "third",
			clip: {
				...second.clip,
				title: "Sampling the spans",
				start: 1000,
				end: 1200,
			},
			checks: second.checks.map((c) => ({ ...c, key: "third-q" })),
		},
	];
	document_.elements.stops = lists.stops;
	document_.elements["per-clip"] = perClip;
	document_.elements.plain = lists.plain;
	document_.elements.reading = fixtureReading({ reading: 6 });
	const root = document_.elements[document_.root];
	root?.children?.splice(-1, 0, "stops", "per-clip", "plain", "reading");
	const sources = document_.elements.sources;
	if (sources?.type === "Sources") sources.props.items = [1, 3, 6];
	return document_;
}

const VIDEOS: StudyPage["videos"] = {
	"kube-proxy": fosdem(),
	"stops#clip": fosdem(),
	"per-clip#zero-code": fosdem(),
	"per-clip#manual": fosdem(),
	"per-clip#third": fosdem(),
	"plain#intro": fosdem(),
	"plain#agents": fosdem(),
};

/** Stands in for the browser's media: a time to report and a pause to spy on. */
function stubMedia(video: HTMLVideoElement, time: { t: number }) {
	let paused = true;
	Object.defineProperty(video, "currentTime", {
		configurable: true,
		get: () => time.t,
		set: (value: number) => {
			time.t = value;
		},
	});
	Object.defineProperty(video, "paused", {
		configurable: true,
		get: () => paused,
	});
	const pause = mock(() => {
		paused = true;
	});
	video.pause = pause;
	video.play = mock(async () => {
		paused = false;
	});
	return {
		pause,
		playing: () => {
			paused = false;
		},
	};
}

describe("the FOSDEM player", () => {
	test("a clip's <video> loads nothing until play: preload none, no crossorigin, the webm then the mp4, each with #t=start,end", async () => {
		const { block } = await draw(echo());
		const { WEBM_TYPE, MP4_TYPE } = await import("./pages/study/video.tsx");
		const clip = block("kube-proxy");
		const video = clip.querySelector("video") as HTMLVideoElement;
		expect(video.getAttribute("preload")).toBe("none");
		expect(video.hasAttribute("crossorigin")).toBe(false);
		expect(video.hasAttribute("src")).toBe(false);
		const sources = [...video.querySelectorAll("source")];
		expect(sources.map((s) => s.getAttribute("src"))).toEqual([
			`${fosdem().webm}#t=490,700`,
			`${fosdem().mp4}#t=490,700`,
		]);
		expect(sources.map((s) => s.getAttribute("type"))).toEqual([
			WEBM_TYPE,
			MP4_TYPE,
		]);
		expect(WEBM_TYPE).toBe('video/webm; codecs="av01.0.08M.08, opus"');
		expect(MP4_TYPE).toBe('video/mp4; codecs="avc1.640028"');
		// The idle frame drawn over it: where, play, the title, the span and who.
		const idle = clip.querySelector(".st-vframe-over");
		expect(idle?.textContent).toContain("FOSDEM 2025 · ud2120");
		expect(idle?.textContent).toContain(
			"How auto-instrumentation hooks into a running app",
		);
		expect(idle?.textContent).toContain("8:10 → 11:40 · 3:30");
		expect(idle?.textContent).toContain("Israel Blancas, Jose Gomez-Selles");
		expect(idle?.querySelector("button.st-vplay")).not.toBeNull();
	});

	test("the attribution line names FOSDEM, the speakers and the licence, with both links", async () => {
		const { block } = await draw(echo());
		const line = block("kube-proxy").querySelector(".st-attrib");
		expect(line?.textContent).toBe(
			"FOSDEM 2025 · Israel Blancas, Jose Gomez-Selles · CC BY 2.0 BE",
		);
		const links = [...(line?.querySelectorAll("a") ?? [])];
		expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
			["FOSDEM 2025", fosdem().talkUrl],
			["CC BY 2.0 BE", "https://creativecommons.org/licenses/by/2.0/be/"],
		]);
	});

	test("a time update at the end pauses there and shows Clip ended", async () => {
		const { block, act } = await draw(echo());
		const clip = block("kube-proxy");
		const video = clip.querySelector("video") as HTMLVideoElement;
		const time = { t: 490 };
		const media = stubMedia(video, time);
		await act(async () => {
			media.playing();
			video.dispatchEvent(new Event("play"));
		});
		// Playing: the idle frame is gone.
		expect(clip.querySelector(".st-vframe-over")).toBeNull();
		time.t = 699.8;
		await act(async () => {
			video.dispatchEvent(new Event("timeupdate"));
		});
		expect(media.pause).toHaveBeenCalledTimes(1);
		expect(time.t).toBe(700);
		expect(clip.querySelector(".st-vframe-over")?.textContent).toContain(
			"Clip ended · Replay from 8:10",
		);
	});

	test("a clip whose source is not a FOSDEM talk says so and has no <video>", async () => {
		const { block } = await draw(echo(), { videos: {} });
		const clip = block("kube-proxy");
		expect(clip.querySelector("video")).toBeNull();
		expect(clip.textContent).toContain(
			"This clip's video is not a FOSDEM talk.",
		);
	});

	test("CC on asks study.transcript for the span's window and sets a blob: track labelled machine-made", async () => {
		const { SUBTITLES_KEY } = await import("./pages/study/video.tsx");
		localStorage.removeItem(SUBTITLES_KEY);
		const transcript = mock(
			async (_input: unknown): Promise<StudyTranscriptOutput> => ({
				talk: {
					year: 2025,
					room: "ud2120",
					slug: SLUG,
					talkUrl: fosdem().talkUrl,
				},
				media: { webm: true, mp4: true },
				cues: [{ start: 491, end: 494.5, text: "So the agent <hooks> in" }],
				from: 485,
				to: 705,
				truncated: false,
				nextFrom: null,
				total: { cues: 337, seconds: 1789 },
			}),
		);
		const { block, click, act } = await draw(echo(), { transcript });
		const clip = block("kube-proxy");
		// Off by default: no track, no call.
		expect(clip.querySelector("track")).toBeNull();
		const cc = clip.querySelector("button.st-cc") as HTMLButtonElement;
		expect(cc.getAttribute("aria-pressed")).toBe("false");
		await click(cc);
		await act(async () => {
			await Promise.resolve();
		});
		expect(transcript.mock.calls).toEqual([
			[{ url: fosdem().vtt, from: 485, to: 705 }],
		]);
		const track = clip.querySelector("track") as HTMLTrackElement;
		expect(track.getAttribute("src")?.startsWith("blob:")).toBe(true);
		expect(track.getAttribute("kind")).toBe("subtitles");
		expect(track.getAttribute("label")).toBe("English (machine-made)");
		expect(cc.getAttribute("aria-pressed")).toBe("true");
		expect(localStorage.getItem(SUBTITLES_KEY)).toBe("on");
		await click(cc);
		expect(localStorage.getItem(SUBTITLES_KEY)).toBe("off");
		const { toVtt } = await import("./pages/study/video.tsx");
		expect(toVtt([{ start: 491, end: 494.5, text: "a <b> & c" }])).toBe(
			"WEBVTT\n\n00:08:11.000 --> 00:08:14.500\na &lt;b&gt; &amp; c\n",
		);
	});
});

describe("playlists and a reading on a topic page", () => {
	test("nothing loads before play: every player is preload none with no src, and only the open per-clip item has one", async () => {
		const document_ = videoPage();
		const { host, block } = await draw(echo(document_), {
			document: document_,
			videos: VIDEOS,
		});
		const videos = [...host.querySelectorAll("video")];
		// The clip, the stops clip and the open per-clip item; plain plays only on Play all.
		expect(videos).toHaveLength(3);
		for (const v of videos) {
			expect(v.getAttribute("preload")).toBe("none");
			expect(v.hasAttribute("src")).toBe(false);
		}
		expect(block("per-clip").querySelectorAll("video")).toHaveLength(1);
		expect(block("plain").querySelector("video")).toBeNull();
		// An attribution line under every player.
		expect(host.querySelectorAll(".st-attrib a[href*='fosdem']")).toHaveLength(
			3,
		);
	});

	test("stops: a time update just before stop 1 pauses there and opens it; stop 2 waits for stop 1; the answer carries the stop's key", async () => {
		const document_ = videoPage();
		const answer = echo(document_);
		const { block, click, act } = await draw(answer, {
			document: document_,
			videos: VIDEOS,
		});
		const stops = block("stops");
		const dots = [
			...stops.querySelectorAll("button.st-stop"),
		] as HTMLButtonElement[];
		expect(dots).toHaveLength(2);
		// The clip runs 300 to 1000 s; the stops are at 600 and 900.
		expect(dots[0]?.style.left).toBe(`${(300 / 700) * 100}%`);
		expect(dots[0]?.disabled).toBe(false);
		expect(dots[1]?.disabled).toBe(true);
		const video = stops.querySelector("video") as HTMLVideoElement;
		const time = { t: 300 };
		const media = stubMedia(video, time);
		await act(async () => {
			media.playing();
			video.dispatchEvent(new Event("play"));
		});
		time.t = 599.8;
		await act(async () => {
			video.dispatchEvent(new Event("timeupdate"));
			await new Promise((r) => setTimeout(r, 40));
		});
		expect(media.pause).toHaveBeenCalledTimes(1);
		const question = stops.querySelector(".st-stops-q") as HTMLElement;
		expect(document.activeElement).toBe(question);
		expect(question.getAttribute("aria-label")).toBe("Stop 1 of 2 · 10:00");
		expect(question.textContent).toContain(
			"When does a Java agent add its instrumentation?",
		);
		// The Continue button's place is held before the answer.
		const go = stops.querySelector(".st-stops-go button") as HTMLButtonElement;
		expect(go.classList.contains("st-invisible")).toBe(true);
		await click(question.querySelectorAll(".st-choice")[0] as Element);
		expect(answer.mock.calls).toEqual([
			["stops", { kind: "choice", choice: 0 }, "inject"],
		]);
		expect(dots[0]?.classList.contains("done")).toBe(true);
		expect(dots[1]?.disabled).toBe(false);
		expect(go.classList.contains("st-invisible")).toBe(false);
		// Continue plays on and opens stop 2.
		await click(go);
		expect(video.play).toHaveBeenCalled();
		expect(question.getAttribute("aria-label")).toBe("Stop 2 of 2 · 15:00");
	});

	test("stops: an error on the last source shows the FOSDEM link and keeps the questions", async () => {
		const document_ = videoPage();
		const answer = echo(document_);
		const { block, click, act } = await draw(answer, {
			document: document_,
			videos: VIDEOS,
		});
		const stops = block("stops");
		const sources = stops.querySelectorAll("video source");
		await act(async () => {
			sources[1]?.dispatchEvent(new Event("error"));
		});
		const frame = stops.querySelector(".st-vframe-over");
		expect(frame?.textContent).toContain("This video cannot load here.");
		const link = frame?.querySelector("a");
		expect(link?.textContent).toBe("Watch on the FOSDEM page");
		expect(link?.getAttribute("href")).toBe(fosdem().talkUrl);
		await click(stops.querySelectorAll(".st-stops-q .st-choice")[0] as Element);
		expect(answer.mock.calls).toEqual([
			["stops", { kind: "choice", choice: 0 }, "inject"],
		]);
	});

	test("per-clip: clip 3 is locked until clip 2's questions are answered; only the open clip mounts a player", async () => {
		const document_ = videoPage();
		const answer = echo(document_);
		const { block, click } = await draw(answer, {
			document: document_,
			videos: VIDEOS,
		});
		const list = block("per-clip");
		const states = () =>
			[...list.querySelectorAll(".st-pl-state")].map((s) => s.textContent);
		expect(states()).toEqual([
			"Watching now",
			"Up next",
			"Locked until clip 2 is answered",
		]);
		expect(
			list.querySelectorAll(".st-pl-item")[2]?.classList.contains("locked"),
		).toBe(true);
		expect(list.querySelectorAll("video")).toHaveLength(1);
		await click(list.querySelectorAll(".st-pl-body .st-choice")[0] as Element);
		expect(answer.mock.calls).toEqual([
			["per-clip", { kind: "choice", choice: 0 }, "zero-code-q"],
		]);
		// Clip 2 is ready; clip 3 is next, still locked: its title opens nothing.
		expect(states()).toEqual(["1 of 1", "Ready to play", "Up next"]);
		const third = list.querySelectorAll(".st-pl-item")[2];
		expect(third?.classList.contains("next")).toBe(true);
		expect(third?.querySelector("button")).toBeNull();
		expect(list.querySelector(".st-pl-progress")?.textContent).toContain(
			"1 of 3 done, 8 minutes left",
		);
	});

	test("plain: a tick toggles aria-pressed and sends { kind: clip, watched } with the item's key", async () => {
		const document_ = videoPage();
		const answer = echo(document_);
		const { block, click } = await draw(answer, {
			document: document_,
			videos: VIDEOS,
			lastAttempts: {
				"plain#agents": { correct: null, at: NOW.toISOString(), watched: true },
			},
		});
		const list = block("plain");
		const ticks = [...list.querySelectorAll("button.st-tick")];
		expect(ticks.map((t) => t.getAttribute("aria-pressed"))).toEqual([
			"false",
			"true",
		]);
		await click(ticks[0] as Element);
		expect(ticks[0]?.getAttribute("aria-pressed")).toBe("true");
		await click(ticks[0] as Element);
		expect(ticks[0]?.getAttribute("aria-pressed")).toBe("false");
		expect(answer.mock.calls).toEqual([
			["plain", { kind: "clip", watched: true }, "intro"],
			["plain", { kind: "clip", watched: false }, "intro"],
		]);
		expect(list.textContent).toContain("Play all, 6 minutes");
		expect(list.textContent).toContain("Total 6:27");
	});

	test("a reading: the passage is a blockquote with cite, attributed and linked, and its check sends the check's key", async () => {
		const document_ = videoPage();
		const answer = echo(document_);
		const { block, click } = await draw(answer, {
			document: document_,
			videos: VIDEOS,
		});
		const reading = block("reading");
		const quote = reading.querySelector("blockquote");
		expect(quote?.getAttribute("cite")).toBe(FIXTURE_SOURCES[5]?.url);
		expect(quote?.textContent).toContain("Our story starts in early 2024.");
		expect(reading.querySelector(".st-attrib")?.textContent).toBe(
			"Martha Lambert · From Dashboard Soup to Observability Lasagna: Building Better Layers · QCon London 2025, InfoQ",
		);
		const watch = [...reading.querySelectorAll("a")].find(
			(a) => a.textContent === "Watch the talk on InfoQ →",
		);
		expect(watch?.getAttribute("href")).toBe(FIXTURE_SOURCES[5]?.url);
		await click(reading.querySelectorAll(".st-choice")[0] as Element);
		expect(answer.mock.calls).toEqual([
			["reading", { kind: "choice", choice: 0 }, "product"],
		]);
		expect(reading.querySelector(".st-choice.right")).not.toBeNull();
	});
});

describe("the study routes", () => {
	test("#study/topic/<slug> names the part and the slug", () => {
		const route = parseHash("#study/topic/k8s-networking");
		expect(route.view).toBe("study");
		expect(route.part).toBe("topic");
		expect(route.sub).toBe("k8s-networking");
	});

	test("#study/session?minutes=30 and #study", () => {
		const session = parseHash("#study/session?minutes=30");
		expect(session.part).toBe("session");
		expect(session.params.get("minutes")).toBe("30");
		expect(parseHash("#study").part).toBeNull();
		expect(parseHash("#submission/12/apply")).toMatchObject({
			id: 12,
			part: "12",
			sub: "apply",
		});
	});
});

// ST4: drills and diagrams --------------------------------------------------

const DRILL = exampleDrill;

/** A drill run in the fake DOM, holding its progress as the drill screen does. */
async function drawDrill(
	options: {
		progress?: DrillProgress;
		submit?: (
			choices: number[],
			durationMs: number,
		) => Promise<DrillVerdict | null>;
		/** Inside <StrictMode>, as the dev server runs it. */
		strict?: boolean;
	} = {},
) {
	const { act, useState, StrictMode } = await import("react");
	const { createRoot } = await import("react-dom/client");
	const { DrillRun } = await import("./pages/study/drill.tsx");
	const submit =
		options.submit ??
		mock(async (choices: number[]) => {
			const verdict = gradeDrill(DRILL, { kind: "drill", choices });
			return "invalid" in verdict ? null : verdict;
		});
	const saved: DrillProgress[] = [];
	// biome-ignore lint/correctness/noComponentHookFactories: the harness closes over this test's options and DrillRun, loaded after the fake DOM
	function Harness() {
		const [progress, setProgress] = useState<DrillProgress>(
			options.progress ?? { choices: [], step: 0, startedAt: Date.now() },
		);
		return (
			<DrillRun
				topic="incident-response"
				blockKey="checkout"
				props={DRILL}
				dataset={exampleDataset}
				cards={[
					{
						id: 7,
						front: "At a 14.4x burn rate, what share goes in one hour?",
					},
					{ id: 8, front: "What comes before the root cause?", inDeck: true },
				]}
				why={[]}
				mode="screen"
				progress={progress}
				onProgress={(next) => {
					saved.push(next);
					setProgress(next);
				}}
				submit={submit}
			/>
		);
	}
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(
			options.strict ? (
				<StrictMode>
					<Harness />
				</StrictMode>
			) : (
				<Harness />
			),
		);
	});
	const click = async (element: Element | null | undefined) => {
		if (!element) throw new Error("nothing to click");
		await act(async () => {
			element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
	};
	const choices = () => [...host.querySelectorAll(".st-drill-step .st-choice")];
	const button = (text: string) =>
		[...host.querySelectorAll("button")].find((b) =>
			b.textContent?.startsWith(text),
		);
	/** Picks option `i`, then presses Next decision or See the debrief. */
	const move = async (i: number) => {
		await click(choices()[i]);
		await click(button("Next decision") ?? button("See the debrief"));
	};
	return { host, click, choices, button, move, submit, saved };
}

describe("the drill", () => {
	test("draws its alert, three panels and the log", async () => {
		const { host } = await drawDrill();
		expect(host.querySelector(".st-alert-strip")?.textContent).toContain(
			"CheckoutLatencySLOBurn",
		);
		const panels = host.querySelectorAll(".st-panel");
		expect(panels).toHaveLength(3);
		for (const panel of panels) {
			expect(panel.querySelector("svg path.st-ln")?.getAttribute("d")).toMatch(
				/^M0 /,
			);
		}
		// The p99 panel has its SLO line and the 13:58 deploy marker, and is past it at 14:05.
		expect(panels[0]?.querySelector(".st-thr")).not.toBeNull();
		expect(panels[0]?.querySelectorAll(".st-marker")).toHaveLength(1);
		expect(panels[0]?.querySelector(".st-pv")?.classList.contains("bad")).toBe(
			true,
		);
		expect(host.querySelectorAll(".st-logs > div")).toHaveLength(4);
	});

	test("a consequence shows only after a choice, in a cell laid out before it", async () => {
		const { host, choices, click, button } = await drawDrill();
		const cells = host.querySelectorAll(".st-consequence");
		expect(cells).toHaveLength(3);
		expect(host.querySelectorAll(".st-consequence.shown")).toHaveLength(0);
		expect(button("Next decision")?.hidden).toBe(true);
		await click(choices()[1]);
		const shown = host.querySelectorAll(".st-consequence.shown");
		expect(shown).toHaveLength(1);
		expect(shown[0]?.textContent).toContain("Partly right");
		expect(shown[0]?.textContent).toContain("Ten minutes later");
		expect(choices()[1]?.classList.contains("meh")).toBe(true);
		expect(button("Next decision")?.hidden).toBe(false);
		// One move per decision.
		await click(choices()[0]);
		expect(host.querySelectorAll(".st-consequence.shown")).toHaveLength(1);
	});

	test("a meh first move walks the branch and the debrief names the missed rule", async () => {
		const { host, move, submit } = await drawDrill();
		await move(1);
		expect(
			host.querySelector(".st-drill-step .st-eyebrow")?.textContent,
		).toContain("Decision 2");
		expect(host.querySelector(".st-drill-q")?.textContent).toContain(
			"p99 is 1.4 s",
		);
		await move(0);
		await move(0);
		expect(submit).toHaveBeenCalledTimes(1);
		expect((submit as ReturnType<typeof mock>).mock.calls[0]?.[0]).toEqual([
			1, 0, 0,
		]);
		const debrief = host.querySelector(".st-debrief");
		expect(debrief?.querySelector(".st-score")?.textContent).toBe("3 of 4");
		const missed = debrief?.querySelector(".st-rubric li.miss");
		expect(missed?.textContent).toContain("Check recent changes");
		expect(missed?.textContent).toContain("You never checked what changed");
		expect(debrief?.querySelectorAll(".st-rubric li.hit")).toHaveLength(3);
		const timeline = [...host.querySelectorAll(".st-timeline li")].map(
			(li) => li.textContent,
		);
		expect(timeline).toEqual([
			"14:05~Partly rightdug into traces",
			"14:10✓Good moverolled back to v2.40.3",
			"14:16✓Good movedeclared, updated, watched",
		]);
	});

	test("the best run scores 4 of 4, lists the cards and sends { kind: drill, choices } once", async () => {
		const answer = mock(
			async (
				block: string,
				given: DrillAnswer,
			): Promise<DrillVerdict | null> => {
				const verdict = gradeDrill(DRILL, given);
				expect(block).toBe("checkout");
				return "invalid" in verdict ? null : verdict;
			},
		);
		const { host, move } = await drawDrill({
			submit: (choices) => answer("checkout", { kind: "drill", choices }),
		});
		for (const i of bestPath(DRILL)) await move(i);
		expect(answer.mock.calls).toEqual([
			["checkout", { kind: "drill", choices: [0, 0, 0] }],
		]);
		expect(host.querySelector(".st-score")?.textContent).toBe("4 of 4");
		const cards = [...host.querySelectorAll(".st-drill-cards li")].map(
			(li) => li.textContent,
		);
		expect(cards).toEqual([
			"At a 14.4x burn rate, what share goes in one hour?",
			"What comes before the root cause?already in your deck",
		]);
		expect(host.querySelector(".st-best summary")?.textContent).toBe(
			"What a strong answer looks like",
		);
	});

	test("a bad first move adds the extra step", async () => {
		const { host, move } = await drawDrill();
		await move(2);
		expect(
			host.querySelector(".st-drill-step .st-eyebrow")?.textContent,
		).toContain("14:08");
		expect(host.querySelector(".st-drill-q")?.textContent).toContain(
			"failing outright",
		);
		await move(0);
		await move(0);
		await move(0);
		expect(host.querySelector(".st-score")?.textContent).toBe("3 of 4");
	});

	test("resumes at the stored decision with the moves made so far", async () => {
		const { host, saved } = await drawDrill({
			progress: { choices: [2, 0], step: 1, startedAt: Date.now() },
		});
		// The second decision, answered: its consequence shows and Next waits.
		expect(host.querySelector(".st-drill-q")?.textContent).toContain(
			"failing outright",
		);
		expect(host.querySelector(".st-consequence.shown")?.textContent).toContain(
			"The primary is back at 14:09",
		);
		const timeline = [...host.querySelectorAll(".st-timeline li")].map(
			(li) => li.textContent,
		);
		expect(timeline).toEqual([
			"14:05✗Bad moverestarted Postgres",
			"14:08✓Good movewaited for recovery",
		]);
		expect(saved).toHaveLength(0);
	});
});

describe("the session player with a drill", () => {
	test("a stored session resumes the drill at its step, and the keys pick a move", async () => {
		const { act } = await import("react");
		const { createRoot } = await import("react-dom/client");
		const { StudySession } = await import("./pages/study/StudySession.tsx");
		const stored: StoredSession = {
			id: "8a5c3f9e-2b7d-4c1e-9f6a-0d2b4c6e8f10",
			minutes: 12,
			startedAt: new Date().toISOString(),
			items: [
				{
					kind: "drill",
					topic: "incident-response",
					pageVersion: 1,
					block: "checkout",
					props: DRILL,
					dataset: exampleDataset,
					cards: [],
					source: null,
					why: [],
					last: null,
				},
			],
			index: 0,
			results: [null],
			topics: [],
			moreDue: 0,
			pending: [],
			drill: { choices: [0], step: 1, startedAt: Date.now() },
		};
		localStorage.setItem(SESSION_KEY, JSON.stringify(stored));
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(<StudySession minutes={12} />);
		});
		expect(
			host.querySelector(".st-drill-step .st-eyebrow")?.textContent,
		).toContain("Decision 2");
		expect(host.querySelector(".st-drill-q")?.textContent).toContain(
			"p99 is 1.4 s",
		);
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
		});
		expect(host.querySelector(".st-consequence.shown")?.textContent).toContain(
			"The rollback finishes at 14:12",
		);
		const kept = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "{}");
		expect(kept.drill.choices).toEqual([0, 0]);
		await act(async () => {
			root.unmount();
		});
		localStorage.removeItem(SESSION_KEY);
	});
});

describe("the drill on a topic page", () => {
	const drillPage = fixtureDrillPage({
		source: 1,
		dataset: 4,
		cards: [11, 12],
	});

	test("shows the alert, its size and a link to run it", async () => {
		const { block } = await draw(echo(), {
			document: drillPage,
			topic: "incident-response",
		});
		const drill = block("checkout");
		expect(drill.querySelector(".st-alert-strip")?.textContent).toContain(
			"CheckoutLatencySLOBurn",
		);
		expect(drill.textContent).toContain("3 to 4 decisions · rubric of 4");
		expect(drill.textContent).toContain("Not run yet.");
		const link = drill.querySelector("a.st-btn") as HTMLAnchorElement;
		expect(link.getAttribute("href")).toBe(
			"#study/drill/incident-response?block=checkout",
		);
		expect(link.textContent).toBe("Start the drill");
	});

	test("shows the last run's score", async () => {
		const { block } = await draw(echo(), {
			document: drillPage,
			topic: "incident-response",
			lastAttempts: {
				checkout: {
					correct: false,
					at: NOW.toISOString(),
					score: { score: 3, max: 4 },
				},
			},
		});
		expect(block("checkout").textContent).toContain("Last run 3 of 4");
	});
});

describe("the diagram", () => {
	const withDiagram: PageDocument = structuredClone(page);
	withDiagram.elements["pod-to-pod"] = fixtureDiagram(1);
	const root = withDiagram.elements[withDiagram.root];
	if (root?.type === "Page") root.children?.splice(-1, 0, "pod-to-pod");
	const diagram = fixtureDiagram(1);
	if (diagram.type !== "Diagram") throw new Error("no diagram");
	const props = diagram.props;

	test("draws every node and edge in both orientations", async () => {
		const { block } = await draw(echo(), { document: withDiagram });
		const svgs = block("pod-to-pod").querySelectorAll("svg.st-diagram-svg");
		expect([...svgs].map((s) => s.getAttribute("data-orientation"))).toEqual([
			"landscape",
			"portrait",
		]);
		const landscape = layoutDiagram(props, "landscape");
		expect(svgs[0]?.getAttribute("viewBox")).toBe(
			`0 0 ${landscape.width} ${landscape.height}`,
		);
		expect(svgs[1]?.getAttribute("viewBox")).toMatch(/^0 0 320 /);
		for (const svg of svgs) {
			const nodes = [...svg.querySelectorAll(".st-node")].map((n) =>
				n.getAttribute("data-node"),
			);
			expect(nodes.sort()).toEqual(props.nodes.map((n) => n.key).sort());
			const edges = [...svg.querySelectorAll(".st-wire")].map((w) =>
				w.getAttribute("data-edge"),
			);
			expect(edges.sort()).toEqual(
				props.edges.map((e) => `${e.from}>${e.to}`).sort(),
			);
			expect(svg.querySelectorAll(".st-wire.alt")).toHaveLength(1);
			expect(svg.querySelectorAll(".st-step")).toHaveLength(3);
			expect(svg.querySelectorAll(".st-zone")).toHaveLength(2);
			expect(svg.querySelectorAll(".st-node.emphasis")).toHaveLength(1);
		}
		expect(
			block("pod-to-pod").querySelectorAll(".st-diagram-steps li"),
		).toHaveLength(3);
	});

	test("each drawing is never shrunk, and landscape shows only where its column holds it", async () => {
		const { block } = await draw(echo(), { document: withDiagram });
		const frame = block("pod-to-pod").querySelector(".st-diagram");
		const [wide, tall] = [
			...(frame?.querySelectorAll("svg.st-diagram-svg") ?? []),
		] as SVGElement[];
		const landscape = layoutDiagram(props, "landscape");
		// One viewBox unit is at least one CSS pixel, so 12 px text stays 12 px.
		expect(wide?.style.maxWidth).toBe(`${landscape.width}px`);
		expect(wide?.style.minWidth).toBe(`${landscape.width}px`);
		expect(tall?.style.minWidth).toBe("320px");
		const id = frame?.getAttribute("data-diagram");
		expect(id).toBeTruthy();
		const css = frame?.querySelector("style")?.textContent ?? "";
		expect(css).toContain(`@container (min-width: ${landscape.width}px)`);
		expect(css).toContain(`[data-diagram="${id}"]`);
	});

	test("titles, notes and wire labels are drawn whole, a line per text element, at 12 px or more", async () => {
		const { block } = await draw(echo(), { document: withDiagram });
		const svg = block("pod-to-pod").querySelector("svg.portrait");
		const layout = layoutDiagram(props, "portrait");
		const words = (s: string) => s.replace(/\s+/g, "");
		for (const box of layout.boxes) {
			const node = svg?.querySelector(`[data-node="${box.key}"]`);
			const lines = [...(node?.querySelectorAll("text") ?? [])].map(
				(t) => t.textContent ?? "",
			);
			expect(lines).toEqual([...box.label, ...box.note]);
		}
		const labels = [...(svg?.querySelectorAll(".st-wire-label") ?? [])];
		expect(labels.map((l) => words(l.textContent ?? "")).sort()).toEqual(
			props.edges.flatMap((e) => (e.label ? [words(e.label)] : [])).sort(),
		);
		for (const text of svg?.querySelectorAll("text") ?? [])
			expect(Number(text.getAttribute("font-size"))).toBeGreaterThanOrEqual(12);
		expect(svg?.textContent).not.toContain("…");
	});

	test("a visually hidden list names every edge", async () => {
		const { block } = await draw(echo(), { document: withDiagram });
		const list = block("pod-to-pod").querySelector("ul.st-sr");
		const items = [...(list?.querySelectorAll("li") ?? [])].map(
			(li) => li.textContent,
		);
		expect(items).toHaveLength(props.edges.length);
		expect(items[0]).toBe("Pod A → veth pair, step 1");
		expect(items).toContain(
			"veth pair → Node eth0, labelled overlay, the overlay shortcut",
		);
	});
});

describe("the drill route", () => {
	test("#study/drill/<slug>?block=<key>", () => {
		const route = parseHash("#study/drill/incident-response?block=checkout");
		expect(route.part).toBe("drill");
		expect(route.sub).toBe("incident-response");
		expect(route.params.get("block")).toBe("checkout");
	});
});

describe("a run of checks in the session", () => {
	test("an answered check stays on screen with its explanation when its key joins the kept parts", async () => {
		const { act, useState } = await import("react");
		const { createRoot } = await import("react-dom/client");
		const { CheckSequence } = await import("./pages/study/items.tsx");
		const reading = fixtureReading({ reading: 6 });
		if (reading.type !== "Reading") throw new Error("no reading");
		const finished = mock(() => {});
		// biome-ignore lint/correctness/noComponentHookFactories: the harness keeps the parts as the player does
		function Harness() {
			const [parts, setParts] = useState<string[]>([]);
			return (
				<CheckSequence
					topic="k8s-networking"
					blockKey="reading"
					checks={reading.type === "Reading" ? reading.props.checks : []}
					skip={parts}
					label="Question"
					submit={async () => null}
					onPart={(key) => setParts((p) => [...p, key])}
					onFinish={finished}
				/>
			);
		}
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(<Harness />);
		});
		await act(async () => {
			host
				.querySelector(".st-choice")
				?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(host.textContent).not.toContain("Every question here is answered");
		expect(host.querySelector(".st-explain.shown")).not.toBeNull();
		const go = [...host.querySelectorAll("button")].find((b) =>
			b.textContent?.startsWith("Continue"),
		);
		await act(async () => {
			go?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(finished).toHaveBeenCalledWith({ answered: 1, right: 1 });
		await act(async () => root.unmount());
	});
});

describe("a stops part after a reload", () => {
	async function drawPart(kept: { parts: string[]; right: string[] }) {
		const { act } = await import("react");
		const { createRoot } = await import("react-dom/client");
		const { PlaylistPart } = await import("./pages/study/playlist.tsx");
		const lists = fixturePlaylists({ primary: 1, video: 3 });
		if (lists.stops.type !== "Playlist") throw new Error("no stops");
		const props = lists.stops.props;
		if (props.mode !== "stops") throw new Error("no stops");
		const keys = props.stops.map((s) => s.key);
		const finished = mock((_: { answered: number; right: number }) => {});
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(
				<PlaylistPart
					item={{
						kind: "playlist",
						topic: "k8s-networking",
						pageVersion: 1,
						block: "stops",
						props,
						part: { mode: "stops" },
						videos: { "stops#clip": fosdem() },
						sources: [],
						why: [],
						done: [],
					}}
					done={kept.parts}
					kept={kept}
					submit={async () => null}
					onPart={() => {}}
					onFinish={finished}
					onWatched={() => {}}
					onPhase={() => {}}
					busy={false}
					error={null}
				/>,
			);
		});
		return { host, keys, finished, act, root };
	}

	test("every stop answered before the reload: shown as answered, 'All stops answered' and Continue with the whole tally", async () => {
		const lists = fixturePlaylists({ primary: 1, video: 3 });
		const props = lists.stops.props as { stops: { key: string }[] };
		const keys = props.stops.map((s) => s.key);
		const { host, finished, act, root } = await drawPart({
			parts: keys,
			right: keys.slice(0, 1),
		});
		const dots = [...host.querySelectorAll("button.st-stop")];
		expect(dots.every((d) => d.classList.contains("done"))).toBe(true);
		expect(host.textContent).toContain("All stops answered");
		const go = [...host.querySelectorAll("button")].find((b) =>
			b.textContent?.startsWith("Continue"),
		);
		expect(go).toBeDefined();
		await act(async () => {
			go?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(finished).toHaveBeenCalledWith({ answered: keys.length, right: 1 });
		await act(async () => root.unmount());
	});
});

describe("stops and seeking", () => {
	async function playingStops() {
		const document_ = videoPage();
		const { block, act } = await draw(echo(document_), {
			document: document_,
			videos: VIDEOS,
		});
		const stops = block("stops");
		const video = stops.querySelector("video") as HTMLVideoElement;
		const time = { t: 300 };
		const media = stubMedia(video, time);
		await act(async () => {
			media.playing();
			video.dispatchEvent(new Event("play"));
		});
		const jump = async (t: number, event = "timeupdate") => {
			time.t = t;
			await act(async () => {
				video.dispatchEvent(new Event(event));
				await new Promise((r) => setTimeout(r, 20));
			});
		};
		const question = stops.querySelector(".st-stops-q") as HTMLElement;
		return { stops, video, time, media, jump, question };
	}

	test("a seek past the clip's end opens the first unanswered stop instead of ending the clip", async () => {
		// The clip runs 300 to 1000 s; the stops are at 600 and 900.
		const { stops, time, media, jump, question } = await playingStops();
		await jump(1000.4);
		expect(media.pause).toHaveBeenCalled();
		expect(time.t).toBe(600);
		expect(question.getAttribute("aria-label")).toBe("Stop 1 of 2 · 10:00");
		expect(stops.textContent).not.toContain("Clip ended");
	});

	test("a jump past two stops at once (a background tab) opens the earliest unanswered one", async () => {
		const { time, media, jump, question } = await playingStops();
		await jump(950);
		expect(media.pause).toHaveBeenCalledTimes(1);
		expect(time.t).toBe(600);
		expect(question.getAttribute("aria-label")).toBe("Stop 1 of 2 · 10:00");
	});

	test("a seek after the span's end is clamped back to the end, once", async () => {
		const { block, act } = await draw(echo());
		const clip = block("kube-proxy");
		const video = clip.querySelector("video") as HTMLVideoElement;
		const time = { t: 490 };
		const media = stubMedia(video, time);
		await act(async () => {
			media.playing();
			video.dispatchEvent(new Event("play"));
		});
		let sets = 0;
		Object.defineProperty(video, "currentTime", {
			configurable: true,
			get: () => time.t,
			set: (value: number) => {
				sets += 1;
				time.t = value;
				// A browser fires seeking again for a seek made in the handler.
				video.dispatchEvent(new Event("seeking"));
			},
		});
		time.t = 900;
		await act(async () => {
			video.dispatchEvent(new Event("seeking"));
		});
		expect(time.t).toBe(700);
		expect(sets).toBe(1);
	});
});

describe("a session drill's clock", () => {
	test("starts when the drill is shown, not when the item before it was", async () => {
		const { act } = await import("react");
		const { createRoot } = await import("react-dom/client");
		const { StudySession } = await import("./pages/study/StudySession.tsx");
		const lists = fixturePlaylists({ primary: 1, video: 3 });
		const realNow = Date.now;
		let now = realNow();
		Date.now = () => now;
		const t0 = now;
		try {
			const stored: StoredSession = {
				id: "8a5c3f9e-2b7d-4c1e-9f6a-0d2b4c6e8f11",
				minutes: 12,
				startedAt: new Date(t0).toISOString(),
				items: [
					{
						// A part no longer on the page: its Continue moves on with no request.
						kind: "playlist",
						topic: "k8s-networking",
						pageVersion: 1,
						block: "plain",
						props: lists.plain.props,
						part: { mode: "plain", item: "gone" },
						videos: {},
						sources: [],
						why: [],
						done: [],
					},
					{
						kind: "drill",
						topic: "incident-response",
						pageVersion: 1,
						block: "checkout",
						props: DRILL,
						dataset: exampleDataset,
						cards: [],
						source: null,
						why: [],
						last: null,
					},
				],
				index: 0,
				results: [null, null],
				topics: [],
				moreDue: 0,
				pending: [],
			};
			localStorage.setItem(SESSION_KEY, JSON.stringify(stored));
			const host = document.createElement("div");
			document.body.append(host);
			const root = createRoot(host);
			await act(async () => {
				root.render(<StudySession minutes={12} />);
			});
			now = t0 + 10 * 60_000;
			const go = [...host.querySelectorAll("button")].find((b) =>
				b.textContent?.startsWith("Continue"),
			);
			await act(async () => {
				go?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
			});
			expect(host.querySelector(".st-drill")).not.toBeNull();
			now = t0 + 11 * 60_000;
			await act(async () => {
				document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
			});
			const kept = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "{}");
			expect(kept.drill.choices).toEqual([0]);
			expect(kept.drill.startedAt).toBe(t0 + 10 * 60_000);
			await act(async () => root.unmount());
		} finally {
			Date.now = realNow;
			localStorage.removeItem(SESSION_KEY);
		}
	});
});

describe("under StrictMode (the dev server)", () => {
	async function strictVideo(autoStart: boolean) {
		const { act, StrictMode } = await import("react");
		const { createRoot } = await import("react-dom/client");
		const { FosdemVideo } = await import("./pages/study/video.tsx");
		const events: string[] = [];
		const proto = HTMLMediaElement.prototype;
		const saved = { play: proto.play, load: proto.load, pause: proto.pause };
		proto.play = async function (this: HTMLMediaElement) {
			const sources = [...this.querySelectorAll("source")];
			events.push(
				`play ${sources.every((x) => x.getAttribute("src")) ? "with" : "without"} sources`,
			);
		};
		proto.load = () => {
			events.push("load");
		};
		proto.pause = () => {};
		const refused = mock(() => {});
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<StrictMode>
						<FosdemVideo
							video={fosdem()}
							clip={{
								title: "t",
								room: "ud2120",
								speakers: "s",
								start: 10,
								end: 70,
							}}
							autoStart={autoStart}
							onRefused={refused}
						/>
					</StrictMode>,
				);
			});
		} finally {
			Object.assign(proto, saved);
		}
		return { host, events, refused, root, act };
	}

	test("the video keeps its sources", async () => {
		const { host, root, act } = await strictVideo(false);
		const srcs = [...host.querySelectorAll("source")].map((x) =>
			x.getAttribute("src"),
		);
		expect(srcs).toEqual([
			`${fosdem().webm}#t=10,70`,
			`${fosdem().mp4}#t=10,70`,
		]);
		await act(async () => root.unmount());
	});

	test("autoStart plays with the sources in place and is not refused", async () => {
		const { events, refused, root, act } = await strictVideo(true);
		expect(events.at(-1)).toBe("play with sources");
		expect(refused).not.toHaveBeenCalled();
		await act(async () => root.unmount());
	});

	test("a drill resumed at its debrief sends its run once", async () => {
		const submit = mock(async (choices: number[]) => {
			const verdict = gradeDrill(DRILL, { kind: "drill", choices });
			return "invalid" in verdict ? null : verdict;
		});
		await drawDrill({
			strict: true,
			submit,
			progress: { choices: [0, 0, 0], step: 3, startedAt: Date.now() },
		});
		expect(submit).toHaveBeenCalledTimes(1);
	});
});

describe("web leftovers", () => {
	/** Renders, and returns the console.error lines React wrote meanwhile. */
	async function errorsWhile(render: () => Promise<void>) {
		const seen: string[] = [];
		const before = console.error;
		console.error = (...args: unknown[]) => {
			seen.push(args.map(String).join(" "));
		};
		try {
			await render();
		} finally {
			console.error = before;
		}
		return seen;
	}

	test("toVtt keeps every cue on its own: no line break and no --> from the text", async () => {
		const { toVtt } = await import("./pages/study/video.tsx");
		const vtt = toVtt([
			{ start: 1, end: 2, text: "a\n\n00:00:05.000 --> 00:00:06.000\nb" },
		]);
		expect(vtt.split("-->")).toHaveLength(2);
		expect(vtt).toBe(
			"WEBVTT\n\n00:00:01.000 --> 00:00:02.000\na 00:00:05.000 --&gt; 00:00:06.000 b\n",
		);
	});

	test("the subtitle blob made after the player unmounted is freed", async () => {
		const { SUBTITLES_KEY, FosdemVideo, TranscriptContext } = await import(
			"./pages/study/video.tsx"
		);
		const { act } = await import("react");
		const { createRoot } = await import("react-dom/client");
		localStorage.setItem(SUBTITLES_KEY, "off");
		let answer: (value: StudyTranscriptOutput) => void = () => {};
		const transcript = () =>
			new Promise<StudyTranscriptOutput>((resolve) => {
				answer = resolve;
			});
		const created: string[] = [];
		const revoked: string[] = [];
		const { createObjectURL, revokeObjectURL } = URL;
		URL.createObjectURL = () => {
			const url = `blob:test/${created.length}`;
			created.push(url);
			return url;
		};
		URL.revokeObjectURL = (url: string) => {
			revoked.push(url);
		};
		try {
			const host = document.createElement("div");
			document.body.append(host);
			const root = createRoot(host);
			await act(async () => {
				root.render(
					<TranscriptContext.Provider value={transcript}>
						<FosdemVideo
							video={fosdem()}
							clip={{
								title: "t",
								room: "ud2120",
								speakers: "s",
								start: 10,
								end: 70,
							}}
						/>
					</TranscriptContext.Provider>,
				);
			});
			await act(async () => {
				host
					.querySelector("button.st-cc")
					?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
			});
			await act(async () => root.unmount());
			await act(async () => {
				answer({
					talk: { year: 2025, room: "ud2120", slug: SLUG, talkUrl: "" },
					media: { webm: true, mp4: true },
					cues: [{ start: 10, end: 12, text: "hi" }],
					from: 5,
					to: 75,
					truncated: false,
					nextFrom: null,
					total: { cues: 1, seconds: 12 },
				});
				await Promise.resolve();
			});
			expect(revoked).toEqual(created);
		} finally {
			URL.createObjectURL = createObjectURL;
			URL.revokeObjectURL = revokeObjectURL;
			localStorage.removeItem(SUBTITLES_KEY);
		}
	});

	test("the drill timeline names each grade in text, not colour alone", async () => {
		const { host } = await drawDrill({
			progress: { choices: [2, 0], step: 1, startedAt: Date.now() },
		});
		const items = [...host.querySelectorAll(".st-timeline li.done")];
		expect(
			items.map((li) => li.querySelector(".st-tl-grade")?.textContent),
		).toEqual(["Bad move", "Good move"]);
	});

	test("Next decision moves focus to the new decision's heading", async () => {
		const { host, click, choices, button } = await drawDrill();
		await click(choices()[0]);
		await click(button("Next decision"));
		const heading = host.querySelector(".st-drill-q");
		expect(heading?.textContent).toContain("p99 is 1.4 s");
		expect(document.activeElement).toBe(heading);
	});

	test("a diagram with two equal steps and a reading with two equal paragraphs draw with unique keys", async () => {
		const { act } = await import("react");
		const { createRoot } = await import("react-dom/client");
		const { DiagramBlock } = await import("./pages/study/diagram.tsx");
		const { ReadingBlock } = await import("./pages/study/reading.tsx");
		const diagram = fixtureDiagram(1);
		const reading = fixtureReading({ reading: 6 });
		if (diagram.type !== "Diagram" || reading.type !== "Reading")
			throw new Error("fixtures");
		const steps = diagram.props.steps ?? ["1. a"];
		const diagramProps = { ...diagram.props, steps: [steps[0], steps[0]] };
		const readingProps = {
			...reading.props,
			passage: `${reading.props.passage}\n\nAgain.\n\nAgain.`,
		};
		const errors = await errorsWhile(async () => {
			const host = document.createElement("div");
			document.body.append(host);
			const root = createRoot(host);
			await act(async () => {
				root.render(
					<>
						<DiagramBlock props={diagramProps as typeof diagram.props} />
						<ReadingBlock
							topic="k8s-networking"
							blockKey="reading"
							props={readingProps}
							source={null}
							submit={async () => null}
						/>
					</>,
				);
			});
			await act(async () => root.unmount());
		});
		expect(errors.filter((e) => e.includes("same key"))).toEqual([]);
	});
});

describe("headings and prompts", () => {
	test("a short hyphenated token stays on one line; a long one may still break", async () => {
		const { renderToStaticMarkup } = await import("react-dom/server");
		const { keepTokens } = await import("./pages/study/items.tsx");
		const html = renderToStaticMarkup(
			<h3>
				{keepTokens(
					"dc-1 stopped at 14:02 and dc-2 a minute later; kube-controller-manager-leader-election lost us-east-1.",
				)}
			</h3>,
		);
		expect(html).toContain('<span class="st-nobr">dc-1</span>');
		expect(html).toContain('<span class="st-nobr">dc-2</span>');
		expect(html).toContain('<span class="st-nobr">us-east-1.</span>');
		expect(html).toContain(" kube-controller-manager-leader-election ");
		expect(html.replace(/<[^>]+>/g, "")).toBe(
			"dc-1 stopped at 14:02 and dc-2 a minute later; kube-controller-manager-leader-election lost us-east-1.",
		);
	});
});

// ST6: the war room, the debrief, the story bank, practice -------------------

const ST6_NOW = new Date().toISOString();
const LONG_TITLE =
	"Pessoa Especialista Sênior de Engenharia de Plataformas | Observability & Runtime Engineering";

function st6Story(id: number, title: string, reviewed: boolean): StoryView {
	return {
		id,
		title,
		situation: "The pager went off 140 times a week.",
		task: "Cut the noise without missing incidents.",
		action: "Moved alerts to SLO burn rates and deleted most rules.",
		result: "31 pages a week and no missed incident.",
		competencies: ["ownership", "delivery"],
		cvItemId: null,
		origin: reviewed ? "user" : "ai",
		originNote: reviewed ? null : "From your debrief note",
		reviewed,
		reviewedAt: reviewed ? ST6_NOW : null,
		createdAt: ST6_NOW,
		updatedAt: ST6_NOW,
	};
}

function stage(id: number, name: StageRow["stage"], day: string): StageRow {
	return {
		id,
		stage: name,
		enteredAt: `${day}T12:00:00.000Z`,
		outcome: null,
		note: null,
		personId: null,
		setBy: "user",
	};
}

const EMPTY_PREVIEW = {
	cards: 0,
	clips: 0,
	checks: 0,
	handsOn: 0,
	drills: 0,
	readings: 0,
	stories: 0,
	probes: 0,
	minutes: 0,
};

function warRoom(linked: boolean): StudyCompanyData {
	const company = {
		id: 7,
		name: "Example Bank",
		website: null,
		linkedinUrl: null,
		description: "A bank in São Paulo.",
		notes: null,
		createdAt: ST6_NOW,
		updatedAt: ST6_NOW,
	};
	if (!linked) {
		return {
			company,
			applications: [],
			totalApplications: 0,
			candidates: [
				{
					submissionId: 31,
					title: "Backend Engineer",
					companyName: "Example Bank",
				},
			],
			focus: null,
			shared: [],
			noPosting: [],
			asked: [],
			stories: [],
			preview: EMPTY_PREVIEW,
			shakyProbes: [],
			people: [],
		};
	}
	const at = new Date(Date.now() + 3 * 86_400_000).toISOString();
	return {
		company,
		applications: [
			{
				submissionId: 11,
				title: "Site Reliability Engineer",
				companyName: "Example Bank",
				postingId: 4,
				stage: "interviewing",
				stages: [
					stage(1, "applied", "2026-11-20"),
					stage(2, "screening", "2026-11-26"),
					stage(3, "interviewing", "2026-12-01"),
				],
				interview: {
					at,
					kind: "technical",
					covers: "Kubernetes networking and SQL indexing",
					stageId: 3,
					setBy: "page",
					stories: [],
				},
				debriefs: [
					{
						id: 5,
						submissionId: 11,
						title: "Site Reliability Engineer",
						companyName: "Example Bank",
						stageId: 2,
						kind: "recruiter_screen",
						heldOn: "2026-11-26",
						note: null,
						createdBy: "page",
						createdAt: ST6_NOW,
						updatedAt: ST6_NOW,
						counts: { nailed: 1, shaky: 0, blanked: 1 },
						questions: [],
					},
				],
				readiness: 0.3,
				weakest: "k8s-networking",
				blankedTopics: 1,
				topics: ["k8s-networking", "sql-indexes"],
				weakTopics: [],
				brief: null,
			},
			{
				submissionId: 12,
				title: LONG_TITLE,
				companyName: "Example Bank",
				postingId: null,
				stage: "applied",
				stages: [stage(4, "applied", "2026-11-24")],
				interview: null,
				debriefs: [],
				readiness: null,
				weakest: null,
				blankedTopics: 0,
				topics: ["k8s-networking"],
				weakTopics: [],
				brief: null,
			},
		],
		totalApplications: 2,
		candidates: [],
		focus: 11,
		shared: [
			{
				slug: "k8s-networking",
				title: "Kubernetes networking",
				count: 2,
				of: 2,
				mastery: 0.2,
				asked: "blanked",
				quotes: [{ submissionId: 11, quote: "Deep Kubernetes networking." }],
			},
		],
		noPosting: [{ submissionId: 12, title: LONG_TITLE }],
		asked: [
			{
				questionId: 9,
				debriefId: 5,
				submissionId: 11,
				kind: "recruiter_screen",
				heldOn: "2026-11-26",
				text: "How does a Service route to a pod?",
				outcome: "blanked",
				topic: "k8s-networking",
			},
		],
		stories: [{ picked: false, story: st6Story(1, "Halving the pager", true) }],
		preview: { ...EMPTY_PREVIEW, checks: 3, probes: 1, minutes: 10 },
		shakyProbes: [],
		people: [
			{
				id: 2,
				companyId: 7,
				name: "Ana Souza",
				role: "Technical recruiter",
				linkedinUrl: "https://www.linkedin.com/in/example-recruiter",
				email: "ana@example.com",
				message: null,
				notes: null,
				createdAt: ST6_NOW,
				updatedAt: ST6_NOW,
			},
		],
	};
}

async function mount(node: React.ReactNode) {
	const { act } = await import("react");
	const { createRoot } = await import("react-dom/client");
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(node);
	});
	return {
		host,
		act,
		click: async (el: Element | null | undefined) => {
			if (!el) throw new Error("nothing to click");
			await act(async () => {
				(el as HTMLElement).click();
			});
		},
		done: async () => {
			await act(async () => root.unmount());
			host.remove();
		},
	};
}

/** Every element whose own text, class or attributes say "sample". */
function samples(host: Element): Element[] {
	return [host, ...host.querySelectorAll("*")].filter((el) => {
		const own = [...el.childNodes]
			.filter((n) => n.nodeType === 3)
			.map((n) => n.textContent ?? "")
			.join(" ");
		const attrs = [...el.attributes].map((a) => a.value).join(" ");
		return /sample/i.test(`${own} ${attrs}`);
	});
}

describe("the war room (ST6)", () => {
	test("a seeded company: its real stage rows, the debrief, the round, and no element saying sample", async () => {
		const { WarRoom } = await import("./pages/study/StudyCompany.tsx");
		const m = await mount(<WarRoom data={warRoom(true)} />);
		const cols = [...m.host.querySelectorAll(".st-tl-cols > li")];
		expect(cols.map((c) => c.querySelector("h3")?.textContent)).toEqual([
			"Applied",
			"Screening",
			"Recruiter screen · debrief",
			"Interviewing",
			"Technical round",
		]);
		expect(cols.at(-1)?.className).toContain("now");
		expect(cols.at(-1)?.textContent).toContain(
			"Kubernetes networking and SQL indexing",
		);
		// The shared topic, its count and its "asked" mark; the question asked.
		expect(m.host.querySelector(".st-rank summary")?.textContent).toContain(
			"2 / 2",
		);
		expect(m.host.querySelector(".st-asked")?.textContent).toBe(
			"asked · blanked",
		);
		expect(m.host.querySelector(".st-asked-list")?.textContent).toContain(
			"How does a Service route to a pod?",
		);
		// Both roles are named, the long Portuguese title whole.
		expect(m.host.querySelector(".st-war-apps")?.textContent).toContain(
			LONG_TITLE,
		);
		expect(m.host.querySelector(".st-people")?.textContent).toContain(
			"Ana Souza",
		);
		expect(samples(m.host)).toEqual([]);
		await m.done();
	});

	test("choosing the other application shows only its own stage row and the interview form", async () => {
		const { WarRoom } = await import("./pages/study/StudyCompany.tsx");
		const m = await mount(<WarRoom data={warRoom(true)} />);
		const select = m.host.querySelector(
			".st-war-select select",
		) as HTMLSelectElement;
		await m.act(async () => {
			select.value = "12";
			select.dispatchEvent(new Event("change", { bubbles: true }));
		});
		const cols = [...m.host.querySelectorAll(".st-tl-cols > li")];
		expect(cols.map((c) => c.querySelector("h3")?.textContent)).toEqual([
			"Applied",
			"No interview scheduled",
		]);
		expect(cols.at(-1)?.querySelector("form.st-ivform")).not.toBeNull();
		await m.done();
	});

	test("each debrief on the timeline has an Edit link to its form", async () => {
		const { WarRoom } = await import("./pages/study/StudyCompany.tsx");
		const data = warRoom(true);
		const app = data.applications[0];
		const debrief = app?.debriefs[0];
		if (!app || !debrief) throw new Error("no debrief in the fixture");
		const m = await mount(<WarRoom data={data} />);
		const edit = m.host.querySelector(
			".st-col.debrief a.st-debrief-edit",
		) as HTMLAnchorElement | null;
		expect(edit?.textContent).toBe("Edit");
		expect(edit?.getAttribute("href")).toBe(
			`#study/debrief/${app.submissionId}?edit=${debrief.id}`,
		);
		await m.done();
	});

	test("an application with no stage row reads No stage recorded, never saved", async () => {
		const { WarRoom } = await import("./pages/study/StudyCompany.tsx");
		const data = warRoom(true);
		const second = data.applications[1];
		if (!second) throw new Error("no second application");
		second.stage = null;
		second.stages = [];
		const m = await mount(<WarRoom data={data} />);
		const select = m.host.querySelector(
			".st-war-select select",
		) as HTMLSelectElement;
		expect(select.options[1]?.textContent).toContain("No stage recorded");
		await m.act(async () => {
			select.value = "12";
			select.dispatchEvent(new Event("change", { bubbles: true }));
		});
		expect(m.host.querySelector(".st-war-role")?.textContent).toContain(
			"No stage recorded",
		);
		expect(m.host.querySelector(".st-war-role")?.textContent).not.toContain(
			"Saved",
		);
		await m.done();
	});

	test("a company with no linked application: its empty state lists the candidates to link", async () => {
		const { WarRoom } = await import("./pages/study/StudyCompany.tsx");
		const m = await mount(<WarRoom data={warRoom(false)} />);
		expect(m.host.textContent).toContain(
			"No application is linked to this company yet.",
		);
		const li = m.host.querySelector(".st-war-list li");
		expect(li?.textContent).toContain("Backend Engineer");
		expect(li?.querySelector("button")?.textContent).toBe("Link");
		expect(m.host.querySelector(".st-tl-cols")).toBeNull();
		expect(m.host.textContent).toContain("No people recorded.");
		expect(samples(m.host)).toEqual([]);
		await m.done();
	});
});

describe("the debrief form (ST6)", () => {
	test("refuses Save until every question has an outcome, then sends advanceStage true by default", async () => {
		const { DebriefForm } = await import("./pages/study/StudyDebrief.tsx");
		const sent: StudyDebriefInput[] = [];
		const m = await mount(
			<DebriefForm
				subject={{
					id: 11,
					title: "Site Reliability Engineer",
					companyName: "Example Bank",
					companyId: 7,
					currentStage: "applied",
					latestStageAt: null,
				}}
				today={new Date().toLocaleDateString("en-CA")}
				interview={{
					at: new Date(Date.now() - 86_400_000).toISOString(),
					kind: "technical",
				}}
				topics={[{ slug: "k8s-networking", title: "Kubernetes networking" }]}
				save={async (input) => {
					sent.push(input);
					return {};
				}}
				suggest={async () => ({ topics: [] })}
			/>,
		);
		const save = () =>
			m.host.querySelector('button[type="submit"]') as HTMLButtonElement;
		const paste = m.host.querySelector(
			".st-df-paste textarea",
		) as HTMLTextAreaElement;
		const { act } = m;
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(
				HTMLTextAreaElement.prototype,
				"value",
			)?.set;
			setter?.call(
				paste,
				"How does a Service route to a pod?\nTell me about an incident.",
			);
			paste.dispatchEvent(new Event("input", { bubbles: true }));
		});
		const add = [...m.host.querySelectorAll("button")].find(
			(b) => b.textContent === "Add these as questions",
		);
		await m.click(add);
		const rows = [...m.host.querySelectorAll(".st-df-row")];
		expect(rows).toHaveLength(2);
		expect(save().disabled).toBe(true);
		expect(m.host.querySelector(".st-df-missing")?.textContent).toContain(
			"how 2 questions went",
		);
		await m.click(rows[0]?.querySelector(".st-df-outcome .blanked"));
		expect(save().disabled).toBe(true);
		await m.click(rows[1]?.querySelector(".st-df-outcome .nailed"));
		expect(save().disabled).toBe(false);
		// The checkbox is ticked by default (L45).
		const box = m.host.querySelector(".st-df-check input") as HTMLInputElement;
		expect(box.checked).toBe(true);
		expect(m.host.querySelector(".st-df-check")?.textContent).toContain(
			"Also mark the application as interviewing",
		);
		await m.click(save());
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({
			submissionId: 11,
			kind: "technical",
			advanceStage: true,
			questions: [
				{ text: "How does a Service route to a pod?", outcome: "blanked" },
				{ text: "Tell me about an incident.", outcome: "nailed" },
			],
		});
		expect(sent[0]?.questions[0]).not.toHaveProperty("topic");
		await m.done();
	});
});

describe("the story bank (ST6)", () => {
	test("a draft is drawn only under Drafts from Claude, never with the user's stories", async () => {
		const { StoryBank } = await import("./pages/study/StudyStories.tsx");
		const noop = async () => ({});
		const m = await mount(
			<StoryBank
				stories={[
					st6Story(1, "Halving the pager", true),
					st6Story(2, "A draft Claude wrote", false),
				]}
				cvItems={[]}
				actions={{ save: noop, review: noop, remove: noop, practise: noop }}
			/>,
		);
		const yours = m.host.querySelector('[aria-label="Your stories"]');
		const drafts = m.host.querySelector('[aria-label="Drafts from Claude"]');
		expect(drafts?.querySelector("h2")?.textContent).toBe(
			"Drafts from Claude · not yours until you review them",
		);
		expect(yours?.textContent).toContain("Halving the pager");
		expect(yours?.textContent).not.toContain("A draft Claude wrote");
		expect(drafts?.textContent).toContain("A draft Claude wrote");
		expect(drafts?.textContent).toContain("From your debrief note");
		expect(drafts?.textContent).not.toContain("Halving the pager");
		// Only the user's own stories can be practised.
		expect(drafts?.textContent).not.toContain("Practise");
		await m.done();
	});

	test("the war room lists only the stories study.company sends, never a draft from the bank", async () => {
		const { WarRoom } = await import("./pages/study/StudyCompany.tsx");
		const m = await mount(<WarRoom data={warRoom(true)} />);
		const titles = [...m.host.querySelectorAll(".st-story h3")].map(
			(h) => h.textContent,
		);
		expect(titles).toEqual(["Halving the pager"]);
		await m.done();
	});
});

describe("the study routes of ST6", () => {
	test("the war room, the debrief, the story bank, the probes and the sheet", () => {
		expect(parseHash("#study/company/7")).toMatchObject({
			view: "study",
			part: "company",
			sub: "7",
		});
		expect(parseHash("#study/debrief/11")).toMatchObject({
			part: "debrief",
			sub: "11",
		});
		expect(parseHash("#study/stories")).toMatchObject({
			part: "stories",
			sub: null,
		});
		expect(parseHash("#study/probes").part).toBe("probes");
		expect(parseHash("#study/sheet/11")).toMatchObject({
			part: "sheet",
			sub: "11",
		});
		const mock = parseHash(
			"#study/session?minutes=20&submissionId=11&preset=mock&round=technical",
		);
		expect(mock.part).toBe("session");
		expect(mock.params.get("preset")).toBe("mock");
		expect(mock.params.get("round")).toBe("technical");
	});
});

describe("story and probe practice (ST6)", () => {
	test("a story: the timer shows, the checklist is held hidden, the ticks suggest a grade the user can change, and study.practice is called once", async () => {
		const { StoryItem } = await import("./pages/study/practice.tsx");
		const calls: { outcome: string; covered: number[] }[] = [];
		const finished: string[] = [];
		const m = await mount(
			<StoryItem
				mode="session"
				story={st6Story(1, "Halving the pager", true)}
				picked
				last={null}
				why={[]}
				submit={async (p) => {
					calls.push({ outcome: p.outcome, covered: p.covered });
				}}
				onDone={(p) => finished.push(p.outcome)}
			/>,
		);
		const item = m.host.querySelector(".st-pr");
		expect(m.host.querySelector('[role="timer"]')?.textContent).toContain(
			"2:00 left",
		);
		// The four STAR parts are laid out before the reveal, so it moves nothing.
		const points = m.host.querySelectorAll(".st-pr-points button");
		expect(points).toHaveLength(4);
		expect(
			m.host.querySelector(".st-pr-points")?.getAttribute("aria-hidden"),
		).toBe("true");
		expect(item?.className).not.toContain("revealed");
		const reveal = [...m.host.querySelectorAll("button")].find(
			(b) => b.textContent === "Show the checklist",
		);
		await m.click(reveal);
		expect(item?.className).toContain("revealed");
		await m.click(points[0]);
		await m.click(points[1]);
		await m.click(points[2]);
		const pressed = () =>
			m.host.querySelector('.st-pr-seg [aria-pressed="true"]')?.className;
		expect(pressed()).toBe("shaky");
		expect(m.host.querySelector(".st-pr-grades legend")?.textContent).toContain(
			"suggested from your ticks",
		);
		await m.click(m.host.querySelector(".st-pr-seg .nailed"));
		expect(pressed()).toBe("nailed");
		const save = [...m.host.querySelectorAll(".st-dock button")].find((b) =>
			b.textContent?.startsWith("Save"),
		);
		await m.click(save);
		await m.click(save);
		expect(calls).toEqual([{ outcome: "nailed", covered: [0, 1, 2] }]);
		expect(finished).toEqual(["nailed"]);
		await m.done();
	});

	test("a probe: the CV line and question, its points ticked by keys, blanked suggested with none", async () => {
		const { ProbeItem } = await import("./pages/study/practice.tsx");
		const { createRef } = await import("react");
		const handle = createRef<{ act: (a: KeyAction) => void }>();
		const calls: { outcome: string; covered: number[] }[] = [];
		const m = await mount(
			<ProbeItem
				ref={handle}
				mode="session"
				probe={{
					id: 4,
					question: "How did you measure 37%?",
					points: ["Before and after", "Over what period", "Who checked it"],
				}}
				cvItem={{ id: 9, slug: "cut", title: "Acme", text: "Cut costs 37%." }}
				last={null}
				why={[]}
				submit={async (p) => {
					calls.push({ outcome: p.outcome, covered: p.covered });
				}}
				onDone={() => {}}
			/>,
		);
		expect(m.host.querySelector(".st-cvline")?.textContent).toContain(
			"Cut costs 37%.",
		);
		expect(m.host.querySelector("h2")?.textContent).toBe(
			"How did you measure 37%?",
		);
		await m.act(async () => handle.current?.act({ type: "reveal" }));
		expect(
			m.host.querySelector('.st-pr-seg [aria-pressed="true"]')?.className,
		).toBe("blanked");
		await m.act(async () => handle.current?.act({ type: "tick", index: 1 }));
		await m.act(async () => handle.current?.act({ type: "tick", index: 2 }));
		expect(
			m.host.querySelector('.st-pr-seg [aria-pressed="true"]')?.className,
		).toBe("shaky");
		await m.act(async () =>
			handle.current?.act({ type: "rate", outcome: "blanked" }),
		);
		await m.act(async () => handle.current?.act({ type: "continue" }));
		await m.act(async () => handle.current?.act({ type: "continue" }));
		expect(calls).toEqual([{ outcome: "blanked", covered: [1, 2] }]);
		await m.done();
	});
});
