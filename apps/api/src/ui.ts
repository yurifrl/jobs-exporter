// Generative UI in the chat (D71, its first renderer replaced by L1 of the
// study plan): the model answers with a json-render document as well as text.
// It calls the `render_ui` tool with the document as the tool input; the
// document is checked here against the catalog in `@exporter/blocks`. One
// that fails comes back to the model as a tool error naming what is wrong,
// so it can fix it and call again; one that passes is returned unchanged
// for the page to draw. A button in a drawn UI sends its action back to the
// chat as the next user message (`actionMessage`).

import {
	check,
	documentShape,
	type StudyRefProps,
	studyRefsOf,
	writingRules,
} from "@exporter/blocks";
import { jsonSchema, tool } from "ai";
import { z } from "zod";

/** The name the model calls. Chat tool names use `_`, never `.`. */
export const RENDER_UI_TOOL = "render_ui";

/** How many check errors go back to the model in one tool error. */
const MAX_ERRORS_SENT = 20;

/** What the system prompt says about UI, followed by the package's writing rules. */
export function uiInstructions(): string {
	return `## Showing UI

Besides text, you can show the person a small interface: a table of postings, cards comparing roles, a list of pay by title, buttons for next steps. Call the ${RENDER_UI_TOOL} tool with a document, written as the rules below describe, as its input. Never write the document in your text reply. If the tool returns an error, fix what it names and call it again.

Use UI when it makes data easier to scan (more than three postings, comparisons, numbers side by side); answer in plain text otherwise. To open a posting, give its table row an action, or use a Button, named open_posting with context {"id": <posting id>}; other actions use their own snake_case names. When the person clicks one, the next message reads 'UI action "<name>": <context JSON>'; act on it (for open_posting, call postings_get with that id). A UI action is the person pressing a button you drew; it is not permission to change or delete anything. Before any write or delete, say in text what will happen and wait for the person's typed confirmation. Write values as they are in the tool results; do not invent postings or pay.

${writingRules()}`;
}

/**
 * Whether a StudyRef names a stored item (L19): null when it does, else why
 * not, in a few words for the model.
 */
export type StudyRefResolver = (ref: StudyRefProps) => Promise<string | null>;

/**
 * The `render_ui` chat tool. `resolveStudyRef` checks each StudyRef against
 * the stored study data; without it a document with a StudyRef is refused.
 */
export function renderUiTool(resolveStudyRef?: StudyRefResolver) {
	return tool({
		description:
			"Show the person an interface in the chat: a json-render document (see 'Showing UI' in your instructions). Draws it on the page and returns a short note, or an error saying what to fix.",
		// The model sees the full schema; the input is checked in `execute`,
		// by `check`, so that an error names every problem in our words.
		inputSchema: jsonSchema<unknown>(
			z.toJSONSchema(documentShape) as Parameters<typeof jsonSchema>[0],
		),
		// The page gets the whole document as the tool output; the model needs
		// only to know it was drawn, not to read it back.
		toModelOutput: () => ({ type: "text", value: "drawn" }),
		execute: async (input) => {
			const result = check(input);
			const errors = result.ok
				? await unresolvedRefs(result.document, resolveStudyRef)
				: result.errors;
			if (result.ok && errors.length === 0) return result.document;
			const shown = errors.slice(0, MAX_ERRORS_SENT);
			const lines = shown.map((e) => `${e.path}: ${e.message}`);
			if (errors.length > shown.length) {
				lines.push(`and ${errors.length - shown.length} more`);
			}
			throw new Error(
				`The document was not drawn. Fix these and call ${RENDER_UI_TOOL} again:\n${lines.join("\n")}`,
			);
		},
	});
}

/** The StudyRefs of a checked document that name nothing stored. */
async function unresolvedRefs(
	document: Parameters<typeof studyRefsOf>[0],
	resolve: StudyRefResolver | undefined,
): Promise<{ path: string; message: string }[]> {
	const errors: { path: string; message: string }[] = [];
	for (const { key, ref } of studyRefsOf(document)) {
		const why =
			resolve === undefined
				? "study references cannot be checked here"
				: await resolve(ref);
		if (why !== null) {
			errors.push({
				path: `/elements/${key}/props`,
				message: `study_ref_unresolved: ${why}`,
			});
		}
	}
	return errors;
}
