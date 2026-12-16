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
	MANIFEST_DEPTH_MAX,
	MANIFEST_DOCS_MAX,
	MANIFEST_LINES_MAX,
} from "./manifest.ts";
import {
	type CheckProps,
	CLIP_SECONDS_MAX,
	type DrillProps,
	ENGINE_CHECKS_MAX,
	PAGE_BLOCKS_MAX,
	type PageDocument,
	PLAYLIST_SECONDS_MAX,
	type PlaylistProps,
	pageCatalog,
	READINGS_PER_PAGE_MAX,
	STOPS_CLIP_SECONDS_MAX,
} from "./page.ts";
import { STOPS_GAP_MAX, STOPS_GAP_MIN } from "./playlist.ts";
import type { ShellDataset } from "./shell.ts";
import type { SqlDataset } from "./sql.ts";

/** Characters a page may quote from one reading source, and all pages together (L37). */
export const READING_SOURCE_PAGE_CHARS = 2_000;
export const READING_SOURCE_TOTAL_CHARS = 3_000;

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
				"otel-clip",
				"pod-to-pod",
				"tracing-reading",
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
		"otel-clip": {
			type: "Clip",
			props: {
				topic: "k8s-networking",
				why: { kind: "source", ref: "source:2" },
				title:
					"How OpenTelemetry auto-instrumentation hooks into a running app",
				source: 2,
				room: "ud2120",
				speakers: "Israel Blancas, Jose Gomez-Selles",
				start: 490,
				end: 700,
				takeaway:
					"The speaker shows how an agent adds instrumentation to libraries as they load, so traces appear without code changes.",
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
		"tracing-reading": {
			type: "Reading",
			props: {
				topic: "k8s-networking",
				why: { kind: "source", ref: "source:3" },
				title:
					"From Dashboard Soup to Observability Lasagna: Building Better Layers",
				source: 3,
				speakers: "Martha Lambert",
				event: "QCon London 2025",
				section: "Backstory",
				passage:
					"Our story starts in early 2024. We'd just finished building an on-call product, so something that handles your alerts and pages you, wakes you up in the middle of the night when your software goes wrong. I'm going to use on-call as an example throughout this talk because I'm sure most of you know what it means to be paged.",
				note: "Why a paging product needs its own observability first.",
				checks: [
					{
						key: "product",
						kind: "choice",
						prompt:
							"What had the team just finished building when the story starts?",
						options: [
							"An on-call product",
							"A tracing backend",
							"A dashboard library",
						],
						correct: 0,
						explain:
							"The passage says they had just built an on-call product that pages you.",
					},
				],
			},
		},
		sources: { type: "Sources", props: { items: [1, 2, 3] } },
	},
};

/**
 * A worked playlist of each mode, shown to the model; a test checks each
 * passes `checkPage` in place of the example page's clip. Source 1 is
 * primary, source 2 a FOSDEM 2025 talk page (curated).
 */
export const examplePlaylists: Record<PlaylistProps["mode"], PlaylistProps> = {
	stops: {
		topic: "k8s-networking",
		why: { kind: "source", ref: "source:2" },
		title: "OpenTelemetry instrumentation, with stops",
		mode: "stops",
		clip: {
			title: "Auto-instrumentation, end to end",
			source: 2,
			room: "ud2120",
			speakers: "Israel Blancas, Jose Gomez-Selles",
			start: 300,
			end: 1000,
			takeaway:
				"How an agent adds spans to a running service without code changes.",
		},
		stops: [
			{
				key: "inject",
				at: 600,
				kind: "choice",
				prompt: "When does a Java agent add its instrumentation?",
				options: ["When classes load", "At compile time", "At deploy time"],
				correct: 0,
				source: 1,
				explain: "A Java agent rewrites bytecode as classes are loaded.",
			},
			{
				key: "export",
				at: 900,
				kind: "order",
				prompt: "Put a span's path in order.",
				items: [
					"The library call is wrapped",
					"A span is recorded",
					"The exporter sends it",
				],
				source: 1,
				explain: "Instrumentation records spans, and the exporter ships them.",
			},
		],
	},
	"per-clip": {
		topic: "k8s-networking",
		why: { kind: "source", ref: "source:2" },
		title: "Instrumentation in two steps",
		mode: "per-clip",
		items: [
			{
				key: "zero-code",
				clip: {
					title: "Zero-code instrumentation",
					source: 2,
					room: "ud2120",
					speakers: "Israel Blancas, Jose Gomez-Selles",
					start: 490,
					end: 700,
					takeaway: "Why zero-code instrumentation is the starting point.",
				},
				checks: [
					{
						key: "zero-code-q",
						kind: "choice",
						prompt:
							"What does zero-code instrumentation need from the app's code?",
						options: ["No changes", "A span per function", "A rebuild"],
						correct: 0,
						source: 1,
						explain:
							"It works from outside the code, through an agent or a hook.",
					},
				],
			},
			{
				key: "manual",
				why: { kind: "demand", ref: "topic:k8s-networking/demand" },
				clip: {
					title: "When to add spans by hand",
					source: 2,
					room: "ud2120",
					speakers: "Israel Blancas, Jose Gomez-Selles",
					start: 700,
					end: 1000,
					takeaway:
						"Manual spans cover the business logic an agent cannot see.",
				},
				checks: [
					{
						key: "manual-q",
						kind: "numeric",
						prompt: "How many spans does one wrapped operation record?",
						answer: { value: 1, tolerance: 0 },
						source: 1,
						explain: "One span per operation.",
					},
				],
			},
		],
	},
	plain: {
		topic: "k8s-networking",
		why: { kind: "source", ref: "source:2" },
		title: "Watch list: instrumentation",
		mode: "plain",
		items: [
			{
				key: "intro",
				clip: {
					title: "Why instrumentation matters",
					source: 2,
					room: "ud2120",
					speakers: "Israel Blancas, Jose Gomez-Selles",
					start: 23,
					end: 200,
					takeaway: "What the talk sets out to explain.",
				},
			},
			{
				key: "agents",
				clip: {
					title: "Agents and hooks",
					source: 2,
					room: "ud2120",
					speakers: "Israel Blancas, Jose Gomez-Selles",
					start: 490,
					end: 700,
					takeaway: "How agents hook into a runtime.",
				},
			},
		],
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

const MANIFEST_STARTER = `apiVersion: apps/v1
kind: Deployment
metadata: { name: checkout }
spec:
  replicas: 3
  selector: { matchLabels: { app: checkout } }
  template:
    metadata: { labels: { app: checkout } }
    spec:
      containers:
        - name: api
          image: registry.local/checkout:2.40.3
          ports: [{ containerPort: 8080 }]
          resources: { limits: { memory: 512Mi } }
          readinessProbe:
            httpGet: { path: /healthz, port: 8000 }
`;

/** The incidents table of the exercises mock; a `sql` check's dataset. */
export const exampleSqlDataset: SqlDataset = {
	tables: [
		{
			name: "incidents",
			columns: [
				{ name: "id", type: "integer" },
				{ name: "service", type: "text" },
				{ name: "sev", type: "integer" },
				{ name: "opened_at", type: "timestamp" },
				{ name: "resolved_at", type: "timestamp", nullable: true },
			],
			primaryKey: ["id"],
			rows: [
				[1, "checkout", 1, "2026-11-02 10:04", "2026-11-02 11:16"],
				[2, "checkout", 2, "2026-11-09 22:40", "2026-11-09 23:05"],
				[3, "payments", 1, "2026-11-12 03:10", "2026-11-12 05:52"],
				[4, "payments", 3, "2026-11-14 09:00", "2026-11-14 09:20"],
				[5, "search", 2, "2026-11-20 14:30", "2026-11-20 15:18"],
				[6, "payments", 2, "2026-11-25 18:02", "2026-11-25 18:41"],
			],
		},
	],
	note: "Times are UTC.",
};

/** A simulated cluster for the shell mock: one pod of `checkout` is OOMKilled. */
export const exampleShellDataset: ShellDataset = {
	host: "bastion",
	user: "user",
	cwd: "~",
	commands: [
		{
			match: "kubectl get {namespaces,ns}",
			output:
				"NAME       STATUS   AGE\ncheckout   Active   41d\nkube-system   Active   41d",
		},
		{
			match: "kubectl get pods {-n,--namespace} checkout",
			output:
				"NAME                       READY   STATUS             RESTARTS      AGE\ncheckout-7d9f8c6b5-2xkqp   1/1     Running            0             3h\ncheckout-7d9f8c6b5-9tmwz   0/1     CrashLoopBackOff   5 (40s ago)   3h\ncheckout-7d9f8c6b5-qq4lr   1/1     Running            0             3h",
		},
		{
			match: "kubectl describe pods {-n,--namespace} checkout",
			output: [
				["checkout-7d9f8c6b5-2xkqp", "Running", "", "", 0],
				[
					"checkout-7d9f8c6b5-9tmwz",
					"Waiting",
					"CrashLoopBackOff",
					"OOMKilled",
					5,
				],
				["checkout-7d9f8c6b5-qq4lr", "Running", "", "", 0],
			]
				.map(([name, state, why, last, restarts]) =>
					[
						`Name:         ${name}`,
						"Namespace:    checkout",
						"Node:         node-2",
						"Status:       Running",
						"Containers:",
						"  api:",
						`    State:          ${state}${why ? `\n      Reason:       ${why}` : ""}`,
						last
							? `    Last State:     Terminated\n      Reason:       ${last}\n      Exit Code:    137`
							: "    Last State:     <none>",
						`    Restart Count:  ${restarts}`,
					].join("\n"),
				)
				.join("\n\n"),
		},
		{
			match:
				"kubectl describe pod checkout-7d9f8c6b5-9tmwz {-n,--namespace} checkout",
			output:
				"Name:         checkout-7d9f8c6b5-9tmwz\nNamespace:    checkout\nNode:         node-2\nStatus:       Running\nContainers:\n  api:\n    State:          Waiting\n      Reason:       CrashLoopBackOff\n    Last State:     Terminated\n      Reason:       OOMKilled\n      Exit Code:    137\n    Restart Count:  5",
		},
		{
			match: "kubectl describe pod * {-n,--namespace} checkout",
			output:
				"Namespace:    checkout\nStatus:       Running\nContainers:\n  api:\n    State:          Running\n    Last State:     <none>\n    Restart Count:  0",
		},
	],
	fallbacks: [
		{
			program: "kubectl",
			output: "error: this simulated cluster does not know that command",
		},
	],
};

const exampleCommon = {
	why: { kind: "source", ref: "source:1" },
	source: 1,
} as const;

/** The incidents-per-service exercise: a filter before the grouping. */
export const exampleSqlCheck: Extract<CheckProps, { kind: "sql" }> = {
	...exampleCommon,
	topic: "postgres",
	kind: "sql",
	prompt:
		"How many sev 1 or sev 2 incidents has each service had? Return service and n.",
	dataset: 1,
	starter: "SELECT\nFROM incidents",
	solution:
		"SELECT service, count(*) AS n\nFROM incidents\nWHERE sev <= 2\nGROUP BY service",
	expected: {
		columns: ["service", "n"],
		rows: [
			["checkout", 2],
			["payments", 2],
			["search", 1],
		],
	},
	key: ["service"],
	pitfalls: [
		{
			query: "SELECT service, count(*) AS n\nFROM incidents\nGROUP BY service",
			hint: "WHERE runs before GROUP BY: without it every row is counted, the sev 3 ones too.",
		},
	],
	explain:
		"WHERE filters rows before they are grouped; HAVING would filter the groups after counting.",
};

/** A Deployment that never gets traffic: the probe port is not a declared containerPort. */
export const exampleManifestCheck: Extract<CheckProps, { kind: "manifest" }> = {
	...exampleCommon,
	topic: "kubernetes",
	kind: "manifest",
	prompt: "This Deployment never gets traffic. Fix the manifest.",
	starter: MANIFEST_STARTER,
	solution: MANIFEST_STARTER.replace("port: 8000", "port: 8080"),
	assertions: [
		{
			key: "valid",
			label: "Manifest is a valid apps/v1 Deployment",
			target: { kind: "Deployment", name: "checkout" },
			test: { op: "shape" },
		},
		{
			key: "selector",
			label: "selector.matchLabels matches the pod template labels",
			target: { kind: "Deployment", name: "checkout" },
			test: {
				op: "labelsMatch",
				selector: "spec.selector.matchLabels",
				labels: { path: "spec.template.metadata.labels" },
			},
		},
		{
			key: "memory-limit",
			label: "The api container sets a memory limit",
			target: { kind: "Deployment", name: "checkout" },
			test: {
				op: "quantity",
				path: "spec.template.spec.containers[name=api].resources.limits.memory",
				min: "64Mi",
			},
		},
		{
			key: "probe-port",
			label: "readinessProbe targets a declared containerPort",
			target: { kind: "Deployment", name: "checkout" },
			test: {
				op: "portResolves",
				port: "spec.template.spec.containers[name=api].readinessProbe.httpGet.port",
				ports: { path: "spec.template.spec.containers[name=api].ports" },
			},
		},
	],
	explain:
		"A readiness probe on a port the container does not listen on never succeeds, so the pod is never Ready and the Service has no endpoints.",
};

/** Find the OOMKilled pod in a simulated cluster. */
export const exampleShellCheck: Extract<CheckProps, { kind: "shell" }> = {
	...exampleCommon,
	topic: "kubernetes",
	kind: "shell",
	prompt: "One pod in checkout keeps restarting. Which pod was OOMKilled?",
	dataset: 2,
	start: ["kubectl get ns"],
	answer: { accept: ["checkout-7d9f8c6b5-9tmwz"] },
	solution: [
		"kubectl get pods -n checkout",
		"kubectl describe pods -n checkout | grep -B9 OOMKilled",
	],
	explain:
		"Exit code 137 is 128 + SIGKILL (9), which the kernel's OOM killer sends when a container passes its memory limit.",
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
		"a demand, mastery or debrief ref names another topic than its block",
	clip_bad_range: "a clip whose end is not after its start",
	clip_too_long: `a clip longer than ${CLIP_SECONDS_MAX} seconds (${STOPS_CLIP_SECONDS_MAX} for the clip of a stops playlist)`,
	duplicate_options: "two choice options that read the same",
	duplicate_items: "two order items that read the same",
	duplicate_item: "a source or card listed twice in one block",
	tolerance_too_wide:
		"a numeric tolerance over 10% of the value (0.01 when the value is 0)",
	reference_fails: "a check whose own right answer is not graded correct",
	topic_mismatch: "the Page's topic differs from the topic in the call",
	ref_unresolved:
		"a why.ref with no evidence behind it: no live demand, a source not on the page, no weak mastery (known and below 70%), a stage not of that submission, or a debrief that does not exist or has no question tagged with the topic",
	source_unknown: "a source ID that is not a study source",
	source_not_on_page:
		"a source used by a check, clip, playlist, reading, drill, diagram, card or ref that the Sources block does not list",
	source_tier:
		"a check (a playlist's included), drill, diagram or card source that is not primary, or an anecdotal clip, playlist clip or reading source",
	clip_not_fosdem:
		"a clip source (of a Clip or a playlist clip) that is not a FOSDEM talk page https://archive.fosdem.org/<year>/schedule/event/<slug>",
	clip_no_subtitles:
		"a clip of a FOSDEM talk from before 2025, when FOSDEM started publishing subtitles",
	stop_outside_clip:
		"a playlist stop whose second is not strictly inside its clip",
	stops_out_of_order:
		"playlist stops whose seconds are not strictly increasing in list order",
	stops_too_close: `two neighbouring playlist stops less than ${STOPS_GAP_MIN} seconds apart`,
	stop_gap_too_long: `more than ${STOPS_GAP_MAX} seconds of a stops clip with no stop (from the start to the first stop, between stops, or from the last stop to the end)`,
	playlist_too_long: `a playlist with more than ${PLAYLIST_SECONDS_MAX} seconds of video`,
	reading_host:
		"a reading source that is not a talk page on a reading host (https://www.infoq.com/presentations/<slug>)",
	reading_source_overused: `more than 2 readings of one source on a page, or more than ${READING_SOURCE_PAGE_CHARS} characters quoted from one source on a page, or more than ${READING_SOURCE_TOTAL_CHARS} across all pages`,
	too_many_readings: `more than ${READINGS_PER_PAGE_MAX} Reading blocks on a page`,
	card_unknown: "a deck or drill card ID that does not exist",
	card_retired: "a retired card in a deck or drill, or graded",
	already_retired:
		"study.retireCard on a card, or study.retireProbe on a probe, that is already retired",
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
	submission_unknown:
		"a demand, interview or debrief for a submission that does not exist",
	stage_unknown:
		"an interview's or debrief's stageId that is not a stage of that submission",
	linkedin_refused: "a LinkedIn source URL",
	tier_not_allowed:
		"a forum host (reddit, glassdoor, blind) with a tier other than anecdotal, or a talk page (FOSDEM, InfoQ presentations) as primary: talk transcripts are curated",
	source_in_use:
		"a tier change on a source that live cards use, or that a stored page's check, playlist check, drill or diagram (primary) or clip, playlist clip or reading (not anecdotal) needs",
	invalid_url:
		"a source URL that is not http or https, or a FOSDEM event address that is not https://archive.fosdem.org/<year>/schedule/event/<slug>",
	wrong_kind:
		"an answer of another kind than its block or part (a choice to a numeric check, a check answer to a clip or a plain playlist item, a clip answer to a stop, any answer to a diagram)",
	bad_choice:
		"a choice index that is not one of the options (of a check, or of a drill step)",
	not_a_number: "a numeric answer that is not a number in the check's unit",
	not_a_permutation:
		"an order answer that does not list every item exactly once",
	duplicate_key:
		"two items with the same key or name in one block or dataset (drill steps or rubric rules, diagram nodes or zones, playlist items, stops and checks, reading checks, manifest assertions, dataset series, sql tables or columns, a repeated primary key or expected column or key)",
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
	dataset_unknown:
		"a drill or hands-on check (sql, shell) dataset ID that is not a study dataset, or one of the wrong kind",
	series_unknown: "a drill panel series that is not a series of its dataset",
	dataset_no_logs: "a drill with log: true whose dataset has no log lines",
	dataset_in_use:
		"replacing a dataset that a stored page's drill or hands-on check (sql, shell) uses; put it under a new name",
	item_unknown:
		"an answer's item that names nothing answerable in the block (a playlist's stop, check or plain item, a reading's check), an item missing where the block needs one, or an item sent to a block that has none",
	drill_unfinished: "a drill run whose choices end before the drill does",
	drill_past_end: "a drill run with choices left after the drill ended",
	sql_row_length:
		"a sql dataset row with more or fewer values than its table has columns",
	sql_value_type:
		"a sql dataset value that does not fit its column's type, or a null in a column that is not nullable",
	sql_dataset_load_failed:
		"a sql dataset that Postgres refused to load (its message follows)",
	sql_expected_shape:
		"a sql check whose expected rows are not as long as its expected columns",
	sql_key_not_unique:
		"a sql check key that is not among the expected columns, or whose values repeat in the expected rows",
	manifest_unparsable:
		"a manifest starter or solution that is not YAML (an alias, a tag outside the core ones and a repeated key included), with its line",
	manifest_too_large: `a manifest starter or solution of more than ${MANIFEST_LINES_MAX} lines, ${MANIFEST_DOCS_MAX} documents or ${MANIFEST_DEPTH_MAX} levels of nesting`,
	manifest_path_invalid:
		'a manifest assertion path outside the grammar: key.key[0][*][name=api]["a.b/c"], at most 200 characters',
	manifest_starter_passes:
		"a manifest check whose starter already passes every assertion, so there is nothing to fix",
	shell_pattern_invalid:
		"a shell dataset match line with an empty token, a ** that is not last, or a {} with fewer than 2 options",
	shell_answer_given:
		"a shell check whose accepted answer is in its prompt or in the output of a start command",
	pitfall_duplicate:
		"a sql check pitfall that repeats the solution or another pitfall (whitespace aside)",
	pitfall_passes:
		"a sql check pitfall whose result equals the expected result, so it cannot tell a right answer from a wrong one",
	pitfall_error: "a sql check pitfall that fails to run (its message follows)",
	reference_error:
		"a sql check solution that fails to run (its message follows)",
	reference_slow: "a sql check solution that takes more than 1000 ms",
	too_many_engine_checks: `more than ${ENGINE_CHECKS_MAX} sql checks on a page`,
	engine_timeout:
		"a sql check the page write ran out of time before it could run (20 s for the whole page)",
	engine_unavailable:
		"a page with a sql check, written while the exercise engine for it is not running",
	engine_busy: "the exercise engine is busy; try again shortly",
	dataset_changed:
		"a dataset that changed while the page was being checked; send the page again",
	query_failed:
		"a query the engine refused or that raised an error (its message follows); not recorded",
	query_timeout: "a query that ran past its time limit; not recorded",
	yaml_invalid:
		"a manifest answer that is not YAML within the caps, with its line; not recorded",
	needs_server:
		"a sql answer graded where the engine is not available (the page cannot grade it by itself)",
	date_in_future:
		"a debrief whose round was held after today (in the app's time zone)",
	topic_unknown:
		"a debrief question or tag naming a topic study.setDemand has not created",
	duplicate_question:
		"the same question twice in one debrief (lower case, spaces collapsed)",
	already_tagged:
		"study.tagQuestion by an AI caller on a question that already has a topic (only the user changes a tag)",
	interview_unknown:
		"study.pickStories for a submission with no interview set (study.setInterview first)",
	story_unknown: "a story ID that is not in the story bank",
	story_unreviewed:
		"a story the user has not reviewed yet, picked for an interview or practised; a draft is never used as theirs",
	story_not_draft:
		"an AI caller editing or deleting a story that is not an unreviewed AI draft",
	draft_cap:
		"a sixth story draft by an AI caller today, or a 21st unreviewed draft in all",
	origin_note_required:
		"a story draft by an AI caller without originNote saying where its words came from",
	duplicate_competency: "a competency listed twice on one story",
	cv_item_unknown: "a CV item ID that does not exist",
	cv_item_kind:
		"a probe on a CV item that is not a bullet, experience, project, highlight or summary",
	cv_item_not_yours:
		"a CV item whose content Claude wrote and the user has not accepted (contentBy claude): not their claim",
	cv_item_unused:
		"a probe or CV evidence on a CV item no CV picks (a parked rewording or a declined draft)",
	probe_item_full: "a CV item that would have more than 5 live probes",
	duplicate_probe:
		"a probe question a live probe of the same item already asks, or one sent twice (lower case, spaces collapsed)",
	probe_cap: "the 16th probe by an AI caller today",
	point_unknown:
		"a practice tick that is not a point of its story (0 to 3, the STAR parts) or probe",
	star_cap:
		"study.star on a new entry when 2,000 are starred already (unstar some first)",
	cv_quote_mismatch:
		"a topic's CV evidence whose quote is not in the item's current text (whitespace collapsed)",
} as const satisfies Record<string, string>;

/** A refusal code: a key of `PAGE_REFUSALS`. */
export type RefusalCode = keyof typeof PAGE_REFUSALS;

/** How to write a study page: its shape, the blocks, the order of calls, the refusals and an example. */
export function pageWritingRules(): string {
	const refusals = Object.entries(PAGE_REFUSALS)
		.map(([code, text]) => `- ${code}: ${text}`)
		.join("\n");
	return `A study page is JSON of the form { "root": "page", "elements": { "page": { "type": "Page", "props": { "topic", "title" }, "children": ["<block key>", ...] }, "<block key>": block, ... } }. The tree is flat: the page lists 1 to ${PAGE_BLOCKS_MAX} blocks in order, and a block has no children and no "on". A block's key is its ID (lower case, digits and single hyphens, up to 64 characters); keep keys the same across versions, because answers and flags point at them. At most one Summary and one Sources block. Every block's topic is the page's topic. Only the study blocks below are allowed.

why says what evidence a block stands on; the app writes the chip text from it. Its ref, by kind: demand "topic:<slug>/demand" (the topic has live demand); source "source:<id>" (listed in this page's Sources); weakness "topic:<slug>/mastery" (mastery known and below 70%); interview "submission:<id>/stage:<id>"; debrief "debrief:<id>/topic:<slug>" (a question the user was asked in that debrief is tagged with the topic). A demand, weakness or debrief ref names the block's own topic.

Video comes from FOSDEM talks of 2025 or later only: find the talk page, read its subtitles with study.transcript (which returns the room, the archive talk page address and whether the video files exist), cut the span from the subtitles, and put the talk page in study.putSources as curated. A Reading quotes a passage verbatim from an InfoQ talk transcript (https://www.infoq.com/presentations/<slug>, curated). Neither a clip nor a reading may back a card or a standalone Check.

Order of calls: study.putSources (get source IDs), then study.setDemand (creates the topic), then study.putDataset for a drill (get its ID), then study.addCards (get card IDs; a card's source is primary; a drill's cards too), then study.putPage. A card is never edited: add a new one and study.retireCard with replacedBy. To change part of a page, study.patchPage with JSON Patch ops on /elements/... and expectedVersion.

${reference(pageCatalog)}

Refusals (one error lists every problem; fix them all and send again):
${refusals}

Example:
${JSON.stringify(examplePage)}

A Drill needs its dataset first: study.putDataset { name, title, kind: "series", data }, then the dataset's ID in the drill. Example data:
${JSON.stringify(exampleDataset)}

Example Drill props (source 3, dataset 1 and cards 21 and 22 created first):
${JSON.stringify(exampleDrill)}

Hands-on checks (kind sql, manifest or shell on a Check) take at most ${ENGINE_CHECKS_MAX} sql checks per page. A sql or shell check needs its dataset first: study.putDataset { name, title, kind: "sql" or "shell", data }, then the dataset's ID in the check. PromQL has no kind of its own: write it as choice checks whose options are queries.

A sql check states its expected result, a reference solution and 1 to 3 pitfalls (plausible wrong queries, each with a one-line hint about the mechanism). The save runs the solution and every pitfall on the dataset: the solution must produce the expected result and no pitfall may. Set ordered only when the prompt asks for an order; key names the columns that identify a row, so a wrong cell can be pointed at. Example sql dataset:
${JSON.stringify(exampleSqlDataset)}

Example sql Check props (dataset 1, source 1 primary):
${JSON.stringify(exampleSqlCheck)}

A manifest check gives a broken YAML starter, the fixed solution and 2 to 8 assertions (ops: shape, exists, absent, equals, oneOf, quantity, count, labelsMatch, portResolves, refResolves). The solution must pass every assertion and the starter must not. Paths: key.key[0][*][name=api]["a.b/c"]. No YAML aliases; at most ${MANIFEST_LINES_MAX} lines and ${MANIFEST_DOCS_MAX} documents. Example manifest Check props:
${JSON.stringify(exampleManifestCheck)}

A shell check is a simulated terminal over a dataset of commands and their fixed outputs (match lines with * for one token, ** for the rest, {a,b} for either; pipes into grep -i -v -A -B -C with fixed strings, head, tail and wc -l work). Only the typed answer is graded. The solution commands must all match the table, the last one's output must contain the first accepted answer, and no accepted answer may appear in the prompt or in a start command's output. Example shell dataset:
${JSON.stringify(exampleShellDataset)}

Example shell Check props (dataset 2, source 1):
${JSON.stringify(exampleShellCheck)}

Example Playlist props, one per mode (source 1 primary, source 2 a FOSDEM 2025 talk page):
${Object.values(examplePlaylists)
	.map((p) => JSON.stringify(p))
	.join("\n")}`;
}
