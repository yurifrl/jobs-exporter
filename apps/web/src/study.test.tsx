import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import {
	type Answer,
	checkPage,
	type PageDocument,
	shuffledOrder,
	type Verdict,
} from "@exporter/blocks";
import type { CardView, SourceView } from "@exporter/contract";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// The fixture page the API tests and the seed script use (data only).
import {
	FIXTURE_SOURCES,
	fixturePage,
} from "../../../packages/study/src/fixtures.ts";
import { parseHash } from "./route.ts";

// The page is drawn in a fake DOM, registered before React is loaded. The
// fake DOM loads no iframe page and says so on the console for every clip;
// that one line is dropped.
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
) {
	const { act } = await import("react");
	const { createRoot } = await import("react-dom/client");
	const { StudyBlocks } = await import("./pages/study/StudyBlocks.tsx");
	const checked = checkPage(page);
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
					topic: "k8s-networking",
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
					lastAttempts: {},
					videoIds: { "kube-proxy": "0Omvgd7Hg1I" },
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

	test("a clip is a youtube-nocookie embed of its span, with no autoplay", async () => {
		const { block } = await draw(echo());
		const frame = block("kube-proxy").querySelector(
			"iframe",
		) as HTMLIFrameElement;
		const src = frame.getAttribute("src") ?? "";
		expect(
			src.startsWith("https://www.youtube-nocookie.com/embed/0Omvgd7Hg1I?"),
		).toBe(true);
		expect(src).toContain("start=752");
		expect(src).toContain("end=1002");
		expect(src).not.toContain("autoplay");
		expect(frame.getAttribute("referrerpolicy")).toBe(
			"strict-origin-when-cross-origin",
		);
		expect(frame.getAttribute("title")).toBe(
			"How kube-proxy programs iptables",
		);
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
