/**
 * How to write a document, for a model's prompt. Written from our own
 * definitions: the fields come from each component's Zod schema and the
 * descriptions from the catalog, so the text cannot drift from the check.
 * The library's own prompt (`catalog.prompt()`, about 13 KB) teaches state,
 * repeat and streaming patches, which the check refuses.
 */
import { z } from "zod";
import { catalog, limits } from "./catalog.ts";
import type { Document } from "./check.ts";
import {
	CLIP_SECONDS_MAX,
	PAGE_BLOCKS_MAX,
	type PageDocument,
	pageCatalog,
} from "./page.ts";

/** A worked example, shown to the model; a test checks it passes `check`. */
export const exampleDocument: Document = {
	root: "main",
	elements: {
		main: { type: "Stack", props: {}, children: ["title", "roles", "more"] },
		title: { type: "Heading", props: { text: "Best-paid SRE roles" } },
		roles: {
			type: "Table",
			props: {
				columns: ["Title", "Company", "Pay (USD/yr)"],
				rows: [
					{
						cells: ["Staff SRE", "Acme", 210000],
						action: { label: "Open", name: "open_posting", context: { id: 7 } },
					},
				],
			},
		},
		more: {
			type: "Button",
			props: { label: "Show the next ten" },
			on: {
				press: {
					action: "send",
					params: { name: "show_more", context: { offset: 10 } },
				},
			},
		},
	},
};

type JsonSchema = {
	type?: string | string[];
	enum?: unknown[];
	const?: unknown;
	anyOf?: JsonSchema[];
	oneOf?: JsonSchema[];
	items?: JsonSchema;
	properties?: Record<string, JsonSchema>;
	required?: string[];
	additionalProperties?: JsonSchema | boolean;
	minLength?: number;
	maxLength?: number;
	minItems?: number;
	maxItems?: number;
	pattern?: string;
};

/** "1 to 20", "up to 20" or "at least 2" for a pair of limits; empty when there are none. */
function range(min: number | undefined, max: number | undefined): string {
	if (min !== undefined && max !== undefined) return `${min} to ${max}`;
	if (max !== undefined) return `up to ${max}`;
	if (min !== undefined && min > 0) return `at least ${min}`;
	return "";
}

/** A string's limits in words. The one pattern we use is named; any other is printed. */
function stringNote(schema: JsonSchema): string {
	const notes: string[] = [];
	if (schema.pattern === "^[a-z][a-z0-9_]*$") {
		notes.push("lower-case snake_case such as open_posting");
	} else if (schema.pattern) {
		notes.push(`matching ${schema.pattern}`);
	}
	const length = range(schema.minLength, schema.maxLength);
	if (length) notes.push(`${length} characters`);
	return notes.length > 0 ? ` (${notes.join(", ")})` : "";
}

/** A JSON Schema as a short TypeScript-like type. */
function typeOf(schema: JsonSchema): string {
	if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(" | ");
	if (schema.const !== undefined) return JSON.stringify(schema.const);
	if (schema.anyOf) return schema.anyOf.map(typeOf).join(" | ");
	if (schema.oneOf) return schema.oneOf.map(typeOf).join(" | ");
	if (schema.type === "array" && schema.items) {
		const { items } = schema;
		const union =
			items.anyOf || items.oneOf || items.enum || Array.isArray(items.type);
		const count = range(schema.minItems, schema.maxItems);
		const note = count ? ` (${count} items)` : "";
		return `${union ? `(${typeOf(items)})` : typeOf(items)}[]${note}`;
	}
	if (schema.type === "object") {
		if (schema.properties) return fieldsOf(schema);
		if (typeof schema.additionalProperties === "object") {
			return `{ [key: string]: ${typeOf(schema.additionalProperties)} }`;
		}
		return "{}";
	}
	if (Array.isArray(schema.type)) return schema.type.join(" | ");
	if (schema.type === "string") return `string${stringNote(schema)}`;
	return schema.type ?? "unknown";
}

function fieldsOf(schema: JsonSchema): string {
	const required = new Set(schema.required ?? []);
	const fields = Object.entries(schema.properties ?? {}).map(
		([name, field]) =>
			`${name}${required.has(name) ? "" : "?"}: ${typeOf(field)}`,
	);
	return fields.length === 0 ? "{}" : `{ ${fields.join(", ")} }`;
}

type AnyCatalog = typeof catalog | typeof pageCatalog;

/** The components and actions of a catalog, one line each: name, props, description. */
function reference(of: AnyCatalog): string {
	const components: Record<
		string,
		{ props: z.ZodType; slots: string[]; description: string }
	> = of.data.components;
	const actions: Record<string, { params: z.ZodType; description: string }> =
		of.data.actions;
	const lines = Object.entries(components).map(([name, def]) => {
		const props = typeOf(z.toJSONSchema(def.props) as JsonSchema);
		const kind = def.slots.length > 0 ? "container" : "leaf";
		return `- ${name} (${kind}) props ${props}. ${def.description}`;
	});
	const sends = Object.entries(actions).map(
		([name, def]) =>
			`- ${name} params ${typeOf(z.toJSONSchema(def.params) as JsonSchema)}. ${def.description}`,
	);
	const actionList =
		sends.length > 0 ? `\n\nActions:\n${sends.join("\n")}` : "";
	return `Components:\n${lines.join("\n")}${actionList}`;
}

/** The writing rules for a document: its shape, the components, an example. */
export function writingRules(): string {
	return `A document is JSON of the form { "root": "<key>", "elements": { "<key>": element, ... } }. The elements are a flat map: each key names one element, and a container lists its children's keys in order in "children". "root" is the key of the top element, usually a Stack.

An element is { "type": "<component>", "props": {...}, "children": ["<key>", ...] }. A leaf leaves "children" out; a container has at least one child. Only a Button has "on", next to "props", never inside it. The elements form a tree: every element must be reachable from the root, every child key must exist, and every element appears exactly once, as the root or as the child of one container (never listed twice, never under two parents, never an ancestor of itself). The tree is at most ${limits.depth} levels deep (the root is level 0) and has at most ${limits.elements} elements; a container has at most ${limits.children} children.

Write only the components and fields below, with values of the stated types: no other fields, no state, no "$state" or other expressions, no "visible", "repeat" or "watch". A field marked ? may be left out.

${reference(catalog)}

Example:
${JSON.stringify(exampleDocument)}`;
}

/** A worked study page, shown to the model; a test checks it passes `checkPage`. */
export const examplePage: PageDocument = {
	root: "page",
	elements: {
		page: {
			type: "Page",
			props: { topic: "k8s-networking", title: "Kubernetes networking" },
			children: [
				"summary",
				"cards",
				"dns-choice",
				"mtu",
				"packet-path",
				"kube-proxy-clip",
				"sources",
			],
		},
		summary: {
			type: "Summary",
			props: {
				topic: "k8s-networking",
				why: { kind: "demand", ref: "topic:k8s-networking/demand" },
				lines: [
					"Every pod gets its own IP; pods talk without NAT.",
					"A Service is a stable virtual IP that kube-proxy or eBPF maps to ready pods.",
				],
			},
		},
		cards: {
			type: "Deck",
			props: {
				topic: "k8s-networking",
				why: { kind: "source", ref: "source:1" },
				cards: [11, 12],
			},
		},
		"dns-choice": {
			type: "Check",
			props: {
				topic: "k8s-networking",
				why: { kind: "weakness", ref: "topic:k8s-networking/mastery" },
				kind: "choice",
				prompt: "Which component answers a pod's DNS query for a Service name?",
				options: ["kube-proxy", "CoreDNS", "the kubelet"],
				correct: 1,
				source: 1,
				explain:
					"CoreDNS serves cluster DNS; kube-proxy only programs Service routing.",
			},
		},
		mtu: {
			type: "Check",
			props: {
				topic: "k8s-networking",
				why: { kind: "source", ref: "source:1" },
				kind: "numeric",
				prompt: "A VXLAN overlay on a 1500-byte network leaves what pod MTU?",
				answer: { value: 1450, tolerance: 0, unit: "bytes" },
				source: 1,
				explain: "VXLAN adds 50 bytes of headers.",
			},
		},
		"packet-path": {
			type: "Check",
			props: {
				topic: "k8s-networking",
				why: { kind: "interview", ref: "submission:4/stage:9" },
				kind: "order",
				prompt: "Put a request to a ClusterIP Service in order.",
				items: [
					"The pod sends to the ClusterIP",
					"iptables rewrites the destination",
					"The packet reaches a backend pod",
				],
				source: 1,
				explain: "The rewrite happens on the sending node.",
			},
		},
		"kube-proxy-clip": {
			type: "Clip",
			props: {
				topic: "k8s-networking",
				why: { kind: "source", ref: "source:2" },
				title: "How kube-proxy programs iptables",
				source: 2,
				start: 752,
				end: 1002,
				takeaway:
					"kube-proxy turns each Service into iptables rules that pick a backend at random.",
			},
		},
		sources: { type: "Sources", props: { items: [1, 2] } },
	},
};

/**
 * Every refusal a study write can answer, with one line each. The one list:
 * `problem()` takes only these codes, so a code thrown in `packages/blocks`
 * or `packages/study` is always one `pageWritingRules()` prints.
 */
export const PAGE_REFUSALS = {
	unknown_block: "an element type that is not one of the study blocks",
	invalid_block:
		"a field that breaks its block's schema (a why whose kind and ref do not match included)",
	root_not_found: "root names no element",
	missing_child: "the page lists a key that is not an element",
	orphaned_element: "an element the page does not list",
	shared_element: "a block listed twice",
	too_deep: "a tree nested deeper than the walk allows",
	root_not_page: 'the root is not the element "page" of type Page',
	nested_block: "a block with children, or a second Page",
	too_many_blocks: `more than ${PAGE_BLOCKS_MAX} blocks`,
	duplicate_block: "a second Summary or Sources block",
	block_topic_mismatch: "a block's topic differs from the page's",
	ref_topic_mismatch:
		"a demand or mastery ref names another topic than its block",
	clip_bad_range: "a clip whose end is not after its start",
	clip_too_long: `a clip longer than ${CLIP_SECONDS_MAX} seconds`,
	duplicate_options: "two choice options that read the same",
	duplicate_items: "two order items that read the same",
	duplicate_item: "a source or card listed twice in one block",
	tolerance_too_wide:
		"a numeric tolerance over 10% of the value (0.01 when the value is 0)",
	reference_fails: "a check whose own right answer is not graded correct",
	topic_mismatch: "the Page's topic differs from the topic in the call",
	ref_unresolved:
		"a why.ref with no evidence behind it: no live demand, a source not on the page, no weak mastery (known and below 70%), or a stage not of that submission",
	source_unknown: "a source ID that is not a study source",
	source_not_on_page:
		"a source used by a check, clip, card or ref that the Sources block does not list",
	source_tier:
		"a check or card source that is not primary, or an anecdotal clip source",
	clip_not_youtube: "a clip source that is not a YouTube video address",
	card_unknown: "a deck card ID that does not exist",
	card_retired: "a retired card in a deck, or graded",
	already_retired: "study.retireCard on a card that is already retired",
	retire_breaks_page:
		"a retirement whose server-made page version would fail its checks (a 41st source, say)",
	card_topic_mismatch: "a deck card of another topic",
	page_cap: "a fourth new page by an AI caller today",
	version_conflict: "expectedVersion is not the page's version; read it again",
	patch_invalid:
		"a patch op outside /elements/, a path naming __proto__, constructor or prototype, or more than 50 ops",
	patch_path_missing:
		"a patch path that does not exist, or a list index past the end",
	patch_test_failed: "a patch test op whose value differs",
	unknown_topic: "a card for a topic study.setDemand has not created",
	duplicate_card: "a card front the topic's live cards already have",
	card_cap: "the 21st new card by an AI caller today",
	submission_unknown: "a demand for a submission that does not exist",
	stage_unknown:
		"an interview's stageId that is not a stage of that submission",
	linkedin_refused: "a LinkedIn source URL",
	tier_not_allowed:
		"a forum host (reddit, glassdoor, blind) with a tier other than anecdotal",
	source_in_use:
		"a tier change on a source that live cards use, or that a stored page's check (primary) or clip (not anecdotal) needs",
	invalid_url: "a source URL that is not http or https",
	wrong_kind:
		"an answer of another kind than its block (a choice to a numeric check, a check answer to a clip)",
	bad_choice: "a choice index that is not one of the options",
	not_a_number: "a numeric answer that is not a number in the check's unit",
	not_a_permutation:
		"an order answer that does not list every item exactly once",
} as const satisfies Record<string, string>;

/** A refusal code: a key of `PAGE_REFUSALS`. */
export type RefusalCode = keyof typeof PAGE_REFUSALS;

/** How to write a study page: its shape, the blocks, the order of calls, the refusals and an example. */
export function pageWritingRules(): string {
	const refusals = Object.entries(PAGE_REFUSALS)
		.map(([code, text]) => `- ${code}: ${text}`)
		.join("\n");
	return `A study page is JSON of the form { "root": "page", "elements": { "page": { "type": "Page", "props": { "topic", "title" }, "children": ["<block key>", ...] }, "<block key>": block, ... } }. The tree is flat: the page lists 1 to ${PAGE_BLOCKS_MAX} blocks in order, and a block has no children and no "on". A block's key is its ID (lower case, digits and single hyphens, up to 64 characters); keep keys the same across versions, because answers and flags point at them. At most one Summary and one Sources block. Every block's topic is the page's topic. Only the study blocks below are allowed.

why says what evidence a block stands on; the app writes the chip text from it. Its ref, by kind: demand "topic:<slug>/demand" (the topic has live demand); source "source:<id>" (listed in this page's Sources); weakness "topic:<slug>/mastery" (mastery known and below 70%); interview "submission:<id>/stage:<id>". A demand or weakness ref names the block's own topic.

Order of calls: study.putSources (get source IDs), then study.setDemand (creates the topic), then study.addCards (get card IDs; a card's source is primary), then study.putPage. A card is never edited: add a new one and study.retireCard with replacedBy. To change part of a page, study.patchPage with JSON Patch ops on /elements/... and expectedVersion.

${reference(pageCatalog)}

Refusals (one error lists every problem; fix them all and send again):
${refusals}

Example:
${JSON.stringify(examplePage)}`;
}
