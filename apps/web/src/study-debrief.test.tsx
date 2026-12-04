// The debrief form (ST6) in a fake DOM: the server's day, the stage checkbox
// against the application's newest stage row, the draft kept across a
// reload, and editing and deleting a debrief.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import type { DebriefView, StudyDebriefInput } from "@exporter/contract";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

beforeAll(() => {
	GlobalRegistrator.register();
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
	GlobalRegistrator.unregister();
});
beforeEach(() => {
	localStorage.clear();
});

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
		type: async (el: Element | null | undefined, value: string) => {
			if (!el) throw new Error("nothing to type in");
			const proto =
				el instanceof HTMLTextAreaElement
					? HTMLTextAreaElement.prototype
					: el instanceof HTMLSelectElement
						? HTMLSelectElement.prototype
						: HTMLInputElement.prototype;
			await act(async () => {
				Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
				el.dispatchEvent(
					new Event(el instanceof HTMLSelectElement ? "change" : "input", {
						bubbles: true,
					}),
				);
			});
		},
		done: async () => {
			await act(async () => root.unmount());
			host.remove();
		},
	};
}

/** A server day far from any browser's today, so a browser date would show. */
const TODAY = "2026-01-10";

const subject = (over: { latestStageAt?: string | null } = {}) => ({
	id: 11,
	title: "Site Reliability Engineer",
	companyName: "Example Bank",
	companyId: 7,
	currentStage: "applied" as const,
	latestStageAt: "2026-01-02T12:00:00.000Z",
	...over,
});

type Props = Parameters<
	typeof import("./pages/study/StudyDebrief.tsx").DebriefForm
>[0];

async function form(over: Partial<Props> = {}) {
	const { DebriefForm } = await import("./pages/study/StudyDebrief.tsx");
	const sent: StudyDebriefInput[] = [];
	const m = await mount(
		<DebriefForm
			subject={subject()}
			today={TODAY}
			interview={null}
			topics={[{ slug: "k8s-networking", title: "Kubernetes networking" }]}
			save={async (input) => {
				sent.push(input);
				return {};
			}}
			suggest={async () => ({ topics: [] })}
			{...over}
		/>,
	);
	const date = () =>
		m.host.querySelector('input[type="date"]') as HTMLInputElement;
	const box = () =>
		m.host.querySelector(".st-df-check input") as HTMLInputElement;
	const kind = () =>
		m.host.querySelector(".st-df-round select") as HTMLSelectElement;
	const question = (i = 0) =>
		m.host.querySelectorAll(".st-df-row textarea")[i] as HTMLTextAreaElement;
	const save = () =>
		m.host.querySelector('button[type="submit"]') as HTMLButtonElement;
	return { m, sent, date, box, kind, question, save };
}

const debrief: DebriefView = {
	id: 42,
	submissionId: 11,
	title: "Site Reliability Engineer",
	companyName: "Example Bank",
	stageId: null,
	kind: "behavioural",
	heldOn: "2026-01-08",
	note: "Went long on the incident.",
	createdBy: "page",
	createdAt: "2026-01-08T20:00:00.000Z",
	updatedAt: "2026-01-08T20:00:00.000Z",
	counts: { nailed: 1, shaky: 0, blanked: 1 },
	questions: [
		{
			id: 100,
			position: 0,
			text: "Tell me about an incident you led.",
			topic: null,
			taggedBy: null,
			outcome: "nailed",
		},
		{
			id: 101,
			position: 1,
			text: "How does a Service route to a pod?",
			topic: "k8s-networking",
			taggedBy: "page",
			outcome: "blanked",
		},
	],
} as DebriefView;

describe("the debrief form's day", () => {
	test("the date's default and its max are the server's today, not the browser's", async () => {
		const f = await form();
		expect(f.date().value).toBe(TODAY);
		expect(f.date().max).toBe(TODAY);
		await f.m.done();
	});
});

describe("the stage checkbox against the newest stage row", () => {
	test("a round dated before the application's newest stage row: unticked, disabled and explained", async () => {
		const f = await form({
			subject: subject({ latestStageAt: "2026-01-09T12:00:00.000Z" }),
		});
		await f.m.type(f.kind(), "technical");
		await f.m.type(f.date(), "2026-01-05");
		expect(f.box().checked).toBe(false);
		expect(f.box().disabled).toBe(true);
		expect(f.m.host.querySelector(".st-df-check")?.textContent).toContain(
			"the application already has a later stage",
		);
		await f.m.type(f.date(), TODAY);
		expect(f.box().checked).toBe(true);
		await f.m.done();
	});
});

describe("the draft across a reload", () => {
	test("typed questions come back after a remount, and saving clears them", async () => {
		const first = await form();
		await first.m.type(first.kind(), "technical");
		await first.m.type(first.question(), "How does DNS work in a cluster?");
		await first.m.done();

		const again = await form();
		expect(again.kind().value).toBe("technical");
		expect(again.question().value).toBe("How does DNS work in a cluster?");
		await again.m.click(again.m.host.querySelector(".st-df-outcome .shaky"));
		await again.m.click(again.save());
		expect(again.sent).toHaveLength(1);
		await again.m.done();

		const fresh = await form();
		expect(fresh.question().value).toBe("");
		await fresh.m.done();
	});
});

describe("editing and deleting a debrief", () => {
	test("Edit opens the form filled in and Save sends the edited debrief whole", async () => {
		const f = await form({ debrief, remove: async () => {} });
		expect(f.kind().value).toBe("behavioural");
		expect(f.date().value).toBe("2026-01-08");
		expect(f.question(0).value).toBe("Tell me about an incident you led.");
		expect(f.question(1).value).toBe("How does a Service route to a pod?");
		expect(
			f.m.host
				.querySelectorAll(".st-df-row")[1]
				?.querySelector('[aria-pressed="true"]')?.className,
		).toBe("blanked");
		await f.m.type(f.question(0), "Tell me about the outage you led.");
		await f.m.click(f.save());
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]).toMatchObject({
			submissionId: 11,
			heldOn: "2026-01-08",
			kind: "behavioural",
			advanceStage: false,
			note: "Went long on the incident.",
			questions: [
				{ text: "Tell me about the outage you led.", outcome: "nailed" },
				{
					text: "How does a Service route to a pod?",
					topic: "k8s-networking",
					outcome: "blanked",
				},
			],
		});
		await f.m.done();
	});

	test("Delete asks first and deletes only when confirmed", async () => {
		let removed = 0;
		const f = await form({
			debrief,
			remove: async () => {
				removed++;
			},
		});
		const del = () =>
			[...f.m.host.querySelectorAll("button")].find(
				(b) => b.textContent === "Delete this debrief",
			);
		const confirm = window.confirm;
		window.confirm = () => false;
		await f.m.click(del());
		expect(removed).toBe(0);
		window.confirm = () => true;
		await f.m.click(del());
		expect(removed).toBe(1);
		window.confirm = confirm;
		await f.m.done();
	});

	test("the edit route names the debrief", async () => {
		const { parseHash } = await import("./route.ts");
		const route = parseHash("#study/debrief/11?edit=42");
		expect(route.part).toBe("debrief");
		expect(route.params.get("edit")).toBe("42");
	});
});
