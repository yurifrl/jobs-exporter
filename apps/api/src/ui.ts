// Generative UI in the chat (D69, proposed): the model answers with A2UI
// (a2ui.org) as well as text. It calls the `render_ui` tool with a program
// in A2UI Express, a compact language the A2UI agent SDK compiles into
// protocol v0.9 messages and checks against the basic component catalog. A
// program that does not compile comes back to the model as a tool error, so
// it can fix it; one that does is returned as messages the page renders
// with its own components (@a2ui/react). A button in a rendered UI sends
// its event back to the chat as the next user message.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
	A2uiGenerator,
	type A2uiRequestProcessor,
	type AgentToRendererMessage,
	CatalogConfig,
} from "@a2ui/agent";
import { tool } from "ai";
import * as z from "zod";

/** The v0.9 basic catalog's ID, which its JSON document leaves out. */
export const BASIC_CATALOG_ID =
	"https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";

/** The basic catalog's JSON document, as published in `@a2ui/web_core`. */
function basicCatalogPath(): string {
	// The package's entry point is `<package>/src/index.js`.
	return fileURLToPath(
		new URL(
			"./v0_9/schemas/catalogs/basic/catalog.json",
			import.meta.resolve("@a2ui/web_core"),
		),
	);
}

let cached: A2uiRequestProcessor | undefined;

/** The A2UI processor for the basic catalog, made once. */
export function uiProcessor(): A2uiRequestProcessor {
	if (cached === undefined) {
		const path = basicCatalogPath();
		// Read here first, so a missing file names the path.
		readFileSync(path);
		const catalog = CatalogConfig.fromPath(path, [], "v0.9", BASIC_CATALOG_ID);
		cached = new A2uiGenerator([catalog]).createProcessor({
			"v0.9": { supportedCatalogIds: [BASIC_CATALOG_ID] },
		} as never);
	}
	return cached;
}

/** The name the model calls. Chat tool names use `_`, never `.`. */
export const RENDER_UI_TOOL = "render_ui";

/**
 * What the system prompt says about UI, followed by the SDK's own
 * description of A2UI Express and the catalog. The SDK's text asks for
 * `<a2ui>` tags in the reply; here the program goes in the tool argument.
 */
export function uiInstructions(): string {
	return `## Showing UI (A2UI)

Besides text, you can show the person a small interface: a table of postings, cards comparing roles, a chart-like list of pay by title, buttons for next steps. Call the ${RENDER_UI_TOOL} tool with an A2UI Express program in its \`ui\` argument, written exactly as the contract below describes but WITHOUT the <a2ui> and </a2ui> tags. Never write <a2ui> blocks or Express code in your text reply. If the tool returns an error, fix the program and call it again.

Use UI when it makes data easier to scan (more than three postings, comparisons, numbers side by side); answer in plain text otherwise. Put the data in the data model ($/path = [...]) and bind components to it with templates, rather than repeating components. Link each posting with a Button whose action is Event("open_posting", {id: <posting id>}); other buttons use Event("<name>", {...}). When the person clicks a button, the next message reads 'UI action "<name>": <context JSON>'; act on it (for open_posting, call postings_get with that id). Write values as they are in the tool results; do not invent postings, pay or links.

${uiProcessor().promptSnippet}`;
}

export type RenderedUi = {
	/** A2UI v0.9 messages: create a surface, its components, its data. */
	messages: AgentToRendererMessage[];
};

/**
 * Compiles and checks an A2UI Express program. Throws with the SDK's
 * message (which says what to fix) when it does not compile or check.
 */
export function compileUi(program: string): RenderedUi {
	const body = program
		.trim()
		.replace(/^<a2ui>\s*/, "")
		.replace(/\s*<\/a2ui>$/, "");
	const parts = uiProcessor().parseResponse(`<a2ui>\n${body}\n</a2ui>`);
	const messages = parts.flatMap((part) =>
		part.type === "a2ui" ? part.a2ui : [],
	);
	if (messages.length === 0) {
		throw new Error(
			"The program produced no UI. Assign the top component to `root`.",
		);
	}
	return { messages };
}

/** The `render_ui` chat tool. */
export function renderUiTool() {
	return tool({
		description:
			"Show the person an interface in the chat, written in A2UI Express (see 'Showing UI' in your instructions). Returns the compiled A2UI messages, or an error saying what to fix.",
		inputSchema: z.object({
			ui: z
				.string()
				.min(1)
				.describe("An A2UI Express program, without <a2ui> tags."),
		}),
		execute: async ({ ui }) => compileUi(ui),
	});
}
