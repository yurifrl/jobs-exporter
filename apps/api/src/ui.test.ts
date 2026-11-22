import { describe, expect, test } from "bun:test";
import { BASIC_CATALOG_ID, compileUi, uiInstructions } from "./ui.ts";

describe("A2UI in the chat (D69, proposed)", () => {
	test("compiles an Express program into v0.9 messages for the basic catalog", () => {
		const { messages } =
			compileUi(`$/rows = [{title: "Staff SRE", pay: "$210k", id: 7}]
row = Row([Text($title), Text($pay), Button(Text("Open"), action=Event("open_posting", {id: $id}))])
root = Column([Text("Top roles", variant="h2"), List(_template($/rows, row))])`);
		expect(messages[0] as unknown).toEqual({
			version: "v0.9",
			createSurface: { surfaceId: "main", catalogId: BASIC_CATALOG_ID },
		});
		const kinds = messages.map((m) =>
			Object.keys(m).find((k) => k !== "version"),
		);
		expect(kinds).toEqual([
			"createSurface",
			"updateComponents",
			"updateDataModel",
		]);
		expect(JSON.stringify(messages)).toContain('"open_posting"');
	});

	test("accepts a program wrapped in the tags anyway", () => {
		expect(
			compileUi('<a2ui>\nroot = Text("hi")\n</a2ui>').messages.length,
		).toBeGreaterThan(0);
	});

	test("says what to fix when the program does not compile", () => {
		expect(() => compileUi('root = Nope("x")')).toThrow(
			"Component 'Nope' is not defined in the catalog",
		);
	});

	test("tells the model to use the tool, with the SDK's description of Express", () => {
		const text = uiInstructions();
		expect(text).toContain("render_ui");
		expect(text).toContain("A2UI Express");
		expect(text).toContain("open_posting");
	});
});
