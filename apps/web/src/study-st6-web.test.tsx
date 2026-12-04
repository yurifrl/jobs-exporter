// Review fixes for the ST6 web pages: the story editor, the mock's round, links,
// the night-before sheet's caps, the war room's scope buttons, readiness, focus
// on reveal, and the practice submit guard.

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
	StoryView,
	StudyCompany as StudyCompanyData,
} from "@exporter/contract";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { SESSION_KEY, type StoredSession } from "./pages/study/session.ts";
import { parseHash } from "./route.ts";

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

const NOW = new Date().toISOString();
afterEach(() => {
	location.hash = "";
	localStorage.removeItem(SESSION_KEY);
});

type Seen = { op: string; input: unknown };

/**
 * Replaces the API client for the pages loaded afterwards: every call is
 * recorded; the writes the tests need answer `{}`, the rest never answer. `restoreClient` puts the real one back.
 */
async function fakeClient(): Promise<Seen[]> {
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
							// Only these two answer; any other read stays loading.
							if (name === "study.practice" || name === "submissions.update")
								return {};
							return new Promise(() => {});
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
			const proto =
				el instanceof HTMLTextAreaElement
					? HTMLTextAreaElement.prototype
					: HTMLInputElement.prototype;
			await act(async () => {
				Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
				el.dispatchEvent(new Event("input", { bubbles: true }));
			});
		},
		choose: async (select: HTMLSelectElement, value: string) => {
			await act(async () => {
				select.value = value;
				select.dispatchEvent(new Event("change", { bubbles: true }));
			});
		},
		done: async () => {
			await act(async () => root.unmount());
			host.remove();
		},
	};
}

function story(id: number, title: string, reviewed: boolean): StoryView {
	return {
		id,
		title,
		situation: `${title}: situation`,
		task: `${title}: task`,
		action: `${title}: action`,
		result: `${title}: result`,
		competencies: ["ownership"],
		cvItemId: null,
		origin: reviewed ? "yuri" : "ai",
		originNote: reviewed ? null : "From a note",
		reviewed,
		reviewedAt: reviewed ? NOW : null,
		createdAt: NOW,
		updatedAt: NOW,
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

type App = StudyCompanyData["applications"][number];

function app(id: number, over: Partial<App> = {}): App {
	return {
		submissionId: id,
		title: `Role ${id}`,
		companyName: "Example Bank",
		postingId: null,
		stage: "applied",
		stages: [],
		interview: null,
		debriefs: [],
		readiness: null,
		weakest: null,
		blankedTopics: 0,
		topics: [],
		weakTopics: [],
		brief: null,
		...over,
	} as App;
}

function interview(kind: App["interview"] extends infer I ? I : never) {
	return kind;
}

function room(over: Partial<StudyCompanyData> = {}): StudyCompanyData {
	return {
		company: {
			id: 7,
			name: "Example Bank",
			website: null,
			linkedinUrl: null,
			description: null,
			notes: null,
			createdAt: NOW,
			updatedAt: NOW,
		},
		applications: [],
		totalApplications: 0,
		candidates: [],
		focus: null,
		shared: [],
		noPosting: [],
		asked: [],
		stories: [],
		preview: { ...EMPTY_PREVIEW, checks: 3, minutes: 10 },
		shakyProbes: [],
		people: [],
		...over,
	} as StudyCompanyData;
}

const IV = (kind: string | null) =>
	interview({
		at: new Date(Date.now() + 86_400_000).toISOString(),
		kind,
		covers: null,
		stageId: null,
		setBy: "page",
		stories: [],
	} as never);

// Item 2 ------------------------------------------------------------------

describe("the story editor (review item 2)", () => {
	const actions = (saved: unknown[]) => ({
		save: async (input: unknown) => {
			saved.push(input);
			return {};
		},
		review: async () => ({}),
		remove: async () => ({}),
		practise: async () => ({}),
	});

	test("editing a draft, then a reviewed story, saves the reviewed story's text under its id", async () => {
		const { StoryBank } = await import("./pages/study/StudyStories.tsx");
		const saved: unknown[] = [];
		const m = await mount(
			<StoryBank
				stories={[
					story(1, "Halving the pager", true),
					story(2, "A draft from Claude", false),
				]}
				cvItems={[]}
				actions={actions(saved) as never}
			/>,
		);
		const button = (label: string) =>
			[...m.host.querySelectorAll("button")].find(
				(b) => b.textContent === label,
			);
		await m.click(button("Edit (makes it yours)"));
		expect(
			(m.host.querySelector("#st-story-title") as HTMLInputElement).value,
		).toBe("A draft from Claude");
		await m.click(button("Edit"));
		expect(
			(m.host.querySelector("#st-story-title") as HTMLInputElement).value,
		).toBe("Halving the pager");
		await m.click(m.host.querySelector('.st-editor-form button[type="submit"]'));
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({
			id: 1,
			title: "Halving the pager",
			situation: "Halving the pager: situation",
		});
		await m.done();
	});

	test("Write a story while an editor is open gives an empty form and saves with no id", async () => {
		const { StoryBank } = await import("./pages/study/StudyStories.tsx");
		const saved: unknown[] = [];
		const m = await mount(
			<StoryBank
				stories={[story(1, "Halving the pager", true)]}
				cvItems={[]}
				actions={actions(saved) as never}
			/>,
		);
		const button = (label: string) =>
			[...m.host.querySelectorAll("button")].find(
				(b) => b.textContent === label,
			);
		await m.click(button("Edit"));
		await m.click(button("Write a story"));
		const title = m.host.querySelector("#st-story-title") as HTMLInputElement;
		expect(title.value).toBe("");
		expect(m.host.querySelector(".st-editor-form h2")?.textContent).toBe(
			"A new story",
		);
		for (const key of ["title", "situation", "task", "action", "result"]) {
			await m.type(m.host.querySelector(`#st-story-${key}`), `new ${key}`);
		}
		await m.click(
			[...m.host.querySelectorAll(".st-editor-form .st-chips button")][0],
		);
		await m.click(m.host.querySelector('.st-editor-form button[type="submit"]'));
		expect(saved).toHaveLength(1);
		expect(saved[0]).not.toHaveProperty("id");
		expect(saved[0]).toMatchObject({ title: "new title" });
		await m.done();
	});
});

// Items 3 and 10 ----------------------------------------------------------

describe("the war room's scope buttons and the mock's round (review items 3 and 10)", () => {
	async function mountRoom(apps: App[]) {
		const { WarRoom } = await import("./pages/study/StudyCompany.tsx");
		return mount(
			<WarRoom
				data={room({
					applications: apps,
					totalApplications: apps.length,
					focus: apps[0]?.submissionId ?? null,
				})}
			/>,
		);
	}
	const picker = (host: Element) =>
		host.querySelector(".st-war-mock select") as HTMLSelectElement;
	const mockButton = (host: Element) =>
		[...host.querySelectorAll("button")].find((b) =>
			b.textContent?.startsWith("Mock interview"),
		);

	test("Study for <company> starts a session with companyId; the mock with submissionId", async () => {
		const m = await mountRoom([app(11, { interview: IV("technical") })]);
		const study = [...m.host.querySelectorAll("button")].find((b) =>
			b.textContent?.startsWith("Study for Example Bank"),
		);
		await m.click(study);
		const first = parseHash(location.hash);
		expect(first.part).toBe("session");
		expect(first.params.get("companyId")).toBe("7");
		expect(first.params.get("submissionId")).toBeNull();
		location.hash = "";
		await m.click(mockButton(m.host));
		const second = parseHash(location.hash);
		expect(second.params.get("preset")).toBe("mock");
		expect(second.params.get("submissionId")).toBe("11");
		await m.done();
	});

	test("no kind on the interview: the picker says No round set and the mock sends round other", async () => {
		const m = await mountRoom([app(11, { interview: IV(null) })]);
		const select = picker(m.host);
		expect(select.value).toBe("");
		expect(select.selectedOptions[0]?.textContent).toBe("No round set");
		await m.click(mockButton(m.host));
		expect(parseHash(location.hash).params.get("round")).toBe("other");
		await m.done();
	});

	test("an interview of kind behavioural is the default", async () => {
		const m = await mountRoom([app(11, { interview: IV("behavioural") })]);
		expect(picker(m.host).value).toBe("behavioural");
		await m.click(mockButton(m.host));
		expect(parseHash(location.hash).params.get("round")).toBe("behavioural");
		await m.done();
	});

	test("switching application resets the round", async () => {
		const m = await mountRoom([
			app(11, { interview: IV("behavioural") }),
			app(12, { interview: IV(null) }),
		]);
		await m.choose(picker(m.host), "coding");
		expect(picker(m.host).value).toBe("coding");
		await m.choose(
			m.host.querySelector(".st-war-select select") as HTMLSelectElement,
			"12",
		);
		expect(picker(m.host).value).toBe("");
		await m.choose(
			m.host.querySelector(".st-war-select select") as HTMLSelectElement,
			"11",
		);
		expect(picker(m.host).value).toBe("behavioural");
		await m.done();
	});
});

// Item 6 ------------------------------------------------------------------

describe("stored addresses (review item 6)", () => {
	test("a javascript: LinkedIn address is not a link; an https one is, with noopener", async () => {
		const { WarRoom } = await import("./pages/study/StudyCompany.tsx");
		const person = (id: number, url: string) => ({
			id,
			companyId: 7,
			name: `Person ${id}`,
			role: null,
			linkedinUrl: url,
			email: null,
			message: null,
			notes: null,
			createdAt: NOW,
			updatedAt: NOW,
		});
		const m = await mount(
			<WarRoom
				data={room({
					company: {
						...room().company,
						website: "javascript:alert(1)",
						linkedinUrl: "javascript:alert(2)",
					},
					people: [
						person(1, "javascript:alert(3)"),
						person(2, "https://www.linkedin.com/in/ok"),
					],
				})}
			/>,
		);
		const hrefs = [...m.host.querySelectorAll("a")].map(
			(a) => a.getAttribute("href") ?? "",
		);
		expect(hrefs.filter((h) => h.toLowerCase().startsWith("javascript"))).toEqual(
			[],
		);
		const ok = m.host.querySelector('a[href^="https://www.linkedin.com"]');
		expect(ok?.getAttribute("rel")).toBe("noopener noreferrer");
		await m.done();
	});
});

// Item 7 ------------------------------------------------------------------

describe("the night-before sheet (review item 7)", () => {
	test("each list respects its cap and says how many more are in the war room", async () => {
		const { Sheet } = await import("./pages/study/StudySheet.tsx");
		const debrief = (id: number) => ({
			id,
			submissionId: 11,
			title: "Role 11",
			companyName: "Example Bank",
			stageId: null,
			kind: "technical" as const,
			heldOn: `2026-11-${10 + id}`,
			note: null,
			createdBy: "page" as const,
			createdAt: NOW,
			updatedAt: NOW,
			counts: { nailed: 0, shaky: 0, blanked: 8 },
			questions: Array.from({ length: 8 }, (_, i) => ({
				id: id * 100 + i,
				position: i,
				text: `Question ${id}.${i}`,
				topic: null,
				taggedBy: null,
				outcome: i % 2 === 0 ? ("blanked" as const) : ("nailed" as const),
			})),
		});
		const probes = Array.from({ length: 6 }, (_, i) => ({
			probeId: i + 1,
			question: `Probe ${i}?`,
			cvItem: { id: 1, slug: "x", title: "T", text: "CV line" },
			last: { outcome: "shaky", at: NOW },
		}));
		const data = room({
			applications: [
				app(11, {
					debriefs: [debrief(1), debrief(2), debrief(3)] as never,
					weakTopics: [
						{
							slug: "a",
							title: "Topic A",
							mastery: 0.2,
							summary: ["l1", "l2", "l3", "l4", "l5"],
						},
					] as never,
					brief: {
						text: "brief",
						questionsToAsk: Array.from(
							{ length: 15 },
							(_, i) => `Ask ${i + 1}`,
						).join("\n"),
					} as never,
				}),
			],
			totalApplications: 1,
			shakyProbes: probes as never,
			stories: Array.from({ length: 5 }, (_, i) => ({
				picked: false,
				story: story(i + 1, `Story ${i + 1}`, true),
			})),
		});
		const m = await mount(<Sheet room={data} submissionId={11} />);
		const sections = (title: string) =>
			[...m.host.querySelectorAll("section")].find((s) =>
				s.querySelector("h2")?.textContent?.startsWith(title),
			) as Element;
		const items = (s: Element) => s.querySelectorAll("li").length;
		const more = (s: Element) =>
			[...s.querySelectorAll(".st-sheet-more")].map((e) => e.textContent);
		const asked = sections("Asked in earlier rounds");
		expect(items(asked)).toBe(6);
		expect(more(asked)).toEqual(["and 18 more in the war room"]);
		// Blanked questions come first.
		expect(asked.textContent).not.toContain("(Technical, 11 Nov, nailed)");
		expect(asked.textContent).toContain("blanked");
		const probesSection = sections("CV lines");
		expect(items(probesSection)).toBe(4);
		expect(more(probesSection)).toEqual(["and 2 more in the war room"]);
		const topics = sections("Weakest topics");
		expect(topics.querySelectorAll(".st-sheet-topics ul li")).toHaveLength(3);
		expect(more(topics)).toEqual(["and 2 more in the war room"]);
		const stories = sections("Stories to have ready");
		expect(stories.querySelectorAll(".st-sheet-stories > div")).toHaveLength(3);
		expect(more(stories)).toEqual(["and 2 more in the war room"]);
		const ask = sections("Questions to ask");
		expect(items(ask)).toBe(6);
		expect(more(ask)).toEqual(["and 9 more in the war room"]);
		await m.done();
	});

	test("the on-screen-only lines are hidden when printed", async () => {
		const css = await Bun.file(
			new URL("./pages/study/study.css", import.meta.url),
		).text();
		const print = css.slice(css.lastIndexOf("@media print"));
		expect(print).toContain(".st-sheet-more");
		expect(print).toContain("line-clamp");
	});
});

// Item 12 -----------------------------------------------------------------

describe("readiness (review item 12)", () => {
	test("Not started only without mastery; a real zero reads 0%", async () => {
		const { WarRoom } = await import("./pages/study/StudyCompany.tsx");
		const m = await mount(
			<WarRoom
				data={room({
					applications: [
						app(11, { readiness: null }),
						app(12, { readiness: 0 }),
					],
					totalApplications: 2,
					focus: 11,
				})}
			/>,
		);
		const pcts = [...m.host.querySelectorAll(".st-ready-list .st-pct")].map(
			(e) => e.textContent,
		);
		expect(pcts).toEqual(["Not started", "0%"]);
		await m.done();
	});
});

// Item 13 and 14 ----------------------------------------------------------

describe("practice (review items 13 and 14)", () => {
	const reveal = (host: Element) =>
		[...host.querySelectorAll("button")].find(
			(b) => b.textContent === "Show the checklist",
		);

	test("after Show the checklist, focus is inside the checklist", async () => {
		const { StoryItem } = await import("./pages/study/practice.tsx");
		const m = await mount(
			<StoryItem
				mode="session"
				story={story(1, "Halving the pager", true)}
				picked={false}
				last={null}
				why={[]}
				submit={async () => {}}
				onDone={() => {}}
			/>,
		);
		await m.click(reveal(m.host));
		const active = document.activeElement;
		expect(active?.closest(".st-pr-points")).not.toBeNull();
		await m.done();
	});

	test("two clicks on Save before the first call resolves record one practice", async () => {
		const { StoryItem } = await import("./pages/study/practice.tsx");
		let calls = 0;
		let release: () => void = () => {};
		const m = await mount(
			<StoryItem
				mode="session"
				story={story(1, "Halving the pager", true)}
				picked={false}
				last={null}
				why={[]}
				submit={() => {
					calls++;
					return new Promise<void>((resolve) => {
						release = resolve;
					});
				}}
				onDone={() => {}}
			/>,
		);
		await m.click(reveal(m.host));
		const save = [...m.host.querySelectorAll(".st-dock button")].find((b) =>
			b.textContent?.startsWith("Save"),
		);
		// Both clicks land in one batch, before React can disable the button.
		await m.act(async () => {
			(save as HTMLElement).click();
			(save as HTMLElement).click();
		});
		expect(calls).toBe(1);
		await m.act(async () => release());
		await m.done();
	});

	test("the session player passes its session id to study.practice", async () => {
		const seen = await fakeClient();
		const { StudySession } = await import("./pages/study/StudySession.tsx");
		const id = "8a5c3f9e-2b7d-4c1e-9f6a-0d2b4c6e8f10";
		const stored = {
			id,
			minutes: 12,
			startedAt: new Date().toISOString(),
			items: [
				{
					kind: "story",
					story: story(1, "Halving the pager", true),
					picked: false,
					last: null,
					why: [],
				},
			],
			index: 0,
			results: [null],
			topics: [],
			moreDue: 0,
			pending: [],
		} as unknown as StoredSession;
		localStorage.setItem(SESSION_KEY, JSON.stringify(stored));
		const m = await mount(<StudySession minutes={12} />);
		await m.click(reveal(m.host));
		const save = [...m.host.querySelectorAll(".st-dock button")].find((b) =>
			b.textContent?.startsWith("Save"),
		);
		await m.click(save);
		const practice = seen.filter((s) => s.op === "study.practice");
		expect(practice).toHaveLength(1);
		expect(practice[0]?.input).toMatchObject({ storyId: 1, session: id });
		await m.done();
	});
});

// Item 14a ----------------------------------------------------------------

describe("linking an application from the empty war room (review item 14a)", () => {
	test("Link calls submissions.update with the submission id and the company id", async () => {
		const seen = await fakeClient();
		const { WarRoom } = await import("./pages/study/StudyCompany.tsx");
		const m = await mount(
			<WarRoom
				data={room({
					candidates: [
						{
							submissionId: 31,
							title: "Backend Engineer",
							companyName: "Example Bank",
						},
					],
				})}
			/>,
		);
		const link = [...m.host.querySelectorAll("button")].find(
			(b) => b.textContent === "Link",
		);
		await m.click(link);
		const update = seen.filter((s) => s.op === "submissions.update");
		expect(update).toHaveLength(1);
		expect(update[0]?.input).toEqual({ id: 31, companyId: 7 });
		await m.done();
	});
});
