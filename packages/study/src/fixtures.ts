// Fixtures for tests and the seed script: two topics, sources of each tier
// (a YouTube video among them), 12 cards, and a page with a summary, a deck,
// a check of each kind and a clip; and (ST4) a drill topic with its source,
// dataset, two cards and page, and a diagram. Data only: the caller creates them in the
// order of calls the writing rules give (sources, topics, cards, page).
import {
	exampleDataset,
	exampleDrill,
	examplePage,
	type PageDocument,
	type PageElement,
} from "@exporter/blocks";
import type { CardInput } from "./cards.ts";
import type { SourceInput } from "./sources.ts";

export const FIXTURE_TOPICS = [
	{ slug: "k8s-networking", title: "Kubernetes networking" },
	{ slug: "sql-indexes", title: "SQL indexes" },
] as const;

/** In this order: primary (k8s), primary (Postgres), curated video, curated blog, anecdotal. */
export const FIXTURE_SOURCES: Omit<SourceInput, "readAt">[] = [
	{
		url: "https://kubernetes.io/docs/concepts/services-networking/service/",
		title: "Kubernetes docs: Service",
		tier: "primary",
	},
	{
		url: "https://www.postgresql.org/docs/current/indexes.html",
		title: "PostgreSQL docs: Indexes",
		tier: "primary",
	},
	{
		url: "https://www.youtube.com/watch?v=0Omvgd7Hg1I",
		title: "Life of a packet in Kubernetes (KubeCon talk)",
		tier: "curated",
	},
	{
		url: "https://use-the-index-luke.com/sql/anatomy",
		title: "Use the Index, Luke: anatomy of an index",
		tier: "curated",
	},
	{
		url: "https://www.reddit.com/r/kubernetes/comments/abc123/kube_proxy_modes",
		title: "r/kubernetes: kube-proxy modes",
		tier: "anecdotal",
	},
];

const K8S_CARDS: [string, string][] = [
	[
		"What does a ClusterIP Service give a set of pods?",
		"A stable virtual IP and DNS name in front of the ready pods.",
	],
	[
		"Which component programs Service routing on each node?",
		"kube-proxy (iptables or IPVS), or an eBPF data plane such as Cilium.",
	],
	[
		"Do pods talk to each other through NAT?",
		"No: every pod has its own IP and reaches any other pod without NAT.",
	],
	[
		"What answers a pod's DNS query for a Service name?",
		"CoreDNS, the cluster DNS.",
	],
	[
		"What does a headless Service (clusterIP: None) return from DNS?",
		"The pod IPs themselves, one A record per ready pod.",
	],
	[
		"What decides which pods a Service sends to?",
		"Its label selector, through the EndpointSlices it keeps.",
	],
	[
		"What is a NodePort Service?",
		"A port opened on every node that forwards to the Service.",
	],
	[
		"What does a NetworkPolicy need to take effect?",
		"A CNI plugin that enforces policies.",
	],
];

const SQL_CARDS: [string, string][] = [
	["What index type does PostgreSQL create by default?", "A B-tree."],
	[
		"When can an index-only scan skip the table?",
		"When every column needed is in the index and the visibility map says the page is all-visible.",
	],
	[
		"What is a partial index?",
		"An index over the rows that match its WHERE clause only.",
	],
	[
		"Why can a multicolumn index not serve a filter on its second column alone?",
		"B-tree entries are sorted by the first column first.",
	],
];

/** The 12 fixture cards: 8 for k8s-networking, 4 for sql-indexes. */
export function fixtureCards(sources: {
	k8s: number;
	sql: number;
}): CardInput[] {
	return [
		...K8S_CARDS.map(([front, back]) => ({
			topic: "k8s-networking",
			front,
			back,
			source: sources.k8s,
		})),
		...SQL_CARDS.map(([front, back]) => ({
			topic: "sql-indexes",
			front,
			back,
			source: sources.sql,
		})),
	];
}

/** The fixture page of k8s-networking. */
export function fixturePage(ids: {
	primary: number;
	video: number;
	cards: number[];
}): PageDocument {
	const topic = "k8s-networking";
	const why = { kind: "source" as const, ref: `source:${ids.primary}` };
	return {
		root: "page",
		elements: {
			page: {
				type: "Page",
				props: { topic, title: "Kubernetes networking" },
				children: [
					"summary",
					"cards",
					"dns",
					"mtu",
					"packet-path",
					"kube-proxy",
					"sources",
				],
			},
			summary: {
				type: "Summary",
				props: {
					topic,
					why,
					lines: [
						"Every pod has its own IP, and pods reach each other without NAT.",
						"A Service is a stable virtual IP that kube-proxy maps to ready pods.",
						"CoreDNS gives Services their names.",
					],
				},
			},
			cards: { type: "Deck", props: { topic, why, cards: ids.cards } },
			dns: {
				type: "Check",
				props: {
					topic,
					why,
					kind: "choice",
					prompt:
						"Which component answers a pod's DNS query for a Service name?",
					options: ["kube-proxy", "CoreDNS", "the kubelet", "etcd"],
					correct: 1,
					source: ids.primary,
					explain:
						"CoreDNS serves cluster DNS; kube-proxy only programs Service routing.",
				},
			},
			mtu: {
				type: "Check",
				props: {
					topic,
					why,
					kind: "numeric",
					prompt: "A probe takes 864 seconds. How many minutes is that?",
					answer: { value: 14.4, tolerance: 0.05, unit: "min" },
					source: ids.primary,
					explain: "864 / 60 = 14.4.",
				},
			},
			"packet-path": {
				type: "Check",
				props: {
					topic,
					why,
					kind: "order",
					prompt: "Put a request to a ClusterIP Service in order.",
					items: [
						"The client pod resolves the Service name with CoreDNS",
						"The pod sends to the ClusterIP",
						"iptables rules rewrite the destination to a pod IP",
						"The packet reaches a backend pod",
					],
					source: ids.primary,
					explain: "Name, virtual IP, rewrite on the sending node, delivery.",
				},
			},
			"kube-proxy": {
				type: "Clip",
				props: {
					topic,
					why: { kind: "source", ref: `source:${ids.video}` },
					title: "How kube-proxy programs iptables",
					source: ids.video,
					start: 752,
					end: 1002,
					takeaway:
						"kube-proxy turns each Service into iptables rules that pick a backend at random.",
				},
			},
			sources: { type: "Sources", props: { items: [ids.primary, ids.video] } },
		},
	};
}

// ST4: an incident drill on its own topic, its dataset and cards, and a
// diagram for the k8s-networking page.

export const FIXTURE_DRILL_TOPIC = {
	slug: "incident-response",
	title: "Incident response",
} as const;

/** The drill's primary source. */
export const FIXTURE_DRILL_SOURCE: Omit<SourceInput, "readAt"> = {
	url: "https://sre.google/sre-book/managing-incidents/",
	title: "Site Reliability Engineering, ch. 14: Managing Incidents",
	tier: "primary",
};

/** A dataset of three series, two markers and four log lines: `exampleDataset`. */
export const FIXTURE_DATASET = {
	name: "checkout-latency",
	title: "Checkout latency around the v2.41.0 deploy",
	kind: "series",
	data: exampleDataset,
} as const;

/** The drill's two cards. */
export function fixtureDrillCards(source: number): CardInput[] {
	return [
		{
			topic: FIXTURE_DRILL_TOPIC.slug,
			front:
				"At a 14.4x burn rate, what share of a 30-day error budget goes in one hour?",
			back: "2%: 14.4 × 1 hour / 720 hours.",
			source,
		},
		{
			topic: FIXTURE_DRILL_TOPIC.slug,
			front: "During an incident, what comes before finding the root cause?",
			back: "Mitigation: stop the impact first (roll back, drain, fail over), then diagnose.",
			source,
		},
	];
}

/** The incident-response page: a summary, the three-decision drill and its sources. */
export function fixtureDrillPage(ids: {
	source: number;
	dataset: number;
	cards: number[];
}): PageDocument {
	const topic = FIXTURE_DRILL_TOPIC.slug;
	const why = { kind: "source" as const, ref: `source:${ids.source}` };
	return {
		root: "page",
		elements: {
			page: {
				type: "Page",
				props: { topic, title: FIXTURE_DRILL_TOPIC.title },
				children: ["summary", "checkout", "sources"],
			},
			summary: {
				type: "Summary",
				props: {
					topic,
					why,
					lines: [
						"Mitigate first: roll back the change before you look for the root cause.",
						"Declare the incident and keep people updated.",
					],
				},
			},
			checkout: {
				type: "Drill",
				props: {
					...exampleDrill,
					topic,
					why,
					source: ids.source,
					dataset: ids.dataset,
					cards: ids.cards,
				},
			},
			sources: { type: "Sources", props: { items: [ids.source] } },
		},
	};
}

/** A Diagram block for the k8s-networking page, with zones: `examplePage`'s, on this source. */
export function fixtureDiagram(primary: number): PageElement {
	const diagram = examplePage.elements["pod-to-pod"];
	if (diagram?.type !== "Diagram")
		throw new Error("examplePage has no diagram");
	return {
		type: "Diagram",
		props: {
			...structuredClone(diagram.props),
			why: { kind: "source", ref: `source:${primary}` },
			source: primary,
		},
	};
}
