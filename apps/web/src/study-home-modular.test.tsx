// The modular home: the layout functions, the carousel, the components, the
// layout changes with their rollback, and the Edit home sheet. The API client
// is mocked as in study-home-web.test.tsx.

import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	mock,
	test,
} from "bun:test";
import type {
	EntryView,
	HomeComponentId,
	HomeLayout,
	StudyHome,
	TopicSummary,
} from "@exporter/contract";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

beforeAll(async () => {
	GlobalRegistrator.register();
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
	realClient = await import("./client.ts");
});
let realClient: typeof import("./client.ts");
afterAll(() => {
	mock.module("./client.ts", () => realClient);
	GlobalRegistrator.unregister();
});
afterEach(() => {
	location.hash = "";
	document.body.innerHTML = "";
});

const NOW = "2026-12-04T09:00:00.000Z";
const TODAY = "2026-12-04";

type Handler = (input: unknown) => unknown;
type Seen = { op: string; input: unknown };

function fakeClient(handlers: Record<string, Handler>): Seen[] {
	const seen: Seen[] = [];
	const fake = new Proxy(
		{},
		{
			get: (_, ns) =>
				new Proxy(
					{},
					{
						get: (__, op) => async (input: unknown) => {
							const name = `${String(ns)}.${String(op)}`;
							seen.push({ op: name, input });
							const handler = handlers[name];
							if (handler === undefined) return new Promise(() => {});
							return handler(input);
						},
					},
				),
		},
	);
	mock.module("./client.ts", () => ({ ...realClient, client: fake }));
	return seen;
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
		key: async (el: Element | Document, key: string) => {
			await act(async () => {
				el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
			});
		},
		wait: async (ms: number) => {
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, ms));
			});
		},
		done: async () => {
			await act(async () => root.unmount());
			host.remove();
		},
	};
}

function entry(id: string, over: Partial<EntryView> = {}): EntryView {
	return {
		id,
		kind: "check",
		group: "check",
		subtype: "order",
		count: null,
		title: `Title of ${id}`,
		summary: `Summary of ${id}`,
		topic: { slug: "k8s", title: "Kubernetes" },
		why: null,
		addedAt: NOW,
		changedAt: NOW,
		day: TODAY,
		addedDay: TODAY,
		minutes: 4,
		state: "notTried",
		due: null,
		progress: null,
		score: 1,
		starred: false,
		off: false,
		start: { to: "block", topic: "k8s", block: id },
		...over,
	};
}

const IDS: HomeComponentId[] = [
	"highlight",
	"upNext",
	"new",
	"hot",
	"topics",
	"starred",
	"byKind",
	"readiness",
	"history",
];

function layout(
	over: Partial<
		Record<HomeComponentId, { on?: boolean; pinned?: boolean }>
	> = {},
	order: HomeComponentId[] = IDS,
): HomeLayout {
	return {
		components: order.map((id) => ({
			id,
			on: over[id]?.on ?? true,
			pinned: over[id]?.pinned ?? false,
		})),
	};
}

const PREVIEW = {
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

function home(over: Partial<StudyHome> = {}): StudyHome {
	return {
		today: TODAY,
		interview: null,
		previews: { "5": PREVIEW, "12": PREVIEW, "30": PREVIEW },
		readiness: [],
		topics: [],
		minutesByDay: [{ day: TODAY, minutes: 12 }],
		counts: { topics: 1, pages: 1, cards: 0, due: 0 },
		nextDueAt: null,
		debriefDue: [],
		highlight: {
			entry: entry("hl"),
			reasons: ["Asked for by 8 of 14 applications."],
		},
		upNext: [entry("u1"), entry("u2"), entry("u3")],
		new: {
			day: TODAY,
			added: 4,
			changed: 1,
			entries: [entry("n1"), entry("n2")],
		},
		hot: [
			{
				entry: entry("h1"),
				demand: 0.6,
				inPlay: 9,
				activeCount: 14,
				mastery: 0.2,
				gap: 0.8,
				urgency: 1,
				score: 5.66,
			},
			{
				entry: entry("h2"),
				demand: 0.5,
				inPlay: 3,
				activeCount: 14,
				mastery: null,
				gap: 1,
				urgency: 1,
				score: 3,
			},
		],
		starred: [entry("s1", { starred: true })],
		byKind: [
			{ group: "topic", total: 4, new: 1, due: 0, done: 3 },
			{ group: "cards", total: 3, new: 0, due: 2, done: 1 },
			{ group: "check", total: 2, new: 0, due: 0, done: 2 },
			{ group: "drill", total: 2, new: 0, due: 0, done: 0 },
			{ group: "video", total: 3, new: 0, due: 0, done: 1 },
		],
		layout: layout(),
		...over,
	} as StudyHome;
}

function topic(
	slug: string,
	title: string,
	over: Partial<TopicSummary> = {},
): TopicSummary {
	return {
		id: slug.length,
		slug,
		title,
		demand: [],
		cvEvidence: [],
		demandSetAt: null,
		pageVersion: 1,
		createdAt: NOW,
		updatedAt: NOW,
		demandCount: 0,
		inPlay: 0,
		activeCount: 0,
		mastery: null,
		score: 1,
		demandShare: 0,
		gap: 1,
		urgency: 1,
		asked: null,
		cvFactor: 1,
		cards: { live: 0, new: 0, due: 0 },
		nearestInterview: null,
		pageProblems: [],
		...over,
	};
}

const text = (el: Element | null | undefined) => el?.textContent ?? "";
const titles = (host: Element) =>
	[...host.querySelectorAll("section.st-mod")].map((s) =>
		s.getAttribute("aria-label"),
	);
const mod = (host: Element, title: string) =>
	host.querySelector(`section.st-mod[aria-label="${title}"]`) as HTMLElement;
const button = (root: Element, label: string) =>
	[...root.querySelectorAll("button")].find(
		(b) => text(b).trim() === label || b.getAttribute("aria-label") === label,
	) as HTMLButtonElement | undefined;
type Sent = { components: { id: string; on: boolean; pinned: boolean }[] };
const order = (calls: Seen[]) => {
	const last = calls.filter((c) => c.op === "study.setHomeLayout").at(-1);
	if (!last) throw new Error("setHomeLayout was not called");
	return (last.input as Sent).components;
};

async function modules(
	data: StudyHome,
	handlers: Record<string, Handler> = {},
) {
	const seen = fakeClient({
		"study.setHomeLayout": (input) => input,
		"study.star": (input) => input,
		...handlers,
	});
	const { HomeModules } = await import("./pages/study/home/HomeModules.tsx");
	const { StarProvider } = await import("./pages/study/home/stars.tsx");
	const m = await mount(
		<StarProvider>
			<HomeModules home={data} />
		</StarProvider>,
	);
	return { m, seen };
}

describe("layout functions", () => {
	test("pin moves a component to the top, in order, and unpin leaves it there", async () => {
		const { togglePin, normalise } = await import(
			"./pages/study/home/layout.ts"
		);
		const pinned = togglePin(layout().components, "hot");
		expect(pinned.map((s) => s.id).slice(0, 3)).toEqual([
			"hot",
			"highlight",
			"upNext",
		]);
		expect(pinned[0]?.pinned).toBe(true);
		const two = togglePin(pinned, "history");
		expect(two.slice(0, 2).map((s) => s.id)).toEqual(["hot", "history"]);
		expect(normalise(two)).toEqual(two);
	});

	test("move swaps with the neighbour of the same pin group, skipping hidden ones in the menu", async () => {
		const { move, canMove } = await import("./pages/study/home/layout.ts");
		const slots = layout({ new: { on: false } }).components;
		// Among the visible, hot moves above upNext, jumping the hidden new
		// (which stays where it was relative to hot).
		expect(
			move(slots, "hot", -1, true)
				.map((s) => s.id)
				.slice(0, 4),
		).toEqual(["highlight", "hot", "new", "upNext"]);
		// Among all, hot swaps with new.
		expect(
			move(slots, "hot", -1, false)
				.map((s) => s.id)
				.slice(1, 4),
		).toEqual(["upNext", "hot", "new"]);
		expect(canMove(slots, "highlight", -1, false)).toBe(false);
		expect(canMove(slots, "history", 1, false)).toBe(false);
		const pinned = layout({ highlight: { pinned: true } }).components;
		expect(canMove(pinned, "upNext", -1, false)).toBe(false);
	});

	test("setOn and showAll", async () => {
		const { setOn, showAll } = await import("./pages/study/home/layout.ts");
		const off = setOn(layout().components, "hot", false);
		expect(off.find((s) => s.id === "hot")?.on).toBe(false);
		expect(showAll(off).every((s) => s.on)).toBe(true);
	});
});

describe("carouselPosition", () => {
	test("says which cards are in view and whether an end is reached", async () => {
		const { carouselPosition } = await import("./pages/study/home/carousel.ts");
		const base = { cardWidth: 200, gap: 20, count: 7, scrollWidth: 1540 };
		expect(
			carouselPosition({ ...base, scrollLeft: 0, clientWidth: 680 }),
		).toEqual({ first: 1, last: 3, atStart: true, atEnd: false });
		expect(
			carouselPosition({ ...base, scrollLeft: 440, clientWidth: 680 }),
		).toEqual({ first: 3, last: 5, atStart: false, atEnd: false });
		expect(
			carouselPosition({ ...base, scrollLeft: 860, clientWidth: 680 }),
		).toEqual({ first: 5, last: 7, atStart: false, atEnd: true });
		expect(
			carouselPosition({
				...base,
				count: 0,
				scrollLeft: 0,
				clientWidth: 680,
				scrollWidth: 0,
			}),
		).toEqual({ first: 0, last: 0, atStart: true, atEnd: true });
	});
});

describe("the carousel", () => {
	function stub(
		rail: HTMLElement,
		m: { left: number; client: number; width: number },
	) {
		for (const [key, value] of Object.entries({
			scrollLeft: m.left,
			clientWidth: m.client,
			scrollWidth: m.width,
		}))
			Object.defineProperty(rail, key, { value, configurable: true });
	}

	test("arrow buttons scroll the rail by a card, and are disabled at the ends", async () => {
		const { m } = await modules(home());
		const rail = m.host.querySelector(".st-rail") as HTMLElement;
		expect(rail.getAttribute("tabindex")).toBe("0");
		expect(rail.getAttribute("aria-label")).toBe("Continue and up next");
		const calls: { left?: number }[] = [];
		rail.scrollBy = ((o: { left?: number }) => calls.push(o)) as never;
		stub(rail, { left: 0, client: 300, width: 1000 });
		await m.act(async () => {
			rail.dispatchEvent(new Event("scroll"));
			await new Promise((r) => setTimeout(r, 40));
		});
		const prev = button(m.host, "Previous cards");
		const next = button(m.host, "Next cards");
		expect(prev?.disabled).toBe(true);
		expect(next?.disabled).toBe(false);
		await m.click(next);
		expect((calls[0]?.left ?? 0) > 0).toBe(true);
		stub(rail, { left: 700, client: 300, width: 1000 });
		await m.act(async () => {
			rail.dispatchEvent(new Event("scroll"));
			await new Promise((r) => setTimeout(r, 40));
		});
		expect(button(m.host, "Next cards")?.disabled).toBe(true);
		expect(button(m.host, "Previous cards")?.disabled).toBe(false);
		await m.click(button(m.host, "Previous cards"));
		expect((calls[1]?.left ?? 0) < 0).toBe(true);
		await m.done();
	});

	test("ArrowRight and ArrowLeft on the focused rail scroll it; the position reads 1–3 of 3", async () => {
		const { m } = await modules(home());
		const rail = m.host.querySelector(".st-rail") as HTMLElement;
		const calls: { left?: number }[] = [];
		rail.scrollBy = ((o: { left?: number }) => calls.push(o)) as never;
		stub(rail, { left: 0, client: 300, width: 1000 });
		await m.key(rail, "ArrowRight");
		await m.key(rail, "ArrowLeft");
		expect((calls[0]?.left ?? 0) > 0).toBe(true);
		expect((calls[1]?.left ?? 0) < 0).toBe(true);
		expect(text(m.host.querySelector(".st-rail-pos"))).toMatch(/of 3$/);
		await m.done();
	});

	test("with nothing up next it says so in one line", async () => {
		const { m } = await modules(home({ upNext: [] }));
		expect(text(mod(m.host, "Continue and up next"))).toContain(
			"Nothing to continue: everything is done.",
		);
		await m.done();
	});
});

describe("the home's components", () => {
	test("render in the saved order, leave out the ones switched off, and name them", async () => {
		const { m } = await modules(
			home({
				layout: layout({ highlight: { on: false }, new: { on: false } }, [
					"hot",
					"highlight",
					"upNext",
					"new",
					"starred",
					"byKind",
					"readiness",
					"history",
				]),
			}),
		);
		expect(titles(m.host)).toEqual([
			"Hot",
			"Continue and up next",
			"Starred",
			"By kind",
			"Readiness by application",
			"Last 14 days",
		]);
		expect(text(m.host.querySelector(".st-mods-note"))).toContain(
			"2 hidden: Highlight, New",
		);
		await m.click(
			button(m.host.querySelector(".st-mods-note") as Element, "Edit home"),
		);
		expect(m.host.querySelector('[role="dialog"]')).not.toBeNull();
		await m.done();
	});

	test("every component keeps its frame and a note when it has nothing", async () => {
		const { m } = await modules(
			home({
				highlight: null,
				upNext: [],
				new: { day: null, added: 0, changed: 0, entries: [] },
				hot: [],
				starred: [],
				byKind: [{ group: "topic", total: 2, new: 0, due: 0, done: 2 }],
			}),
		);
		expect(titles(m.host)).toHaveLength(9);
		expect(text(mod(m.host, "Topics"))).toContain("No topics yet.");
		expect(text(mod(m.host, "Highlight"))).toContain(
			"Nothing to highlight: everything is done.",
		);
		expect(text(mod(m.host, "New"))).toContain(
			"Nothing new on the latest update day.",
		);
		expect(text(mod(m.host, "Starred"))).toContain(
			"Nothing starred yet. Star any entry, here or in the Library, and it stays on this list until you unstar it.",
		);
		await m.done();
	});

	test("a new install says nothing is here yet", async () => {
		const { m } = await modules(
			home({
				highlight: null,
				upNext: [],
				new: { day: null, added: 0, changed: 0, entries: [] },
				hot: [],
				starred: [],
				byKind: [{ group: "topic", total: 0, new: 0, due: 0, done: 0 }],
			}),
		);
		const none =
			"Nothing here yet. The study update writes topic pages; they show up here.";
		for (const title of [
			"Highlight",
			"Continue and up next",
			"New",
			"Hot",
			"By kind",
		])
			expect(text(mod(m.host, title))).toContain(none);
		await m.done();
	});

	test("Topics ranks every topic: the ones to study first, mastery, demand, due cards, debriefs, no page yet", async () => {
		const { m } = await modules(
			home({
				topics: [
					topic("k8s", "Kubernetes", {
						mastery: 0.2,
						demandShare: 0.6,
						inPlay: 9,
						activeCount: 14,
						demandCount: 9,
						cards: { live: 10, new: 2, due: 3 },
						asked: "blanked",
					}),
					topic("tf", "Terraform", {
						mastery: null,
						demandShare: 0.1,
						inPlay: 1,
						activeCount: 14,
						demandCount: 1,
						pageVersion: null,
					}),
					topic("pg", "Postgres", {
						mastery: 0.8,
						demandShare: 0.2,
						inPlay: 0,
						activeCount: 14,
						demandCount: 1,
					}),
				],
			}),
		);
		const box = mod(m.host, "Topics");
		const groups = [...box.querySelectorAll(".st-group")].map(text);
		expect(groups).toEqual([
			"Study these · high demand, low mastery",
			"Everything else, by score",
		]);
		const rows = [...box.querySelectorAll(".st-ready-list li")];
		expect(
			rows.map((r) => text(r.querySelector(".st-role a, .st-role > span"))),
		).toEqual(["Kubernetes", "Terraform", "Postgres"]);
		expect(rows[0]?.className).toBe("hot");
		expect(text(rows[0]?.querySelector("small"))).toBe(
			"in 9 of 14 applications · 3 cards due · asked in a debrief · blanked",
		);
		expect(rows[0]?.querySelector("a")?.getAttribute("href")).toBe(
			"#study/topic/k8s",
		);
		expect(text(rows[0]?.querySelector(".st-pct"))).toBe("20%");
		expect(text(rows[1]?.querySelector("small"))).toBe(
			"in 1 of 14 applications · no page yet",
		);
		expect(rows[1]?.querySelector("a")).toBeNull();
		expect(text(rows[1]?.querySelector(".st-pct"))).toBe("not started");
		expect(text(rows[2]?.querySelector("small"))).toBe(
			"in 0 of 14 applications",
		);
		await m.done();
	});

	test("Topics with no demand anywhere ranks by mastery and says one card due", async () => {
		const { m } = await modules(
			home({
				topics: [
					topic("k8s", "Kubernetes", {
						mastery: 0.3,
						cards: { live: 1, new: 0, due: 1 },
					}),
				],
			}),
		);
		const box = mod(m.host, "Topics");
		expect(text(box.querySelector(".st-group"))).toBe(
			"Study these · lowest mastery",
		);
		expect(text(box.querySelector("li small"))).toBe("1 card due");
		await m.done();
	});

	test("Hot shows the rank and what the score is made of", async () => {
		const { m } = await modules(home());
		const rows = [...mod(m.host, "Hot").querySelectorAll(".st-entry-row")];
		expect(text(rows[0]?.querySelector(".st-e-rank"))).toBe("1");
		expect(text(rows[0]?.querySelector(".st-e-reason"))).toBe(
			"in 9 of 14 applications · mastery 20% · score 5.7",
		);
		expect(text(rows[1]?.querySelector(".st-e-reason"))).toBe(
			"in 3 of 14 applications · not studied · score 3",
		);
		expect(
			mod(m.host, "Hot").querySelector(".st-mod-foot a")?.getAttribute("href"),
		).toBe("#study/library?sort=hot");
		await m.done();
	});

	test("Hot's counts agree in number: one of one application, none of many", async () => {
		const { hotReason } = await import("./pages/study/home/Hot.tsx");
		const row = home().hot[0] as StudyHome["hot"][number];
		expect(hotReason({ ...row, inPlay: 1, activeCount: 1 })).toBe(
			"in 1 of 1 application · mastery 20% · score 5.7",
		);
		expect(hotReason({ ...row, inPlay: 0, activeCount: 14 })).toBe(
			"in 0 of 14 applications · mastery 20% · score 5.7",
		);
	});

	test("New says what the day brought and links to it", async () => {
		const { m } = await modules(home());
		const foot = mod(m.host, "New").querySelector(".st-mod-foot");
		expect(text(foot)).toContain("Today · 4 December · 4 added, 1 changed");
		expect(foot?.querySelector("a")?.getAttribute("href")).toBe(
			"#study/library?since=2026-12-04",
		);
		expect(text(foot?.querySelector("a"))).toBe("See all new");
		await m.done();
	});

	test("By kind tiles link to the Library's kind and say what is new or due", async () => {
		const { m } = await modules(home());
		const tiles = [
			...mod(m.host, "By kind").querySelectorAll(".st-kind-tiles a"),
		];
		expect(tiles.map((t) => t.getAttribute("href"))).toEqual([
			"#study/library?kind=topic",
			"#study/library?kind=cards",
			"#study/library?kind=check",
			"#study/library?kind=drill",
			"#study/library?kind=video",
		]);
		expect(tiles.map(text)).toEqual([
			"4Topic pages1 new",
			"3Cards2 due",
			"2Checksall done",
			"2Drills\u00a0",
			"3Videos1 done",
		]);
		const links = [
			...mod(m.host, "By kind").querySelectorAll(".st-mod-foot a"),
		];
		expect(links.map((l) => l.getAttribute("href"))).toEqual([
			"#study/stories",
			"#study/probes",
		]);
		await m.done();
	});

	test("Starred lists the server's list, follows stars given elsewhere, and caps at four", async () => {
		const starred = [1, 2, 3, 4, 5].map((i) =>
			entry(`s${i}`, { starred: true }),
		);
		const { m } = await modules(home({ starred }));
		const list = () => [
			...mod(m.host, "Starred").querySelectorAll(".st-entry-row"),
		];
		expect(list()).toHaveLength(4);
		expect(text(mod(m.host, "Starred").querySelector(".st-mod-foot a"))).toBe(
			"See all 5 starred",
		);
		expect(
			mod(m.host, "Starred")
				.querySelector(".st-mod-foot a")
				?.getAttribute("href"),
		).toBe("#study/library?starred=1");
		// Starring a New entry adds it, unstarring one in the list removes it.
		await m.click(m.host.querySelector('[data-id="n1"] button.st-star'));
		expect(list().map((r) => r.getAttribute("data-id"))[0]).toBe("n1");
		await m.click(
			m.host.querySelector(
				'section[aria-label="Starred"] [data-id="s2"] button.st-star',
			),
		);
		expect(list().some((r) => r.getAttribute("data-id") === "s2")).toBe(false);
		await m.done();
	});
});

describe("layout changes", () => {
	async function open(
		m: Awaited<ReturnType<typeof mount>>,
		title: string,
		item: string,
	) {
		await m.click(mod(m.host, title).querySelector("button.st-menu-btn"));
		await m.click(
			button(mod(m.host, title).querySelector(".st-mod-menu") as Element, item),
		);
	}

	test("the menu pins, moves and hides, sending the whole new layout at once", async () => {
		const { m, seen } = await modules(home());
		await open(m, "Hot", "Move up");
		expect(order(seen).map((s) => s.id)).toEqual([
			"highlight",
			"upNext",
			"hot",
			"new",
			"topics",
			"starred",
			"byKind",
			"readiness",
			"history",
		]);
		expect(titles(m.host).slice(0, 4)).toEqual([
			"Highlight",
			"Continue and up next",
			"Hot",
			"New",
		]);
		await open(m, "New", "Move down");
		expect(
			order(seen)
				.map((s) => s.id)
				.slice(2, 5),
		).toEqual(["hot", "topics", "new"]);
		await open(m, "Starred", "Pin to top");
		const pinned = order(seen);
		expect(pinned[0]).toEqual({ id: "starred", on: true, pinned: true });
		expect(titles(m.host)[0]).toBe("Starred");
		expect(
			mod(m.host, "Starred")
				.querySelector("button.st-pin")
				?.getAttribute("aria-pressed"),
		).toBe("true");
		await m.click(mod(m.host, "Starred").querySelector("button.st-pin"));
		expect(order(seen)[0]?.pinned).toBe(false);
		await open(m, "Hot", "Hide from home");
		expect(order(seen).find((s) => s.id === "hot")).toEqual({
			id: "hot",
			on: false,
			pinned: false,
		});
		expect(titles(m.host)).not.toContain("Hot");
		expect(text(m.host.querySelector(".st-mods-note"))).toContain(
			"1 hidden: Hot",
		);
		await m.done();
	});

	test("a failed save puts the old layout back and says so", async () => {
		const { m } = await modules(home(), {
			"study.setHomeLayout": () => Promise.reject(new Error("offline")),
		});
		await open(m, "Hot", "Hide from home");
		expect(titles(m.host)).toContain("Hot");
		expect(m.host.querySelector('[role="alert"]')?.textContent).toContain(
			"Could not save the layout",
		);
		expect(m.host.querySelector(".st-mods-note")).toBeNull();
		await m.done();
	});
});

describe("the layout save queue", () => {
	async function open(
		m: Awaited<ReturnType<typeof mount>>,
		title: string,
		item: string,
	) {
		await m.click(mod(m.host, title).querySelector("button.st-menu-btn"));
		await m.click(
			button(mod(m.host, title).querySelector(".st-mod-menu") as Element, item),
		);
	}
	/** A setHomeLayout whose answers the test releases one by one. */
	function held() {
		const waiting: {
			input: Sent;
			ok: () => void;
			fail: () => void;
		}[] = [];
		const handler = (input: unknown) =>
			new Promise((resolve, reject) => {
				waiting.push({
					input: input as Sent,
					ok: () => resolve(input),
					fail: () => reject(new Error("offline")),
				});
			});
		return { waiting, handler };
	}
	const saves = (seen: Seen[]) =>
		seen.filter((c) => c.op === "study.setHomeLayout");

	test("two quick moves send one save at a time, the second with the newest layout, and end on the server's", async () => {
		const q = held();
		const { m, seen } = await modules(home(), {
			"study.setHomeLayout": q.handler,
		});
		await open(m, "Hot", "Move up");
		await open(m, "Hot", "Move up");
		expect(saves(seen)).toHaveLength(1);
		expect(titles(m.host).slice(0, 3)).toEqual([
			"Highlight",
			"Hot",
			"Continue and up next",
		]);
		await m.act(async () => q.waiting[0]?.ok());
		expect(saves(seen)).toHaveLength(2);
		const newest = (saves(seen)[1]?.input as Sent | undefined)?.components.map(
			(c) => c.id,
		);
		expect(newest?.slice(0, 3)).toEqual(["highlight", "hot", "upNext"]);
		await m.act(async () => q.waiting[1]?.ok());
		expect(saves(seen)).toHaveLength(2);
		expect(titles(m.host).slice(0, 3)).toEqual([
			"Highlight",
			"Hot",
			"Continue and up next",
		]);
		expect(m.host.querySelector('[role="alert"]')).toBeNull();
		await m.done();
	});

	test("a failed first save does not undo a newer change that then saves", async () => {
		const q = held();
		const { m } = await modules(home(), { "study.setHomeLayout": q.handler });
		await open(m, "Hot", "Hide from home");
		await open(m, "New", "Hide from home");
		await m.act(async () => q.waiting[0]?.fail());
		await m.act(async () => q.waiting[1]?.ok());
		expect(titles(m.host)).not.toContain("Hot");
		expect(titles(m.host)).not.toContain("New");
		expect(m.host.querySelector('[role="alert"]')).toBeNull();
		await m.done();
	});

	test("when the newest save fails, the layout goes back to the last one the server confirmed", async () => {
		const q = held();
		const { m } = await modules(home(), { "study.setHomeLayout": q.handler });
		await open(m, "Hot", "Hide from home");
		await m.act(async () => q.waiting[0]?.ok());
		await open(m, "New", "Hide from home");
		await open(m, "Starred", "Hide from home");
		await m.act(async () => q.waiting[1]?.fail());
		// The newest (Starred hidden) is still to be sent.
		await m.act(async () => q.waiting[2]?.fail());
		expect(titles(m.host)).not.toContain("Hot");
		expect(titles(m.host)).toContain("New");
		expect(titles(m.host)).toContain("Starred");
		expect(m.host.querySelector('[role="alert"]')?.textContent).toContain(
			"Could not save the layout",
		);
		await m.done();
	});
});

describe("Edit home", () => {
	async function sheet(data = home(), handlers: Record<string, Handler> = {}) {
		const r = await modules(data, handlers);
		const opener = button(r.m.host, "Edit home") as HTMLButtonElement;
		opener.focus();
		await r.m.click(opener);
		const dialog = r.m.host.querySelector('[role="dialog"]') as HTMLElement;
		return { ...r, opener, dialog };
	}

	test("is a labelled modal dialog with the fixed Start button row first", async () => {
		const { m, dialog } = await sheet();
		expect(dialog.getAttribute("aria-modal")).toBe("true");
		const label = document.getElementById(
			dialog.getAttribute("aria-labelledby") ?? "",
		);
		expect(text(label)).toBe("Edit home");
		expect(document.activeElement).toBe(dialog);
		const rows = [...dialog.querySelectorAll(".st-edit-list li")];
		expect(rows).toHaveLength(10);
		expect(text(rows[0])).toContain("Start button");
		expect(rows[0]?.querySelector("button")).toBeNull();
		await m.done();
	});

	test("switches, move buttons and Show all send the whole layout", async () => {
		const { m, seen, dialog } = await sheet(
			home({ layout: layout({ new: { on: false } }) }),
		);
		const sw = dialog.querySelector(
			'[role="switch"][aria-label="Show Hot"]',
		) as HTMLElement;
		expect(sw.getAttribute("aria-checked")).toBe("true");
		await m.click(sw);
		expect(sw.getAttribute("aria-checked")).toBe("false");
		expect(order(seen).find((s) => s.id === "hot")?.on).toBe(false);
		expect(titles(m.host)).not.toContain("Hot");
		await m.click(button(dialog, "Move Hot up"));
		expect(
			order(seen)
				.map((s) => s.id)
				.slice(1, 4),
		).toEqual(["upNext", "hot", "new"]);
		expect(button(dialog, "Move Highlight up")?.disabled).toBe(true);
		await m.click(button(dialog, "Show all"));
		expect(order(seen).every((s) => s.on)).toBe(true);
		expect(titles(m.host)).toContain("New");
		expect(m.host.querySelector(".st-mods-note")).toBeNull();
		await m.done();
	});

	test("a failed change in the sheet rolls back with a notice", async () => {
		const { m, dialog } = await sheet(home(), {
			"study.setHomeLayout": () => Promise.reject(new Error("offline")),
		});
		const sw = dialog.querySelector(
			'[role="switch"][aria-label="Show Hot"]',
		) as HTMLElement;
		await m.click(sw);
		expect(sw.getAttribute("aria-checked")).toBe("true");
		expect(m.host.querySelector('[role="alert"]')?.textContent).toContain(
			"Could not save",
		);
		await m.done();
	});

	test("Escape closes it and focus goes back to the Edit home button; Done closes too", async () => {
		const { m, opener, dialog } = await sheet();
		await m.key(dialog, "Escape");
		expect(m.host.querySelector('[role="dialog"]')).toBeNull();
		await m.wait(0);
		expect(document.activeElement).toBe(opener);
		await m.click(opener);
		await m.click(
			button(m.host.querySelector('[role="dialog"]') as Element, "Done"),
		);
		expect(m.host.querySelector('[role="dialog"]')).toBeNull();
		await m.done();
	});

	test("Tab wraps inside the sheet", async () => {
		const { m, dialog } = await sheet();
		const last = button(dialog, "Done") as HTMLElement;
		last.focus();
		await m.key(last, "Tab");
		const first = dialog.querySelector(
			'button:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])',
		);
		expect(document.activeElement).toBe(first);
		await m.done();
	});
});

describe("focus after something disappears", () => {
	async function hide(m: Awaited<ReturnType<typeof mount>>, title: string) {
		await m.click(mod(m.host, title).querySelector("button.st-menu-btn"));
		await m.click(
			button(
				mod(m.host, title).querySelector(".st-mod-menu") as Element,
				"Hide from home",
			),
		);
	}

	test("Hide from home moves focus to the next component's heading, or the last one's, or Edit home", async () => {
		const { m } = await modules(
			home({ layout: layout({}, ["hot", "new", "starred"]) }),
		);
		await hide(m, "New");
		expect(document.activeElement?.tagName).toBe("H2");
		expect(
			document.activeElement?.closest("section")?.getAttribute("aria-label"),
		).toBe("Starred");
		await hide(m, "Starred");
		expect(
			document.activeElement?.closest("section")?.getAttribute("aria-label"),
		).toBe("Hot");
		await hide(m, "Hot");
		expect(document.activeElement?.textContent).toBe("Edit home");
		await m.done();
	});

	test("unstarring inside Starred moves focus to the next starred entry's star, or the heading", async () => {
		const { m } = await modules(
			home({
				starred: [
					entry("s1", { starred: true }),
					entry("s2", { starred: true }),
				],
				layout: layout({}, ["starred"]),
			}),
		);
		const star = (id: string) =>
			mod(m.host, "Starred").querySelector(
				`[data-id="${id}"] button.st-star`,
			) as HTMLButtonElement;
		star("s1").focus();
		await m.click(star("s1"));
		expect(document.activeElement).toBe(star("s2"));
		await m.click(star("s2"));
		expect(document.activeElement?.tagName).toBe("H2");
		expect(
			document.activeElement?.closest("section")?.getAttribute("aria-label"),
		).toBe("Starred");
		await m.done();
	});

	test("an Enter right after Hide from home does not start a session", async () => {
		fakeClient({
			"study.home": () =>
				home({
					previews: {
						"5": PREVIEW,
						"12": { ...PREVIEW, cards: 3, minutes: 12 },
						"30": PREVIEW,
					},
				}),
			"study.setHomeLayout": (input) => input,
		});
		const { StudyHome } = await import("./pages/study/StudyHome.tsx");
		const m = await mount(<StudyHome />);
		await m.wait(10);
		location.hash = "#study";
		await hide(m, "New");
		expect(document.activeElement).not.toBe(document.body);
		await m.act(async () => {
			(document.activeElement ?? document).dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(location.hash).toBe("#study");
		await m.done();
	});
});

describe("the home page", () => {
	test("keeps the hero and draws the components below it", async () => {
		fakeClient({
			"study.home": () =>
				home({
					previews: {
						"5": PREVIEW,
						"12": { ...PREVIEW, cards: 3, minutes: 12 },
						"30": PREVIEW,
					},
				}),
		});
		const { StudyHome } = await import("./pages/study/StudyHome.tsx");
		const m = await mount(<StudyHome />);
		await m.wait(10);
		expect(m.host.querySelector(".st-hero h1")).not.toBeNull();
		expect(text(m.host.querySelector(".st-hero"))).toContain(
			"Start 12 minutes",
		);
		expect(m.host.querySelector(".st-home-more")).not.toBeNull();
		expect(titles(m.host)).toHaveLength(9);
		expect(text(mod(m.host, "Topics"))).toContain("No topics yet.");
		// the same entry in two components shares one star
		await m.click(
			m.host.querySelector(
				'section[aria-label="New"] [data-id="n1"] button.st-star',
			),
		);
		await m.done();
	});
});
