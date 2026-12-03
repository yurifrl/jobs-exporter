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
	type PageDocument,
	shuffledOrder,
	type Verdict,
} from "@exporter/blocks";
import type { CardView, SourceView, StudyPage } from "@exporter/contract";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// The fixture page the API tests and the seed script use (data only).
import {
	FIXTURE_SOURCES,
	fixtureDiagram,
	fixtureDrillPage,
	fixturePage,
} from "../../../packages/study/src/fixtures.ts";
import {
	type DrillProgress,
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

async function draw(
	answer: (block: string, given: Answer) => Promise<Verdict | null>,
	options: {
		document?: PageDocument;
		topic?: string;
		lastAttempts?: StudyPage["lastAttempts"];
	} = {},
) {
	const { act } = await import("react");
	const { createRoot } = await import("react-dom/client");
	const { StudyBlocks } = await import("./pages/study/StudyBlocks.tsx");
	const checked = checkPage(options.document ?? page);
	if (!checked.ok) throw new Error("the fixture page does not pass");
	const document_: PageDocument = checked.document;
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(
			<StudyBlocks
				document={document_}
				data={{
					topic: options.topic ?? "k8s-networking",
					cards: Object.fromEntries(
						CARD_IDS.map((id) => [String(id), card(id)]),
					),
					sources: { "1": source(1, 0), "3": source(3, 2) },
					why: {
						summary: {
							kind: "source",
							text: "source: Kubernetes docs: Service",
						},
					},
					changed: [],
					lastAttempts: options.lastAttempts ?? {},
					videos: {
						"kube-proxy": {
							year: 2025,
							talkUrl:
								"https://archive.fosdem.org/2025/schedule/event/fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation",
							webm: "https://video.fosdem.org/2025/ud2120/fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation.av1.webm",
							mp4: "https://video.fosdem.org/2025/ud2120/fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation.mp4",
							vtt: "https://video.fosdem.org/2025/ud2120/fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation.vtt",
						},
					},
					datasets: {},
					now: NOW,
					answer,
				}}
			/>,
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
	return { host, click, type, block };
}

/** The server's verdict is the page's own, as the shared checker gives it. */
function echo() {
	return mock(
		async (_block: string, given: Answer): Promise<Verdict | null> => {
			const { gradeCheck } = await import("@exporter/blocks");
			const element = page.elements[_block];
			if (element?.type !== "Check") return null;
			const verdict = gradeCheck(element.props, given);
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

	test("a clip shows one line about its FOSDEM talk and loads nothing, until the video web slice", async () => {
		const { block } = await draw(echo());
		const clip = block("kube-proxy");
		expect(clip.querySelector("iframe, video")).toBeNull();
		expect(clip.textContent).toContain("A FOSDEM 2025 talk");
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
	} = {},
) {
	const { act, useState } = await import("react");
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
		root.render(<Harness />);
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
			"14:05dug into traces",
			"14:10rolled back to v2.40.3",
			"14:16declared, updated, watched",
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
			"14:05restarted Postgres",
			"14:08waited for recovery",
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
		expect(svgs[0]?.getAttribute("viewBox")).toMatch(/^0 0 720 /);
		expect(svgs[1]?.getAttribute("viewBox")).toMatch(/^0 0 360 /);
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
