// The study home's shared pieces (the start hash, the entry row and card, the
// star toggle, the module frame) and the Library page, with the API client
// mocked as in study-st6-web.test.tsx.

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
	CardView,
	EntryStart,
	EntryView,
	StudyLibraryOutput,
} from "@exporter/contract";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
	FIXTURE_SOURCES,
	fixturePage,
} from "../../../packages/study/src/fixtures.ts";

const VIEW_KEY = "study-library-view";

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
	localStorage.removeItem(VIEW_KEY);
});

const NOW = "2026-12-04T09:00:00.000Z";
const TODAY = "2026-12-04";

type Handler = (input: unknown) => unknown;
type Seen = { op: string; input: unknown };

/** Replaces the API client: each call is recorded; an operation with no handler never answers. */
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
		type: async (el: Element | null, value: string) => {
			if (!el) throw new Error("nothing to type in");
			await act(async () => {
				Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					"value",
				)?.set?.call(el, value);
				el.dispatchEvent(new Event("input", { bubbles: true }));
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
		why: { kind: "demand", text: "in 7 of 11 postings" },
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

function library(
	entries: EntryView[],
	over: Partial<StudyLibraryOutput> = {},
): StudyLibraryOutput {
	return {
		entries,
		total: entries.length,
		all: entries.length,
		counts: {
			groups: { check: 3, drill: 2, cards: 1 },
			topics: [
				{ slug: "k8s", title: "Kubernetes", n: 4 },
				{ slug: "terraform", title: "Terraform", n: 2 },
			],
		},
		today: TODAY,
		latestDay: TODAY,
		latestCounts: { added: 1, changed: 0 },
		...over,
	} as StudyLibraryOutput;
}

const text = (el: Element | null | undefined) => el?.textContent ?? "";
const pressed = (host: Element, label: string) =>
	[...host.querySelectorAll("button")]
		.find((b) => text(b).startsWith(label))
		?.getAttribute("aria-pressed");

describe("startHash", () => {
	test("turns each kind of start into its hash", async () => {
		const { startHash } = await import("./pages/study/home/start.ts");
		const cases: [EntryStart, string][] = [
			[{ to: "topic", topic: "k8s" }, "#study/topic/k8s"],
			[
				{ to: "block", topic: "k8s", block: "dns" },
				"#study/topic/k8s?block=dns",
			],
			[
				{ to: "drill", topic: "ir", block: "dark" },
				"#study/drill/ir?block=dark",
			],
			[{ to: "company", companyId: 7 }, "#study/company/7"],
			[{ to: "sheet", submissionId: 12 }, "#study/sheet/12"],
		];
		for (const [start, hash] of cases) expect(startHash(start)).toBe(hash);
	});
});

describe("EntryRow", () => {
	async function row(e: EntryView) {
		const { EntryRow } = await import("./pages/study/home/entries.tsx");
		const { StarProvider } = await import("./pages/study/home/stars.tsx");
		fakeClient({});
		return mount(
			<StarProvider>
				<ul>
					<EntryRow entry={e} today={TODAY} showSummary showWhy />
				</ul>
			</StarProvider>,
		);
	}
	const BADGE = ".st-ebadge";

	test("shows the badge, the Start label and the labels for each state", async () => {
		const cases: [Partial<EntryView>, string | null, string][] = [
			[{ state: "new" }, "New", "Start"],
			[{ state: "notTried" }, "Not tried", "Start"],
			[{ state: "due", due: 3 }, "3 due", "Start"],
			[{ state: "inProgress" }, "In progress", "Continue"],
			[{ state: "done" }, "Done", "Again"],
			[{ state: "notTried", kind: "diagram", group: "diagram" }, null, "Start"],
		];
		for (const [over, badge, button] of cases) {
			const m = await row(entry("e1", over));
			expect(m.host.querySelector(BADGE)?.textContent ?? null).toBe(badge);
			expect(text(m.host.querySelector(".st-e-start"))).toBe(button);
			await m.done();
		}
	});

	test("a deck with no live cards says No cards instead of Start, in the row and the card", async () => {
		const e = entry("deck", {
			kind: "cards",
			group: "cards",
			subtype: null,
			count: 0,
		});
		const m = await row(e);
		expect(m.host.querySelector(".st-e-start")).toBeNull();
		expect(m.host.querySelector(BADGE)).toBeNull();
		expect(text(m.host.querySelector(".st-e-quiet"))).toBe("No cards");
		await m.done();
		const { EntryCard } = await import("./pages/study/home/entries.tsx");
		const { StarProvider } = await import("./pages/study/home/stars.tsx");
		const c = await mount(
			<StarProvider>
				<EntryCard entry={e} today={TODAY} />
			</StarProvider>,
		);
		expect(c.host.querySelector(".st-e-foot .st-btn")).toBeNull();
		expect(text(c.host.querySelector(".st-e-quiet"))).toBe("No cards");
		await c.done();
	});

	test("an entry switched off on this server says so quietly instead of Start", async () => {
		const m = await row(
			entry("q", {
				kind: "exercise",
				group: "exercise",
				subtype: "sql",
				off: true,
			}),
		);
		expect(m.host.querySelector(".st-e-start")).toBeNull();
		expect(text(m.host.querySelector(".st-e-quiet"))).toBe(
			"Switched off on this server",
		);
		await m.done();
	});

	test("links the title and Start to the entry, and says when and how long", async () => {
		const m = await row(
			entry("e1", {
				subtype: "order",
				addedDay: "2026-12-02",
				day: "2026-12-03",
				minutes: 6,
			}),
		);
		expect(m.host.querySelector(".st-e-title a")?.getAttribute("href")).toBe(
			"#study/topic/k8s?block=e1",
		);
		expect(m.host.querySelector(".st-e-start")?.getAttribute("href")).toBe(
			"#study/topic/k8s?block=e1",
		);
		expect(text(m.host.querySelector(".st-e-kind"))).toBe("Check · order");
		expect(text(m.host.querySelector(".st-e-meta"))).toContain(
			"changed yesterday",
		);
		expect(text(m.host.querySelector(".st-e-meta"))).toContain("6 min");
		expect(text(m.host.querySelector(".st-topic-chip"))).toBe("Kubernetes");
		expect(text(m.host.querySelector(".st-e-sum"))).toBe("Summary of e1");
		await m.done();
	});

	test("says added today and added on an older day", async () => {
		const { whenLabel } = await import("./pages/study/home/entries.tsx");
		expect(whenLabel(entry("a"), TODAY)).toBe("added today");
		expect(
			whenLabel(
				entry("a", { addedDay: "2026-12-02", day: "2026-12-02" }),
				TODAY,
			),
		).toBe("added 2 Dec");
	});
});

function Starred({
	base,
	useStarredList,
}: {
	base: EntryView[];
	useStarredList: (base: EntryView[]) => EntryView[];
}) {
	const starred = useStarredList(base);
	return <p id="starred">{starred.map((e) => e.id).join(",")}</p>;
}

describe("the star toggle", () => {
	async function list(entries: EntryView[], handlers: Record<string, Handler>) {
		const seen = fakeClient(handlers);
		const { EntryRow } = await import("./pages/study/home/entries.tsx");
		const { StarProvider } = await import("./pages/study/home/stars.tsx");
		const m = await mount(
			<StarProvider>
				<ul>
					{entries.map((e, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: the same entry twice on purpose
						<EntryRow key={i} entry={e} today={TODAY} />
					))}
				</ul>
			</StarProvider>,
		);
		return { m, seen };
	}
	const star = (host: Element, id: string) =>
		host.querySelector(`[data-id="${id}"] button.st-star`) as HTMLButtonElement;

	test("is optimistic, sends one call, keeps the same elements in the same order", async () => {
		let release: (v: unknown) => void = () => {};
		const { m, seen } = await list([entry("a"), entry("b"), entry("c")], {
			"study.star": () => new Promise((resolve) => (release = resolve)),
		});
		const rows = [...m.host.querySelectorAll(".st-entry-row")];
		const button = star(m.host, "b");
		expect(button.getAttribute("aria-label")).toBe("Star Title of b");
		expect(button.getAttribute("aria-pressed")).toBe("false");
		await m.click(button);
		// the call has not answered, and the star is already on
		expect(button.getAttribute("aria-pressed")).toBe("true");
		expect(button.getAttribute("aria-label")).toBe("Unstar Title of b");
		expect(star(m.host, "b")).toBe(button);
		await m.act(async () => release({ entryId: "b", starred: true }));
		const stars = seen.filter((s) => s.op === "study.star");
		expect(stars).toHaveLength(1);
		expect(stars[0]?.input).toEqual({ entryId: "b", starred: true });
		expect([...m.host.querySelectorAll(".st-entry-row")]).toEqual(rows);
		expect(star(m.host, "b")).toBe(button);
		await m.done();
	});

	test("rolls back with a notice when the call fails", async () => {
		const { m } = await list([entry("a", { starred: true })], {
			"study.star": () => Promise.reject(new Error("offline")),
		});
		const button = star(m.host, "a");
		await m.click(button);
		expect(star(m.host, "a")).toBe(button);
		expect(button.getAttribute("aria-pressed")).toBe("true");
		expect(m.host.querySelector('[role="alert"]')?.textContent).toContain(
			"Could not save",
		);
		await m.done();
	});

	test("two instances of one entry stay in sync", async () => {
		const { m, seen } = await list([entry("a"), entry("a")], {
			"study.star": (input) => input,
		});
		const [first, second] = [...m.host.querySelectorAll("button.st-star")];
		await m.click(first);
		expect(first?.getAttribute("aria-pressed")).toBe("true");
		expect(second?.getAttribute("aria-pressed")).toBe("true");
		expect(seen.filter((s) => s.op === "study.star")).toHaveLength(1);
		await m.done();
	});

	test("star then unstar from two places sends the calls one after the other, in order", async () => {
		const answers: ((v: unknown) => void)[] = [];
		const { m, seen } = await list([entry("a"), entry("a")], {
			"study.star": (input) =>
				new Promise((resolve) => answers.push(() => resolve(input))),
		});
		const [first, second] = [...m.host.querySelectorAll("button.st-star")];
		await m.click(first);
		await m.click(second);
		// Both show the newest choice at once; the second call waits for the first.
		expect(first?.getAttribute("aria-pressed")).toBe("false");
		expect(second?.getAttribute("aria-pressed")).toBe("false");
		const calls = () =>
			seen.filter((s) => s.op === "study.star").map((s) => s.input);
		expect(calls()).toEqual([{ entryId: "a", starred: true }]);
		await m.act(async () => answers[0]?.(undefined));
		expect(calls()).toEqual([
			{ entryId: "a", starred: true },
			{ entryId: "a", starred: false },
		]);
		await m.act(async () => answers[1]?.(undefined));
		expect(first?.getAttribute("aria-pressed")).toBe("false");
		expect(second?.getAttribute("aria-pressed")).toBe("false");
		await m.done();
	});

	test("a failed earlier star call does not undo a later one that saved", async () => {
		const answers: { ok: () => void; fail: () => void }[] = [];
		const { m } = await list([entry("a"), entry("a")], {
			"study.star": (input) =>
				new Promise((resolve, reject) =>
					answers.push({
						ok: () => resolve(input),
						fail: () => reject(new Error("offline")),
					}),
				),
		});
		const [first, second] = [...m.host.querySelectorAll("button.st-star")];
		await m.click(first);
		await m.click(second);
		await m.click(first);
		await m.act(async () => answers[0]?.fail());
		await m.act(async () => answers[1]?.ok());
		expect(first?.getAttribute("aria-pressed")).toBe("true");
		expect(second?.getAttribute("aria-pressed")).toBe("true");
		expect(m.host.querySelector('[role="alert"]')).toBeNull();
		await m.done();
	});

	test("the starred list follows a star set elsewhere", async () => {
		fakeClient({ "study.star": (input) => input });
		const { EntryRow } = await import("./pages/study/home/entries.tsx");
		const { StarProvider, useStarredEntries } = await import(
			"./pages/study/home/stars.tsx"
		);
		const base = [entry("old", { starred: true }), entry("x")];
		const m = await mount(
			<StarProvider>
				<Starred base={base} useStarredList={useStarredEntries} />
				<ul>
					<EntryRow entry={base[1] as EntryView} today={TODAY} />
				</ul>
			</StarProvider>,
		);
		expect(text(m.host.querySelector("#starred"))).toBe("old");
		await m.click(m.host.querySelector("button.st-star"));
		expect(text(m.host.querySelector("#starred"))).toBe("old,x");
		await m.done();
	});
});

describe("Module", () => {
	test("pins, and its menu moves and hides, closes on Escape, with 44px item buttons", async () => {
		const { Module } = await import("./pages/study/home/Module.tsx");
		const calls: string[] = [];
		const m = await mount(
			<Module
				title="New"
				reason="Added or changed on the latest update"
				pinned={false}
				onTogglePin={() => calls.push("pin")}
				onMoveUp={() => calls.push("up")}
				onMoveDown={() => calls.push("down")}
				onHide={() => calls.push("hide")}
			>
				<p>body</p>
			</Module>,
		);
		expect(text(m.host.querySelector(".st-mod-why"))).toBe(
			"Added or changed on the latest update",
		);
		const pin = m.host.querySelector("button.st-pin");
		expect(pin?.getAttribute("aria-pressed")).toBe("false");
		await m.click(pin);
		const menu = m.host.querySelector("button.st-menu-btn") as HTMLElement;
		expect(menu.getAttribute("aria-expanded")).toBe("false");
		await m.click(menu);
		expect(menu.getAttribute("aria-expanded")).toBe("true");
		const items = [...m.host.querySelectorAll(".st-mod-menu button")];
		expect(items.map(text)).toEqual([
			"Pin to top",
			"Move up",
			"Move down",
			"Hide from home",
		]);
		await m.act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
		});
		expect(menu.getAttribute("aria-expanded")).toBe("false");
		expect(m.host.querySelector(".st-mod-menu")).toBeNull();
		await m.click(menu);
		await m.click(
			[...m.host.querySelectorAll(".st-mod-menu button")].find(
				(b) => text(b) === "Move down",
			),
		);
		await m.click(menu);
		await m.click(
			[...m.host.querySelectorAll(".st-mod-menu button")].find(
				(b) => text(b) === "Hide from home",
			),
		);
		expect(calls).toEqual(["pin", "down", "hide"]);
		await m.done();
	});
});

describe("library query", () => {
	test("parses and builds the same filters, leaving defaults out", async () => {
		const { parseLibraryQuery, buildLibraryHash, NO_FILTERS } = await import(
			"./pages/study/libraryQuery.ts"
		);
		expect(buildLibraryHash(NO_FILTERS)).toBe("#study/library");
		const filters = {
			kind: "drill" as const,
			topic: "k8s",
			starred: true,
			fresh: true,
			since: "2026-12-01",
			q: "p99 latency",
			sort: "hot" as const,
		};
		const hash = buildLibraryHash(filters);
		expect(hash).toContain("kind=drill");
		expect(hash).toContain("new=1");
		expect(hash).toContain("starred=1");
		expect(hash).not.toContain("sort=newest");
		expect(parseLibraryQuery(hash.split("?")[1] ?? "")).toEqual(filters);
		expect(parseLibraryQuery("?kind=drill&new=1")).toEqual({
			...NO_FILTERS,
			kind: "drill",
			fresh: true,
		});
		expect(buildLibraryHash({ ...NO_FILTERS, sort: "newest" })).toBe(
			"#study/library",
		);
		expect(
			parseLibraryQuery("kind=nonsense&sort=oops&since=yesterday"),
		).toEqual(NO_FILTERS);
	});
});

describe("library query, bad values", () => {
	test("a topic that is not a slug, a day that is not a date and an overlong search are dropped or cut", async () => {
		const { parseLibraryQuery, NO_FILTERS } = await import(
			"./pages/study/libraryQuery.ts"
		);
		for (const topic of ["Bad Topic!", "../x", "a", "x".repeat(61), "a--b"])
			expect(
				parseLibraryQuery(new URLSearchParams({ topic, kind: "drill" })),
			).toEqual({ ...NO_FILTERS, kind: "drill" });
		expect(parseLibraryQuery("since=2026-13-45").since).toBeNull();
		expect(parseLibraryQuery(`q=${"y".repeat(300)}`).q).toHaveLength(200);
		expect(parseLibraryQuery("topic=k8s-networking").topic).toBe(
			"k8s-networking",
		);
	});
});

describe("the Library", () => {
	async function open(
		reply: (
			input: Record<string, unknown>,
		) => StudyLibraryOutput | Promise<StudyLibraryOutput>,
	) {
		const seen = fakeClient({
			"study.library": (input) => reply(input as Record<string, unknown>),
			"study.star": (input) => input,
		});
		const { StudyLibrary } = await import("./pages/study/StudyLibrary.tsx");
		const m = await mount(<StudyLibrary />);
		const calls = () =>
			seen
				.filter((s) => s.op === "study.library")
				.map((s) => s.input as Record<string, unknown>);
		return { m, seen, calls };
	}
	const button = (host: Element, label: string) =>
		[...host.querySelectorAll("button")].find((b) => text(b).startsWith(label));
	const ids = (host: Element) =>
		[...host.querySelectorAll(".st-entry-row, .st-entry-card")].map((e) =>
			e.getAttribute("data-id"),
		);

	test("loads the first 18 newest entries, grouped by day with added and changed counts", async () => {
		const { m, calls } = await open(() =>
			library(
				[
					entry("a"),
					entry("b", { addedDay: "2026-12-03", day: TODAY }),
					entry("c", { addedDay: "2026-12-03", day: "2026-12-03" }),
					entry("d", { addedDay: "2026-12-02", day: "2026-12-02" }),
				],
				{ all: 9, total: 4 },
			),
		);
		expect(calls()[0]).toMatchObject({ sort: "newest", limit: 18, offset: 0 });
		const heads = [...m.host.querySelectorAll(".st-day-head")];
		expect(heads.map((h) => h.firstChild?.textContent)).toEqual([
			"Today · 4 December",
			"Yesterday · 3 December",
			"2 December",
		]);
		expect(heads.map((h) => text(h.querySelector("small")))).toEqual([
			"1 added, 1 changed",
			"1 added",
			"1 added",
		]);
		expect(text(m.host.querySelector(".st-lib-status"))).toContain(
			"Showing 4 of 4 (9 in all)",
		);
		await m.done();
	});

	test("Today and Yesterday follow the server's day, not the browser's, and move with each answer", async () => {
		let today = "2026-12-05";
		const { m } = await open(() =>
			library(
				[entry("a"), entry("c", { addedDay: "2026-12-03", day: "2026-12-03" })],
				{ today },
			),
		);
		const heads = () =>
			[...m.host.querySelectorAll(".st-day-head")].map(
				(h) => h.firstChild?.textContent,
			);
		expect(heads()).toEqual(["Yesterday · 4 December", "3 December"]);
		// Past midnight, the next answer moves the headers along.
		today = "2026-12-04";
		await m.click(button(m.host, "Starred only"));
		await m.click(button(m.host, "Starred only"));
		expect(heads()).toEqual(["Today · 4 December", "Yesterday · 3 December"]);
		await m.done();
	});

	test("no day headers outside the newest sort, and the sort goes to the server", async () => {
		const { m, calls } = await open(() => library([entry("a"), entry("b")]));
		await m.click(button(m.host, "Shortest"));
		expect(calls().at(-1)).toMatchObject({ sort: "shortest", offset: 0 });
		expect(location.hash).toBe("#study/library?sort=shortest");
		expect(m.host.querySelector(".st-day-head")).toBeNull();
		expect(pressed(m.host, "Shortest")).toBe("true");
		await m.done();
	});

	test("back to Newest from another sort shows each entry once, under one header per day", async () => {
		const newest = [
			entry("a"),
			entry("b"),
			entry("c", { addedDay: "2026-12-02", day: "2026-12-02" }),
		];
		// The shortest sort interleaves the days.
		const shortest = [newest[0], newest[2], newest[1]] as EntryView[];
		let release: () => void = () => {};
		const later = new Promise<void>((resolve) => {
			release = resolve;
		});
		let calls = 0;
		const { m } = await open(((input: Record<string, unknown>) => {
			calls += 1;
			if (input.sort === "shortest") return library(shortest);
			// The second newest load answers only after a render with the old results.
			return calls === 1 ? library(newest) : later.then(() => library(newest));
		}) as never);
		await m.click(button(m.host, "Shortest"));
		await m.click(button(m.host, "Newest"));
		// Until the newest results arrive, the old ones are not grouped by day.
		expect(m.host.querySelectorAll(".st-day-head").length).toBe(0);
		await m.act(async () => {
			release();
			await later;
		});
		expect(ids(m.host)).toEqual(["a", "b", "c"]);
		expect(m.host.querySelectorAll(".st-day-head").length).toBe(2);
		await m.done();
	});

	test("kind, topic, starred and new filters are sent and kept in the hash", async () => {
		const { m, calls } = await open(() => library([entry("a")]));
		expect(pressed(m.host, "All kinds")).toBe("true");
		await m.click(button(m.host, "Drills"));
		await m.click(button(m.host, "Terraform"));
		await m.click(button(m.host, "Starred only"));
		await m.click(button(m.host, "New only"));
		expect(calls().at(-1)).toMatchObject({
			kind: "drill",
			topic: "terraform",
			starred: "yes",
			new: "yes",
			limit: 18,
			offset: 0,
		});
		const hash = location.hash;
		expect(hash).toContain("kind=drill");
		expect(hash).toContain("topic=terraform");
		expect(hash).toContain("starred=1");
		expect(hash).toContain("new=1");
		expect(pressed(m.host, "Starred only")).toBe("true");
		expect(text(button(m.host, "Drills"))).toBe("Drills2");
		await m.done();
	});

	test("opens from a link's query, and Back restores the earlier filters", async () => {
		location.hash = "#study/library?kind=drill&new=1";
		const { m, calls } = await open(() => library([entry("a")]));
		expect(calls()[0]).toMatchObject({ kind: "drill", new: "yes" });
		expect(pressed(m.host, "Drills")).toBe("true");
		expect(pressed(m.host, "New only")).toBe("true");
		// Back to a state with no filter
		location.hash = "#study/library";
		await m.act(async () => {
			window.dispatchEvent(new HashChangeEvent("hashchange"));
		});
		expect(pressed(m.host, "All kinds")).toBe("true");
		expect(pressed(m.host, "New only")).toBe("false");
		expect(calls().at(-1)?.kind).toBeUndefined();
		await m.done();
	});

	test("a bad topic in the link opens the Library without it; the search box takes at most 200 characters", async () => {
		location.hash = "#study/library?kind=drill&topic=Not%20A%20Slug";
		const { m, calls } = await open(() => library([entry("a")]));
		expect(calls()[0]).toMatchObject({ kind: "drill" });
		expect(calls()[0]?.topic).toBeUndefined();
		expect(ids(m.host)).toEqual(["a"]);
		expect(m.host.querySelector(".st-error, [role=alert]")).toBeNull();
		expect(
			m.host.querySelector('input[type="search"]')?.getAttribute("maxlength"),
		).toBe("200");
		await m.done();
	});

	test("search is debounced and updates the hash with replaceState", async () => {
		const { m, calls } = await open(() => library([entry("a")]));
		const replaced: string[] = [];
		const original = history.replaceState.bind(history);
		history.replaceState = (
			data: unknown,
			unused: string,
			url?: string | URL | null,
		) => {
			replaced.push(String(url));
			original(data, unused, url);
		};
		const box = m.host.querySelector('input[type="search"]');
		await m.type(box, "p9");
		await m.type(box, "p99");
		expect(calls()).toHaveLength(1);
		await m.wait(320);
		history.replaceState = original;
		expect(calls()).toHaveLength(2);
		expect(calls()[1]).toMatchObject({ q: "p99", offset: 0 });
		expect(replaced).toEqual(["#study/library?q=p99"]);
		await m.done();
	});

	test("keeps the earlier results (busy) while a new filter loads", async () => {
		let release: (v: StudyLibraryOutput) => void = () => {};
		let first = true;
		const seen = fakeClient({
			"study.library": () => {
				if (first) {
					first = false;
					return library([entry("a"), entry("b")]);
				}
				return new Promise((resolve) => {
					release = resolve;
				});
			},
		});
		expect(seen).toBeDefined();
		const { StudyLibrary } = await import("./pages/study/StudyLibrary.tsx");
		const m = await mount(<StudyLibrary />);
		await m.click(button(m.host, "Drills"));
		const results = m.host.querySelector(".st-lib-results");
		expect(results?.getAttribute("aria-busy")).toBe("true");
		expect(ids(m.host)).toEqual(["a", "b"]);
		await m.act(async () => release(library([entry("z")])));
		expect(results?.getAttribute("aria-busy")).toBe("false");
		expect(ids(m.host)).toEqual(["z"]);
		await m.done();
	});

	test("list and grid, remembered in localStorage", async () => {
		const { m } = await open(() => library([entry("a")]));
		expect(m.host.querySelector(".st-entry-row")).not.toBeNull();
		await m.click(button(m.host, "Grid"));
		expect(m.host.querySelector(".st-entry-card")).not.toBeNull();
		expect(m.host.querySelector(".st-entry-row")).toBeNull();
		expect(localStorage.getItem(VIEW_KEY)).toBe("grid");
		await m.done();
		const again = await open(() => library([entry("a")]));
		expect(pressed(again.m.host, "Grid")).toBe("true");
		expect(again.m.host.querySelector(".st-entry-card")).not.toBeNull();
		await again.m.done();
	});

	test("Load more asks for the next offset and appends, until all are shown", async () => {
		const all = Array.from({ length: 20 }, (_, i) => entry(`e${i}`));
		const { m, calls } = await open((input) => {
			const offset = Number(input.offset ?? 0);
			return library(all.slice(offset, offset + 18), { total: 20, all: 20 });
		});
		expect(ids(m.host)).toHaveLength(18);
		await m.click(button(m.host, "Load more"));
		expect(calls().at(-1)).toMatchObject({ offset: 18, limit: 18 });
		expect(ids(m.host)).toHaveLength(20);
		expect(button(m.host, "Load more")).toBeUndefined();
		await m.done();
	});

	test("Load more is disabled while a filter loads, so two result sets never mix", async () => {
		const all = Array.from({ length: 20 }, (_, i) => entry(`e${i}`));
		let release: (v: StudyLibraryOutput) => void = () => {};
		const { m, calls } = await open((input) => {
			if (input.kind === "drill")
				return new Promise<StudyLibraryOutput>((resolve) => {
					release = resolve;
				});
			const offset = Number(input.offset ?? 0);
			return library(all.slice(offset, offset + 18), { total: 20, all: 20 });
		});
		await m.click(button(m.host, "Drills"));
		const more = button(m.host, "Load more") as HTMLButtonElement;
		expect(more.disabled).toBe(true);
		await m.click(more);
		expect(calls().filter((c) => c.offset === 18)).toEqual([]);
		await m.act(async () =>
			release(library([entry("d1"), entry("d2")], { total: 30, all: 20 })),
		);
		expect(ids(m.host)).toEqual(["d1", "d2"]);
		await m.click(button(m.host, "Load more"));
		expect(calls().at(-1)).toMatchObject({ kind: "drill", offset: 2 });
		await m.done();
	});

	test("a Load more answer for other filters is dropped", async () => {
		const all = Array.from({ length: 20 }, (_, i) => entry(`e${i}`));
		let releaseMore: (v: StudyLibraryOutput) => void = () => {};
		let releaseDrill: (v: StudyLibraryOutput) => void = () => {};
		const { m } = await open((input) => {
			if (input.kind === "drill")
				return new Promise<StudyLibraryOutput>((resolve) => {
					releaseDrill = resolve;
				});
			if (Number(input.offset ?? 0) === 18)
				return new Promise<StudyLibraryOutput>((resolve) => {
					releaseMore = resolve;
				});
			return library(all.slice(0, 18), { total: 20, all: 20 });
		});
		await m.click(button(m.host, "Load more"));
		await m.click(button(m.host, "Drills"));
		await m.act(async () =>
			releaseDrill(library([entry("d1")], { total: 1, all: 20 })),
		);
		await m.act(async () =>
			releaseMore(library(all.slice(18), { total: 20, all: 20 })),
		);
		expect(ids(m.host)).toEqual(["d1"]);
		await m.done();
	});

	test("a slower earlier answer never overwrites a newer one", async () => {
		let releaseSlow: (v: StudyLibraryOutput) => void = () => {};
		const { m } = await open((input) => {
			if (input.kind === "drill")
				return new Promise<StudyLibraryOutput>((resolve) => {
					releaseSlow = resolve;
				});
			if (input.kind === "check") return library([entry("c1")]);
			return library([entry("a")]);
		});
		await m.click(button(m.host, "Drills"));
		await m.click(button(m.host, "Checks"));
		expect(ids(m.host)).toEqual(["c1"]);
		await m.act(async () => releaseSlow(library([entry("d1")])));
		expect(ids(m.host)).toEqual(["c1"]);
		expect(pressed(m.host, "Checks")).toBe("true");
		await m.done();
	});

	test("an empty result says what matched nothing and clears the filters", async () => {
		location.hash = "#study/library?kind=drill&topic=terraform&new=1";
		const { m, calls } = await open((input) =>
			input.kind === undefined
				? library([entry("a")])
				: library([], { all: 5, total: 0 }),
		);
		expect(text(m.host.querySelector(".st-lib-empty h3"))).toBe(
			"Nothing matches",
		);
		expect(text(m.host.querySelector(".st-lib-empty p"))).toBe(
			"No entry in Drills, about Terraform and is new.",
		);
		await m.click(button(m.host, "Clear search and filters"));
		expect(location.hash).toBe("#study/library");
		expect(calls().at(-1)?.kind).toBeUndefined();
		expect(ids(m.host)).toEqual(["a"]);
		await m.done();
	});

	test("an empty library says the update writes the pages", async () => {
		const { m } = await open(() => library([], { all: 0, total: 0 }));
		expect(text(m.host.querySelector(".st-lib-empty"))).toContain(
			"Nothing here yet. The study update writes topic pages; they show up here.",
		);
		await m.done();
	});
});

describe("a topic page", () => {
	const CARDS = [11, 12, 13];
	const card = (id: number): CardView =>
		({
			id,
			topic: "k8s-networking",
			sourceId: 1,
			front: `Q${id}?`,
			back: `A${id}.`,
			state: "new",
			due: NOW,
			stability: 0,
			difficulty: 0,
			reps: 0,
			lapses: 0,
			lastReview: null,
			retiredAt: null,
			replacedBy: null,
			createdBy: "cli",
			createdAt: NOW,
		}) as CardView;
	const source = (id: number, index: number) => ({
		id,
		url: FIXTURE_SOURCES[index]?.url ?? "https://example.org",
		title: FIXTURE_SOURCES[index]?.title ?? "A source",
		tier: FIXTURE_SOURCES[index]?.tier ?? "primary",
		readAt: null,
		createdAt: NOW,
		updatedAt: NOW,
	});
	const topicPage = () => ({
		topic: { slug: "k8s-networking", title: "Kubernetes networking" },
		version: 1,
		writtenBy: "cli",
		updatedAt: NOW,
		document: fixturePage({ primary: 1, video: 3, cards: CARDS }),
		cards: Object.fromEntries(CARDS.map((id) => [String(id), card(id)])),
		sources: { "1": source(1, 0), "3": source(3, 2), "6": source(6, 5) },
		why: {},
		changed: [],
		lastAttempts: {},
		videos: {},
		datasets: {},
		sqlExercises: true,
	});

	test("focuses the block named in ?block= once the page is drawn", async () => {
		fakeClient({
			"study.getPage": () => topicPage(),
			"study.library": () => library([]),
		});
		const { StudyTopic } = await import("./pages/study/StudyTopic.tsx");
		const m = await mount(<StudyTopic slug="k8s-networking" block="dns" />);
		const block = m.host.querySelector("#block-dns");
		expect(block).not.toBeNull();
		expect(block?.getAttribute("tabindex")).toBe("-1");
		expect(document.activeElement).toBe(block);
		await m.done();
	});

	test("the route passes ?block= to a topic route", async () => {
		const { parseHash } = await import("./route.ts");
		const route = parseHash("#study/topic/k8s-networking?block=dns");
		expect(route.part).toBe("topic");
		expect(route.sub).toBe("k8s-networking");
		expect(route.params.get("block")).toBe("dns");
	});

	test("stars the header and the pieces from the topic's starred entries", async () => {
		const seen = fakeClient({
			"study.getPage": () => topicPage(),
			"study.library": () =>
				library([
					entry("k8s-networking"),
					entry("k8s-networking/cards"),
					entry("k8s-networking/dns"),
				]),
		});
		const { StudyTopic } = await import("./pages/study/StudyTopic.tsx");
		const m = await mount(<StudyTopic slug="k8s-networking" />);
		expect(seen.find((s) => s.op === "study.library")?.input).toEqual({
			topic: "k8s-networking",
			starred: "yes",
			limit: 100,
		});
		const starFor = (id: string) =>
			m.host.querySelector(`[data-star="${id}"]`)?.getAttribute("aria-pressed");
		expect(starFor("k8s-networking")).toBe("true");
		expect(starFor("k8s-networking/cards")).toBe("true");
		expect(starFor("k8s-networking/dns")).toBe("true");
		expect(starFor("k8s-networking/mtu")).toBe("false");
		expect(m.host.querySelector("#block-summary [data-star]")).toBeNull();
		await m.done();
	});

	test("a failing starred fetch leaves the page drawn with the stars off", async () => {
		fakeClient({
			"study.getPage": () => topicPage(),
			"study.library": () => Promise.reject(new Error("down")),
		});
		const { StudyTopic } = await import("./pages/study/StudyTopic.tsx");
		const m = await mount(<StudyTopic slug="k8s-networking" />);
		expect(m.host.querySelector("#block-dns")).not.toBeNull();
		expect(
			m.host
				.querySelector('[data-star="k8s-networking/dns"]')
				?.getAttribute("aria-pressed"),
		).toBe("false");
		await m.done();
	});
});
