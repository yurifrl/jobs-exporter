/**
 * The catalog of blocks an AI may send (L1, L7): each component defined once
 * with Zod 4 and handed to json-render. No React here: `apps/web` registers
 * the components that draw them. ST1 holds the chat's general components;
 * the study blocks join in ST2.
 */
import { defineCatalog, defineSchema } from "@json-render/core";
import { z } from "zod";

/**
 * Our own copy of the spec shape of `@json-render/react/schema`, plus the
 * element-level `on` field, which the React schema does not declare (its
 * issue 222: `catalog.validate()` strips it). Built with core only, so this
 * package does not depend on React. `children` is optional: a leaf leaves it
 * out.
 */
export const documentSchema = defineSchema((s) => ({
	spec: s.object({
		root: s.string(),
		elements: s.record(
			s.object({
				type: s.ref("catalog.components"),
				props: s.propsOf("catalog.components"),
				children: { ...s.array(s.string()), ...s.optional() },
				on: { ...s.any(), ...s.optional() },
			}),
		),
	}),
	catalog: s.object({
		components: s.map({
			props: s.zod(),
			slots: s.array(s.string()),
			description: s.string(),
		}),
		actions: s.map({
			params: s.zod(),
			description: s.string(),
		}),
	}),
}));

/**
 * The limits of a document (also printed in the writing rules, from these
 * schemas): the drawing is bounded by them, and a model that writes more is
 * told so by the check.
 */
export const limits = {
	elements: 200,
	depth: 12,
	children: 200,
	rows: 200,
	columns: 20,
	items: 100,
	text: 2000,
	heading: 200,
	label: 100,
	name: 64,
} as const;

const text = z.string().min(1).max(limits.text);
const heading = z.string().min(1).max(limits.heading);
const label = z.string().min(1).max(limits.label);
const scalar = z.union([
	z.string().max(limits.text),
	z.number(),
	z.boolean(),
	z.null(),
]);

/** What a pressed button or a row's action sends back to the chat. */
export const sendParams = z.strictObject({
	name: z
		.string()
		.max(limits.name)
		.regex(/^[a-z][a-z0-9_]*$/, "a snake_case name, such as open_posting"),
	context: z.record(z.string(), scalar).optional(),
});

export const stackProps = z.strictObject({
	direction: z.enum(["column", "row"]).optional(),
});
export const cardProps = z.strictObject({ title: label.optional() });
export const headingProps = z.strictObject({
	text: heading,
	level: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
});
export const textProps = z.strictObject({
	text,
	variant: z.enum(["body", "caption"]).optional(),
});
export const listProps = z.strictObject({
	items: z.array(text).min(1).max(limits.items),
	ordered: z.boolean().optional(),
});
export const tableProps = z.strictObject({
	columns: z.array(label).min(1).max(limits.columns),
	rows: z
		.array(
			z.strictObject({
				cells: z.array(scalar).max(limits.columns),
				action: z.strictObject({ label, ...sendParams.shape }).optional(),
			}),
		)
		.max(limits.rows),
});
export const buttonProps = z.strictObject({
	label,
	variant: z.enum(["primary", "secondary"]).optional(),
});
export const dividerProps = z.strictObject({});
/**
 * A stored study item, by reference only (L19): a topic's page, one block on
 * it, or one card. The chat never writes study content inline; the API
 * refuses a reference that does not resolve, and the page draws a link.
 */
export const studyRefProps = z.strictObject({
	topic: z
		.string()
		.min(3)
		.max(60)
		.regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "a topic slug, such as k8s-networking"),
	block: z
		.string()
		.min(1)
		.max(64)
		.regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "a block key on the topic's page")
		.optional(),
	card: z.number().int().positive().optional(),
});

export const catalog = defineCatalog(documentSchema, {
	components: {
		Stack: {
			props: stackProps,
			slots: ["default"],
			description:
				"Lays out its children in a column (the default) or a row that wraps on a narrow screen.",
		},
		Card: {
			props: cardProps,
			slots: ["default"],
			description:
				"A bordered box around its children, with an optional title.",
		},
		Heading: {
			props: headingProps,
			slots: [],
			description: "A heading; level 1 is the largest, 2 the default.",
		},
		Text: {
			props: textProps,
			slots: [],
			description: "A paragraph of plain text; caption is smaller and muted.",
		},
		List: {
			props: listProps,
			slots: [],
			description:
				"A bulleted (or numbered, with ordered) list of short texts.",
		},
		Table: {
			props: tableProps,
			slots: [],
			description:
				"Rows of values under column headers; each row has one cell per column. A row may carry one action, drawn as a button at its end.",
		},
		Button: {
			props: buttonProps,
			slots: [],
			description:
				'A button. Its element needs "on": { "press": { "action": "send", "params": { "name": ..., "context": {...} } } }.',
		},
		Divider: {
			props: dividerProps,
			slots: [],
			description: "A thin horizontal line between sections.",
		},
		StudyRef: {
			props: studyRefProps,
			slots: [],
			description:
				"A link to a stored study item: a topic's page (topic only), one block on it (topic and block, the block's key from study_getPage) or one card (topic and card, its ID from study_listCards); never both block and card. Drawn as a link that opens the topic page. The item must exist; never write study content yourself.",
		},
	},
	actions: {
		send: {
			params: sendParams,
			description:
				"Sends the action's name and context back to the chat as the next message.",
		},
	},
});

export type SendParams = z.infer<typeof sendParams>;

/**
 * The chat message a `send` action becomes: the wording the chat used before
 * json-render (D71), kept so the model's instructions and a user's history read the same.
 */
export function actionMessage(params: SendParams): string {
	return `UI action "${params.name}": ${JSON.stringify(params.context ?? {})}`;
}

export type StudyRefProps = z.infer<typeof studyRefProps>;

/** Every StudyRef in a document, with its element key, for the server to resolve. */
export function studyRefsOf(document: {
	elements: Record<string, { type: string; props: unknown }>;
}): { key: string; ref: StudyRefProps }[] {
	return Object.entries(document.elements)
		.filter(([, element]) => element.type === "StudyRef")
		.map(([key, element]) => ({ key, ref: element.props as StudyRefProps }));
}
