import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import type { Document, SendParams } from "@exporter/blocks";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

// The page is drawn in a fake DOM, registered before React is loaded.
beforeAll(() => {
	GlobalRegistrator.register();
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => GlobalRegistrator.unregister());

/** A button and a table whose row has an action. */
const document_: Document = {
	root: "main",
	elements: {
		main: { type: "Stack", props: {}, children: ["roles", "more"] },
		roles: {
			type: "Table",
			props: {
				columns: ["Title"],
				rows: [
					{
						cells: ["Staff SRE"],
						action: {
							label: "Open",
							name: "open_posting",
							context: { id: 1207 },
						},
					},
				],
			},
		},
		more: {
			type: "Button",
			props: { label: "Show more" },
			on: {
				press: {
					action: "send",
					params: { name: "show_more", context: { offset: 10 } },
				},
			},
		},
	},
};

async function draw(
	onAction: (params: SendParams) => void,
	document__: Document = document_,
) {
	const { act } = await import("react");
	const { createRoot } = await import("react-dom/client");
	const { Blocks } = await import("./Blocks.tsx");
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(<Blocks document={document__} onAction={onAction} />);
	});
	const click = async (element: Element) => {
		await act(async () => {
			element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
	};
	return { host, click };
}

describe("Blocks", () => {
	test("a button click sends its exact name and context, and its title shows them", async () => {
		const onAction = mock((_params: SendParams) => undefined);
		const { host, click } = await draw(onAction);
		const button = [...host.querySelectorAll("button")].find(
			(b) => b.textContent === "Show more",
		) as HTMLButtonElement;
		expect(button.title).toBe('sends: show_more {"offset":10}');
		await click(button);
		expect(onAction.mock.calls).toEqual([
			[{ name: "show_more", context: { offset: 10 } }],
		]);
	});

	test("a table row action sends its exact name and context, and its title shows them", async () => {
		const onAction = mock((_params: SendParams) => undefined);
		const { host, click } = await draw(onAction);
		const button = [...host.querySelectorAll("button")].find(
			(b) => b.textContent === "Open",
		) as HTMLButtonElement;
		expect(button.title).toBe('sends: open_posting {"id":1207}');
		await click(button);
		expect(onAction.mock.calls).toEqual([
			[{ name: "open_posting", context: { id: 1207 } }],
		]);
	});
});

describe("StudyRef (L19)", () => {
	test("is a link to the topic page naming the block or card", async () => {
		const { host } = await draw(() => undefined, {
			root: "main",
			elements: {
				main: { type: "Stack", props: {}, children: ["page", "card"] },
				page: { type: "StudyRef", props: { topic: "k8s-networking" } },
				card: { type: "StudyRef", props: { topic: "sql-indexes", card: 12 } },
			},
		});
		const links = [
			...host.querySelectorAll("a.ui-study-ref"),
		] as HTMLAnchorElement[];
		expect(links.map((a) => a.getAttribute("href"))).toEqual([
			"#study/topic/k8s-networking",
			"#study/topic/sql-indexes",
		]);
		expect(links[0]?.textContent).toBe("Studyk8s-networking");
		expect(links[1]?.textContent).toBe("Studysql-indexescard 12");
	});
});

describe("documentOf", () => {
	test("gives the same answer for the same output object, without checking again", async () => {
		const { documentOf } = await import("./Blocks.tsx");
		const first = documentOf(document_);
		expect(documentOf(document_)).toBe(first);
	});

	test("a hopeless output is errors, not a throw", async () => {
		const { documentOf } = await import("./Blocks.tsx");
		const elements: Record<string, unknown> = {};
		for (let i = 0; i < 20000; i++) {
			elements[`e${i}`] = { type: "Stack", props: {}, children: [`e${i + 1}`] };
		}
		expect("errors" in documentOf({ root: "e0", elements })).toBe(true);
		expect("errors" in documentOf(null)).toBe(true);
	});
});

describe("Chat's action handler", () => {
	test("a click while a reply is streaming sends nothing; otherwise it sends the message", async () => {
		const { actionHandler } = await import("./Chat.tsx");
		const send = mock((_text: string) => undefined);
		const clear = mock(() => undefined);
		const params = { name: "show_more", context: { offset: 10 } };
		actionHandler({ busy: true, clearError: clear, send })(params);
		expect(send).not.toHaveBeenCalled();
		actionHandler({ busy: false, clearError: clear, send })(params);
		expect(send.mock.calls).toEqual([['UI action "show_more": {"offset":10}']]);
		expect(clear).toHaveBeenCalledTimes(1);
	});
});
