/**
 * A study page (ST2): its own catalog of five blocks under one `Page` root,
 * and `checkPage`, the structure gate every write of a page passes. It reuses
 * ST1's document shape (`{ root, elements }`) but not its components, so a
 * chat document never holds a study block and a page never holds a chat
 * component.
 *
 * Three layers, as `check` in check.ts: the strict `pageShape`, the library's
 * `pageCatalog.validate`, and ST1's tree walk; then the page rules no schema
 * can say. Every problem carries a code, the first word of its message. The
 * document returned is always the input itself.
 */
import { defineCatalog } from "@json-render/core";
import { z } from "zod";
import { gradeCheck, referenceAnswer } from "./answers.ts";
import { documentSchema, limits } from "./catalog.ts";
import { walk } from "./check.ts";
import {
	DEMAND_REF,
	INTERVIEW_REF,
	MASTERY_REF,
	parseRef,
	SOURCE_REF,
} from "./refs.ts";
import type { RefusalCode } from "./rules.ts";

/** The most blocks a page holds. */
export const PAGE_BLOCKS_MAX = 24;
/** The longest clip, in seconds (the plan's six minutes). */
export const CLIP_SECONDS_MAX = 360;

const slugPattern = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const slug = z.string().min(3).max(60).regex(slugPattern);
/**
 * A block's key, which is its ID: stable across revisions. Never
 * `constructor` or `prototype`, which name an object's own machinery.
 */
export const blockKey = z
	.string()
	.min(1)
	.max(64)
	.regex(/^(?!(?:constructor|prototype)$)[a-z0-9]+(-[a-z0-9]+)*$/);
/** A row ID: a source or a card. */
const id = z.number().int().positive();
const line = (max: number) => z.string().min(1).max(max);

export const why = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("demand"),
		ref: z.string().regex(DEMAND_REF),
	}),
	z.strictObject({
		kind: z.literal("source"),
		ref: z.string().regex(SOURCE_REF),
	}),
	z.strictObject({
		kind: z.literal("weakness"),
		ref: z.string().regex(MASTERY_REF),
	}),
	z.strictObject({
		kind: z.literal("interview"),
		ref: z.string().regex(INTERVIEW_REF),
	}),
]);
const common = { topic: slug, why };

export const pageProps = z.strictObject({ topic: slug, title: line(120) });
export const summaryProps = z.strictObject({
	...common,
	title: line(120).optional(),
	lines: z.array(line(300)).min(1).max(3),
});
/** The citations: no topic or why of its own (Problem 3). */
export const sourcesProps = z.strictObject({
	items: z.array(id).min(1).max(40),
});
export const deckProps = z.strictObject({
	...common,
	title: line(120).optional(),
	cards: z.array(id).min(1).max(50),
});
const checkCommon = {
	...common,
	prompt: line(500),
	source: id,
	explain: line(1000),
};
export const checkProps = z.discriminatedUnion("kind", [
	z.strictObject({
		...checkCommon,
		kind: z.literal("choice"),
		options: z.array(line(300)).min(2).max(6),
		correct: z.number().int().min(0).max(5),
	}),
	z.strictObject({
		...checkCommon,
		kind: z.literal("numeric"),
		answer: z.strictObject({
			value: z.number(),
			tolerance: z.number().min(0),
			unit: line(24).optional(),
		}),
	}),
	z.strictObject({
		...checkCommon,
		kind: z.literal("order"),
		/** Written in the right order; the page shows them shuffled. */
		items: z.array(line(200)).min(3).max(8),
	}),
]);
const second = z.number().int().min(0).max(86_400);
export const clipProps = z.strictObject({
	...common,
	title: line(120),
	source: id,
	start: second,
	end: second,
	takeaway: line(240),
});

export type PageProps = z.infer<typeof pageProps>;
export type SummaryProps = z.infer<typeof summaryProps>;
export type SourcesProps = z.infer<typeof sourcesProps>;
export type DeckProps = z.infer<typeof deckProps>;
export type CheckProps = z.infer<typeof checkProps>;
export type ClipProps = z.infer<typeof clipProps>;
export type Why = z.infer<typeof why>;

export const pageCatalog = defineCatalog(documentSchema, {
	components: {
		Page: {
			props: pageProps,
			slots: ["default"],
			description:
				"The root of a study page: its topic and title. Its children are the blocks, in order.",
		},
		Summary: {
			props: summaryProps,
			slots: [],
			description:
				'Up to three lines: what an interviewer wants to hear. Title defaults to "What an interviewer wants to hear".',
		},
		Sources: {
			props: sourcesProps,
			slots: [],
			description:
				"The page's citations, by study source ID. Every source a check, clip, card or source ref uses must be listed here.",
		},
		Deck: {
			props: deckProps,
			slots: [],
			description:
				"Flash cards, by study card ID (create them first with study.addCards). They join the review queue.",
		},
		Check: {
			props: checkProps,
			slots: [],
			description:
				"A question with a machine-checked answer: choice (exactly one correct option, by index), numeric (value, absolute tolerance, fixed unit) or order (items written in the right order). Its source must be primary.",
		},
		Clip: {
			props: clipProps,
			slots: [],
			description:
				"A span of a YouTube video (start and end in whole seconds, at most 6 minutes) with a one-sentence takeaway. Its source is a YouTube video, not anecdotal.",
		},
	},
	actions: {},
});

const leafChildren = z.array(z.string()).optional();
function blockElement<T extends string, P extends z.ZodType>(
	type: T,
	props: P,
) {
	// `children` is allowed by the shape so that the rule layer can say
	// `nested_block` in its own words.
	return z.strictObject({
		type: z.literal(type),
		props,
		children: leafChildren,
	});
}

export const pageElementSchema = z.discriminatedUnion("type", [
	z.strictObject({
		type: z.literal("Page"),
		props: pageProps,
		children: z.array(blockKey).min(1).max(limits.children),
	}),
	blockElement("Summary", summaryProps),
	blockElement("Sources", sourcesProps),
	blockElement("Deck", deckProps),
	blockElement("Check", checkProps),
	blockElement("Clip", clipProps),
]);

/** The stored shape of a study page; `study.catalog` returns its JSON Schema. */
export const pageShape = z.strictObject({
	root: blockKey,
	elements: z
		.record(blockKey, pageElementSchema)
		.refine((elements) => Object.keys(elements).length <= limits.elements, {
			message: `Too big: expected at most ${limits.elements} elements`,
		})
		.meta({ maxProperties: limits.elements }),
});

export type PageElement = z.infer<typeof pageElementSchema>;
export type PageDocument = z.infer<typeof pageShape>;

export type PageProblem = { code: string; path: string; message: string };
export type PageCheckResult =
	| { ok: true; document: PageDocument }
	| { ok: false; problems: PageProblem[] };

function pointer(path: readonly PropertyKey[]): string {
	return `/${path.map(String).join("/")}`;
}

/** A problem whose message starts with its code, one of `PAGE_REFUSALS`. */
export function problem(
	code: RefusalCode,
	path: string,
	message: string,
): PageProblem {
	return { code, path, message: `${code}: ${message}` };
}

/** Checks a study page; never throws. */
export function checkPage(input: unknown): PageCheckResult {
	try {
		return checkPageDocument(input);
	} catch {
		return {
			ok: false,
			problems: [
				problem(
					"invalid_block",
					"/",
					"the page could not be checked; it is too large or too deeply nested",
				),
			],
		};
	}
}

function checkPageDocument(input: unknown): PageCheckResult {
	const strict = pageShape.safeParse(input);
	if (!strict.success) {
		return {
			ok: false,
			problems: strict.error.issues.map((issue) => {
				const [first, , third] = issue.path;
				const unknown =
					first === "elements" && issue.path.length === 3 && third === "type";
				return problem(
					unknown ? "unknown_block" : "invalid_block",
					pointer(issue.path),
					unknown
						? `${String(issue.path[1])} is not a study block (${issue.message})`
						: issue.message,
				);
			}),
		};
	}
	const document = input as PageDocument;
	const problems: PageProblem[] = walk(document).map((error) => {
		const code = error.message.split(":")[0] ?? "invalid_block";
		return { code, path: error.path, message: error.message };
	});
	const library = pageCatalog.validate(document);
	for (const issue of library.error?.issues ?? []) {
		problems.push(problem("invalid_block", pointer(issue.path), issue.message));
	}
	problems.push(...pageRules(document));
	return problems.length === 0
		? { ok: true, document }
		: { ok: false, problems };
}

const sameText = (text: string) => text.trim().toLowerCase();

/** The index of the first repeated value, or -1. */
function firstRepeat<T>(values: readonly T[]): number {
	const seen = new Set<T>();
	for (const [i, value] of values.entries()) {
		if (seen.has(value)) return i;
		seen.add(value);
	}
	return -1;
}

function pageRules(document: PageDocument): PageProblem[] {
	const problems: PageProblem[] = [];
	const add = (code: RefusalCode, path: string, message: string) =>
		problems.push(problem(code, path, message));
	const root = document.elements[document.root];
	if (document.root !== "page" || root?.type !== "Page") {
		add(
			"root_not_page",
			"/root",
			'the root must be the element "page" of type Page',
		);
	}
	const topic = root?.type === "Page" ? root.props.topic : undefined;
	if (root?.type === "Page" && root.children.length > PAGE_BLOCKS_MAX) {
		add(
			"too_many_blocks",
			`/elements/${document.root}/children`,
			`a page holds at most ${PAGE_BLOCKS_MAX} blocks, not ${root.children.length}`,
		);
	}
	const counts = { Summary: 0, Sources: 0 };
	for (const [key, element] of Object.entries(document.elements)) {
		const at = `/elements/${key}`;
		if (key === document.root) continue;
		if (element.type === "Page") {
			add("nested_block", at, `"${key}": a page has one Page, its root`);
			continue;
		}
		if (element.children && element.children.length > 0) {
			add(
				"nested_block",
				`${at}/children`,
				`"${key}": a block has no children; only the page lists blocks`,
			);
		}
		if (element.type === "Summary" || element.type === "Sources") {
			counts[element.type] += 1;
			if (counts[element.type] === 2) {
				add(
					"duplicate_block",
					at,
					`a page has at most one ${element.type} block`,
				);
			}
		}
		if (element.type !== "Sources") {
			const props = element.props;
			if (topic !== undefined && props.topic !== topic) {
				add(
					"block_topic_mismatch",
					`${at}/props/topic`,
					`"${key}" is about "${props.topic}" but the page is about "${topic}"`,
				);
			}
			const ref = parseRef(props.why.ref);
			if (
				(ref?.kind === "demand" || ref?.kind === "weakness") &&
				ref.topic !== props.topic
			) {
				add(
					"ref_topic_mismatch",
					`${at}/props/why/ref`,
					`"${props.why.ref}" names another topic than the block's "${props.topic}"`,
				);
			}
		}
		switch (element.type) {
			case "Sources": {
				const i = firstRepeat(element.props.items);
				if (i >= 0) {
					add(
						"duplicate_item",
						`${at}/props/items/${i}`,
						`source ${element.props.items[i]} is listed twice`,
					);
				}
				break;
			}
			case "Deck": {
				const i = firstRepeat(element.props.cards);
				if (i >= 0) {
					add(
						"duplicate_item",
						`${at}/props/cards/${i}`,
						`card ${element.props.cards[i]} is listed twice`,
					);
				}
				break;
			}
			case "Clip": {
				const { start, end } = element.props;
				if (end <= start) {
					add(
						"clip_bad_range",
						`${at}/props/end`,
						`end (${end}) must be after start (${start})`,
					);
				} else if (end - start > CLIP_SECONDS_MAX) {
					add(
						"clip_too_long",
						`${at}/props/end`,
						`a clip lasts at most ${CLIP_SECONDS_MAX} seconds, not ${end - start}`,
					);
				}
				break;
			}
			case "Check":
				problems.push(...checkRules(key, element.props));
				break;
		}
	}
	return problems;
}

function checkRules(key: string, props: CheckProps): PageProblem[] {
	const problems: PageProblem[] = [];
	const at = `/elements/${key}/props`;
	if (props.kind === "choice") {
		const i = firstRepeat(props.options.map(sameText));
		if (i >= 0) {
			problems.push(
				problem(
					"duplicate_options",
					`${at}/options/${i}`,
					`option ${i} repeats another option`,
				),
			);
		}
	}
	if (props.kind === "order") {
		const i = firstRepeat(props.items.map(sameText));
		if (i >= 0) {
			problems.push(
				problem(
					"duplicate_items",
					`${at}/items/${i}`,
					`item ${i} repeats another item`,
				),
			);
		}
	}
	if (props.kind === "numeric") {
		const { value, tolerance } = props.answer;
		const widest = value === 0 ? 0.01 : Math.abs(value) * 0.1;
		if (tolerance > widest) {
			problems.push(
				problem(
					"tolerance_too_wide",
					`${at}/answer/tolerance`,
					`the tolerance is at most ${value === 0 ? "0.01 when the value is 0" : "10% of the value"} (${widest}), not ${tolerance}`,
				),
			);
		}
	}
	const verdict = gradeCheck(props, referenceAnswer(props));
	if (!("correct" in verdict) || !verdict.correct) {
		problems.push(
			problem(
				"reference_fails",
				at,
				`"${key}": its own right answer is not graded correct${"invalid" in verdict ? ` (${verdict.invalid})` : ""}`,
			),
		);
	}
	return problems;
}
