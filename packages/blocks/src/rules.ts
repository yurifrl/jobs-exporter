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
import { DATASET_CHARS_MAX, type SeriesDataset } from "./dataset.ts";
import { DRILL_DECISIONS_MAX, DRILL_PATHS_MAX } from "./drill.ts";
import {
	CLIP_SECONDS_MAX,
	type DrillProps,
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
				"pod-to-pod",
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
		"pod-to-pod": {
			type: "Diagram",
			props: {
				topic: "k8s-networking",
				why: { kind: "source", ref: "source:1" },
				title: "A packet from pod A to pod B",
				source: 1,
				layout: "flow",
				zones: [
					{ key: "node-1", label: "NODE 1" },
					{ key: "node-2", label: "NODE 2" },
				],
				nodes: [
					{ key: "pod-a", label: "Pod A", note: "10.0.1.5", zone: "node-1" },
					{ key: "veth", label: "veth pair", zone: "node-1" },
					{ key: "host-eth0", label: "Host eth0", zone: "node-1" },
					{ key: "node-eth0", label: "Node eth0", zone: "node-2" },
					{ key: "bridge", label: "cni0 bridge", zone: "node-2" },
					{
						key: "pod-b",
						label: "Pod B",
						note: "10.0.2.7",
						zone: "node-2",
						emphasis: true,
					},
				],
				edges: [
					{ from: "pod-a", to: "veth", step: 1 },
					{ from: "veth", to: "host-eth0" },
					{ from: "host-eth0", to: "node-eth0", label: "routed", step: 2 },
					{ from: "veth", to: "node-eth0", style: "alt", label: "overlay" },
					{ from: "node-eth0", to: "bridge" },
					{ from: "bridge", to: "pod-b", step: 3 },
				],
				steps: [
					"Pod A sends the packet to its default gateway.",
					"The host routes it to the other node.",
					"The bridge hands it to Pod B.",
				],
				legend: { main: "the packet path", alt: "the overlay shortcut" },
			},
		},
		sources: { type: "Sources", props: { items: [1, 2] } },
	},
};

/** A ramp of `n` values from `from` to `to` over the points `[a, b)`, else `base`. */
function curve(
	n: number,
	base: number,
	spans: { a: number; b: number; from: number; to: number }[],
): number[] {
	return Array.from({ length: n }, (_, i) => {
		const span = spans.find((s) => i >= s.a && i < s.b);
		if (!span) return base;
		const t = span.b - span.a <= 1 ? 1 : (i - span.a) / (span.b - span.a - 1);
		return Math.round((span.from + (span.to - span.from) * t) * 10) / 10;
	});
}

/**
 * A worked series dataset for `exampleDrill`, shown to the model; a test
 * checks it passes `checkDataset`. An hour from 13:30 a minute apart: a deploy
 * at 13:58 sends p99 latency and errors up and fills the connection pool;
 * the rollback at 14:12 brings them back.
 */
export const exampleDataset: SeriesDataset = {
	axis: { start: "13:30", stepSeconds: 60, points: 60 },
	series: [
		{
			key: "p99",
			label: "checkout p99",
			unit: "ms",
			values: curve(60, 240, [
				{ a: 28, b: 42, from: 300, to: 1400 },
				{ a: 42, b: 48, from: 1100, to: 260 },
			]),
		},
		{
			key: "errors",
			label: "5xx rate",
			unit: "%",
			values: curve(60, 0.1, [
				{ a: 28, b: 42, from: 0.4, to: 4.2 },
				{ a: 42, b: 48, from: 3, to: 0.2 },
			]),
		},
		{
			key: "pool",
			label: "db connections in use",
			unit: "of 100",
			values: curve(60, 38, [
				{ a: 28, b: 42, from: 60, to: 100 },
				{ a: 42, b: 48, from: 90, to: 40 },
			]),
		},
	],
	markers: [
		{ at: "13:58", label: "deploy v2.41.0" },
		{ at: "14:12", label: "rollback v2.40.3" },
	],
	logs: [
		{
			at: "13:58:12",
			level: "info",
			from: "deploy-bot",
			text: "checkout v2.41.0 rolled out to 3 of 3 pods",
		},
		{
			at: "14:01:40",
			level: "warn",
			from: "checkout-7d9f-x2kq",
			text: "pg pool: waited 820ms for a connection (in use 97/100)",
		},
		{
			at: "14:03:05",
			level: "error",
			from: "checkout-7d9f-x2kq",
			text: "POST /checkout 504 after 2000ms: context deadline exceeded",
		},
		{
			at: "14:04:51",
			level: "error",
			from: "checkout-7d9f-m8ts",
			text: "pg pool: timeout acquiring connection after 1000ms",
		},
	],
};

/**
 * A worked drill, shown to the model; a test checks it passes the drill
 * rules. Three decisions on its best run; the bad first move (restart the
 * database) leads to an extra step. Its source, dataset and cards are IDs
 * of rows created first.
 */
export const exampleDrill: DrillProps = {
	topic: "incident-response",
	why: { kind: "demand", ref: "topic:incident-response/demand" },
	title: "Checkout is slow",
	source: 3,
	dataset: 1,
	alert: {
		name: "CheckoutLatencySLOBurn",
		severity: "page",
		summary:
			"Checkout p99 is over 800 ms; the 30-day latency SLO is burning at 14.4x.",
		firedAt: "14:02",
	},
	panels: [
		{
			series: "p99",
			threshold: { value: 800, label: "SLO 800 ms", badWhen: "above" },
		},
		{ series: "errors" },
		{
			series: "pool",
			threshold: { value: 90, label: "pool 90%", badWhen: "above" },
		},
	],
	log: true,
	steps: [
		{
			key: "triage",
			at: "14:05",
			prompt: "You are on call and the page just fired. What do you do first?",
			options: [
				{
					text: "Open the deploy history for the last hour",
					short: "checked recent deploys",
					grade: "good",
					consequence:
						"checkout v2.41.0 went out at 13:58, four minutes before the burn started. The new build opens a connection per request.",
					hits: ["changes"],
					next: "mitigate",
				},
				{
					text: "Dig into traces of the slowest checkout requests",
					short: "dug into traces",
					grade: "meh",
					consequence:
						"Ten minutes later the traces show requests waiting on the database pool, but not why. The budget keeps burning.",
					next: "mitigate",
				},
				{
					text: "Restart the Postgres primary",
					short: "restarted Postgres",
					grade: "bad",
					consequence:
						"Worse. Every checkout fails for 90 seconds while the primary recovers, and the pool fills again as soon as it is back.",
					next: "db-down",
				},
			],
		},
		{
			key: "db-down",
			at: "14:08",
			prompt: "Checkout is failing outright while the primary recovers. Now?",
			options: [
				{
					text: "Wait for recovery and look at what changed",
					short: "waited for recovery",
					grade: "good",
					consequence:
						"The primary is back at 14:09, and the pool fills again within a minute.",
					next: "mitigate",
				},
				{
					text: "Fail over to the replica",
					short: "failed over",
					grade: "bad",
					consequence:
						"The replica is promoted cold and lags; the new primary fills its pool within a minute.",
					next: "mitigate",
				},
			],
		},
		{
			key: "mitigate",
			at: "14:10",
			prompt: "p99 is 1.4 s and the pool is at 100 of 100. What now?",
			options: [
				{
					text: "Roll back checkout to v2.40.3",
					short: "rolled back to v2.40.3",
					grade: "good",
					consequence:
						"The rollback finishes at 14:12. Connections drop to 40 of 100 and p99 falls under 300 ms within five minutes.",
					hits: ["rollback"],
					next: "close",
				},
				{
					text: "Scale checkout from 3 to 6 pods",
					short: "scaled to 6 pods",
					grade: "bad",
					consequence:
						"Worse. Six pods open more connections to a pool already at 100 of 100; queueing grows and p99 climbs to 1.9 s.",
					next: "close",
				},
				{
					text: "Wait ten minutes to see if it settles",
					short: "waited",
					grade: "meh",
					consequence:
						"It does not settle. At 14:20 a teammate rolls back and p99 recovers by 14:25.",
					next: "close",
				},
			],
		},
		{
			key: "close",
			at: "14:16",
			prompt: "Latency is back under the SLO. What do you do before closing?",
			options: [
				{
					text: "Declare the incident, post an update and watch the SLI for 15 minutes",
					short: "declared, updated, watched",
					grade: "good",
					consequence:
						"Support links your update in two tickets. The SLI stays green; you close at 14:31 and open the postmortem.",
					hits: ["declare", "update", "verify"],
				},
				{
					text: "Post a short update and close the alert",
					short: "updated and closed",
					grade: "meh",
					consequence:
						"Nobody knew an incident was running until your update, and nobody checked that the fix held.",
					hits: ["update"],
				},
				{
					text: "Close the alert: it is fixed",
					short: "closed the alert",
					grade: "bad",
					consequence:
						"Support learns about the outage from customers an hour later, and nobody checks the SLI.",
				},
			],
		},
	],
	rubric: [
		{
			key: "changes",
			label: "Check recent changes",
			needs: ["changes"],
			yes: "You looked at what changed before touching anything.",
			no: "You never checked what changed; the deploy was the cause.",
		},
		{
			key: "mitigate",
			label: "Mitigate before you diagnose",
			needs: ["rollback"],
			yes: "You rolled back first and diagnosed later.",
			no: "You did not roll back, so users waited longer.",
		},
		{
			key: "communicate",
			label: "Declare and communicate",
			needs: ["declare", "update"],
			yes: "You declared the incident and kept people updated.",
			no: "You did not both declare the incident and post an update.",
		},
		{
			key: "verify",
			label: "Confirm recovery against the SLI",
			needs: ["verify"],
			yes: "You watched the SLI before closing.",
			no: "You closed without checking that the SLI recovered.",
		},
	],
	cards: [21, 22],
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
		"a source used by a check, clip, drill, diagram, card or ref that the Sources block does not list",
	source_tier:
		"a check, drill, diagram or card source that is not primary, or an anecdotal clip source",
	clip_not_youtube: "a clip source that is not a YouTube video address",
	card_unknown: "a deck or drill card ID that does not exist",
	card_retired: "a retired card in a deck or drill, or graded",
	already_retired: "study.retireCard on a card that is already retired",
	retire_breaks_page:
		"a retirement whose server-made page version would fail its checks (a 41st source, say)",
	card_topic_mismatch: "a deck or drill card of another topic",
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
		"a tier change on a source that live cards use, or that a stored page's check, drill or diagram (primary) or clip (not anecdotal) needs",
	invalid_url: "a source URL that is not http or https",
	wrong_kind:
		"an answer of another kind than its block (a choice to a numeric check, a check answer to a clip, any answer to a diagram)",
	bad_choice:
		"a choice index that is not one of the options (of a check, or of a drill step)",
	not_a_number: "a numeric answer that is not a number in the check's unit",
	not_a_permutation:
		"an order answer that does not list every item exactly once",
	duplicate_key:
		"two items with the same key in one block or dataset (drill steps or rubric rules, diagram nodes or zones, dataset series)",
	drill_next_unknown: "a drill option whose next names no step",
	drill_cycle: "a drill step that can be reached again from itself",
	drill_unreachable: "a drill step that no run from the first step reaches",
	drill_path_too_long: `a drill run of more than ${DRILL_DECISIONS_MAX} decisions`,
	drill_too_many_paths: `a drill with more than ${DRILL_PATHS_MAX} runs`,
	drill_step_trivial:
		"a drill step with no good option, or with only good options",
	drill_hit_unknown: "a drill option that hits a tag no rubric rule needs",
	drill_rubric_unused: "a rubric rule that needs a tag no option hits",
	drill_best_not_full: "a drill where no run scores full marks",
	drill_no_worse_path:
		"a drill where every run scores full marks (at least one must score less)",
	drill_grade_mismatch:
		"a drill run of only good options that scores less than full, or a run with a bad option that scores full",
	drill_time_order:
		"a drill step earlier than the step before it on some run, or an alert fired after the first step",
	diagram_edge_unknown: "a diagram edge that names a node that does not exist",
	diagram_self_edge: "a diagram edge from a node to itself",
	diagram_orphan: "a diagram node with no edge",
	diagram_cycle: "a cycle among the diagram edges that are not back",
	diagram_back_edge:
		"more than 2 back edges, or a back edge whose target comes after its source",
	diagram_zone:
		"zones given and a node with no zone or an unknown zone, or a node with a zone when there are no zones",
	diagram_zone_order: "an edge (not back) from a later zone to an earlier one",
	diagram_too_deep: "a diagram of more than 6 layers",
	diagram_too_wide:
		"a diagram layer with more than 3 nodes, or more than 4 counting the bends of long edges",
	diagram_crossings:
		"a diagram whose laid-out wires cross more than 2 times; reorder the nodes or split the diagram",
	diagram_steps:
		"step markers that are not exactly 1..n each used once, or a steps list whose length is not n",
	invalid_dataset:
		"a dataset that breaks its schema, or a change of an existing dataset's kind",
	series_length_mismatch:
		"a dataset series whose number of values differs from the axis' points",
	axis_past_midnight: "a dataset axis that runs past 23:59:59",
	marker_outside_axis:
		"a dataset marker before the axis start or after its end",
	dataset_too_large: `a dataset whose data is longer than ${DATASET_CHARS_MAX} characters of JSON`,
	dataset_unknown: "a drill dataset ID that is not a study dataset",
	series_unknown: "a drill panel series that is not a series of its dataset",
	dataset_no_logs: "a drill with log: true whose dataset has no log lines",
	dataset_in_use:
		"replacing a dataset that a stored page's drill uses; put it under a new name",
	item_unknown:
		"an answer's item that names nothing in the block, or an item sent to a block that has none",
	drill_unfinished: "a drill run whose choices end before the drill does",
	drill_past_end: "a drill run with choices left after the drill ended",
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

Order of calls: study.putSources (get source IDs), then study.setDemand (creates the topic), then study.putDataset for a drill (get its ID), then study.addCards (get card IDs; a card's source is primary; a drill's cards too), then study.putPage. A card is never edited: add a new one and study.retireCard with replacedBy. To change part of a page, study.patchPage with JSON Patch ops on /elements/... and expectedVersion.

${reference(pageCatalog)}

Refusals (one error lists every problem; fix them all and send again):
${refusals}

Example:
${JSON.stringify(examplePage)}

A Drill needs its dataset first: study.putDataset { name, title, kind: "series", data }, then the dataset's ID in the drill. Example data:
${JSON.stringify(exampleDataset)}

Example Drill props (source 3, dataset 1 and cards 21 and 22 created first):
${JSON.stringify(exampleDrill)}`;
}
