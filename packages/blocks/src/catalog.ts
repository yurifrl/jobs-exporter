/**
 * ST0 spike: the study block catalog, defined once with Zod 4 and handed to
 * json-render. No React here: `apps/web` registers the components.
 */
import { defineCatalog, defineSchema } from "@json-render/core";
import { z } from "zod";

/**
 * Our own copy of the spec shape of `@json-render/react/schema`, plus the
 * element-level `on` field, which the React schema does not declare (its
 * issue 222: `catalog.validate()` strips it). Built with core only, so this
 * package does not depend on React.
 */
export const pageSchema = defineSchema(
	(s) => ({
		spec: s.object({
			root: s.string(),
			elements: s.record(
				s.object({
					type: s.ref("catalog.components"),
					props: s.propsOf("catalog.components"),
					children: s.array(s.string()),
					on: { ...s.any(), ...s.optional() },
				}),
			),
		}),
		catalog: s.object({
			components: s.map({
				props: s.zod(),
				slots: s.array(s.string()),
				description: s.string(),
				example: s.any(),
			}),
			actions: s.map({
				params: s.zod(),
				description: s.string(),
			}),
		}),
	}),
	{
		defaultRules: [
			'The root element is one "page"; its "children" list every block of the page in reading order.',
			'Blocks are leaves: every block has "children": [] and its element key equals its props.id.',
			"Every block carries id, topic and why. why.kind is one of demand, source, weakness, interview; why.ref points at the evidence by real ID.",
			'The "on" field goes on the element, never inside "props".',
		],
	},
);

export const whySchema = z.strictObject({
	kind: z.enum(["demand", "source", "weakness", "interview"]),
	label: z.string().min(1),
	ref: z.string().min(1),
});

const blockId = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase id");
const base = { id: blockId, topic: z.string().min(1), why: whySchema };

export const pageProps = z.strictObject({
	ref: z.string().regex(/^topic:[a-z0-9-]+$/),
	title: z.string().min(1),
});

export const summaryProps = z.strictObject({
	...base,
	lines: z.array(z.string().min(1)).min(1).max(3),
});

export const checkProps = z.strictObject({
	...base,
	kind: z.literal("numeric"),
	prompt: z.string().min(1),
	answer: z.strictObject({
		value: z.number(),
		tolerance: z.number().nonnegative(),
		unit: z.string().min(1).optional(),
	}),
	explain: z.string().min(1),
});

export const cardSchema = z.strictObject({
	id: blockId,
	front: z.string().min(1),
	back: z.string().min(1),
	source: z.string().min(1).optional(),
});

export const deckProps = z.strictObject({
	...base,
	cards: z.array(cardSchema).min(1),
});

export const catalog = defineCatalog(pageSchema, {
	components: {
		page: {
			props: pageProps,
			slots: ["default"],
			description:
				"The page: one per document, the root. Its children are the blocks.",
		},
		summary: {
			props: summaryProps,
			slots: [],
			description: "Up to three lines: what an interviewer wants to hear.",
		},
		check: {
			props: checkProps,
			slots: [],
			description:
				"A question with a machine-checked numeric answer (value within tolerance). Emits 'answer' when the reader checks.",
		},
		deck: {
			props: deckProps,
			slots: [],
			description:
				"Spaced-repetition cards (front, back, source). Emits 'queue' when the reader adds them to the review queue.",
		},
	},
	actions: {
		recordAnswer: {
			params: z.strictObject({ check: z.string(), value: z.unknown() }),
			description: "Record the reader's answer to a check.",
		},
		queueCards: {
			params: z.strictObject({ deck: z.string() }),
			description: "Add a deck's cards to the review queue.",
		},
	},
});

export type PageProps = z.infer<typeof pageProps>;
export type SummaryProps = z.infer<typeof summaryProps>;
export type CheckProps = z.infer<typeof checkProps>;
export type DeckProps = z.infer<typeof deckProps>;
export type BlockType = "summary" | "check" | "deck";
