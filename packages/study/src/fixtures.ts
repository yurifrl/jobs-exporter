// Fixtures for tests and the seed script: two topics, sources of each tier
// (a FOSDEM talk and an InfoQ talk among them), 12 cards, and a page with a summary, a deck,
// a check of each kind and a clip; and (ST4) a drill topic with its source,
// dataset, two cards and page, and a diagram; and (ST5) a sql and a shell
// dataset with a page of a sql, a manifest and a shell check. Data only: the caller creates them in the
// order of calls the writing rules give (sources, topics, cards, page).
import {
	exampleDataset,
	exampleDrill,
	exampleManifestCheck,
	examplePage,
	examplePlaylists,
	exampleShellCheck,
	exampleShellDataset,
	exampleSqlCheck,
	exampleSqlDataset,
	type PageDocument,
	type PageElement,
	type PlaylistProps,
} from "@exporter/blocks";
import type { CardInput } from "./cards.ts";
import type { SourceInput } from "./sources.ts";

export const FIXTURE_TOPICS = [
	{ slug: "k8s-networking", title: "Kubernetes networking" },
	{ slug: "sql-indexes", title: "SQL indexes" },
] as const;

/** In this order: primary (k8s), primary (Postgres), curated FOSDEM 2025 talk, curated blog, anecdotal, curated InfoQ talk. */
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
		url: "https://archive.fosdem.org/2025/schedule/event/fosdem-2025-4146-discovering-the-magic-behind-opentelemetry-instrumentation",
		title:
			"Discovering the Magic Behind OpenTelemetry Instrumentation (FOSDEM 2025)",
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
	{
		url: "https://www.infoq.com/presentations/observability-layers",
		title: "From Dashboard Soup to Observability Lasagna (QCon London 2025)",
		tier: "curated",
	},
];

/** The FOSDEM room of the fixture video source (V1: "UD2.120 (Chavanne)"). */
export const FIXTURE_ROOM = "ud2120";
export const FIXTURE_SPEAKERS = "Israel Blancas, Jose Gomez-Selles";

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
					title: "How auto-instrumentation hooks into a running app",
					source: ids.video,
					room: FIXTURE_ROOM,
					speakers: FIXTURE_SPEAKERS,
					start: 490,
					end: 700,
					takeaway:
						"The speaker shows how an agent adds instrumentation as libraries load, so traces appear without code changes.",
				},
			},
			sources: { type: "Sources", props: { items: [ids.primary, ids.video] } },
		},
	};
}

/**
 * ST4: a playlist of each mode and a reading for the k8s-networking page,
 * from `examplePlaylists` and the example page's reading, on these source
 * IDs (the clip source a FOSDEM 2025 talk, the checks' primary, the
 * reading's an InfoQ talk).
 */
export function fixturePlaylists(ids: {
	primary: number;
	video: number;
}): Record<PlaylistProps["mode"], PageElement> {
	const topic = "k8s-networking";
	const why = { kind: "source" as const, ref: `source:${ids.video}` };
	const swap = (props: PlaylistProps): PlaylistProps =>
		JSON.parse(JSON.stringify({ ...props, topic, why }), (key, value) =>
			key === "source" ? (value === 2 ? ids.video : ids.primary) : value,
		);
	const perClip = examplePlaylists["per-clip"] as Extract<
		PlaylistProps,
		{ mode: "per-clip" }
	>;
	return {
		stops: { type: "Playlist", props: swap(examplePlaylists.stops) },
		// The item's own demand why is left out: the fixture topic may have none.
		"per-clip": {
			type: "Playlist",
			props: swap({
				...perClip,
				items: perClip.items.map(({ why: _why, ...item }) => item),
			}),
		},
		plain: { type: "Playlist", props: swap(examplePlaylists.plain) },
	};
}

export function fixtureReading(ids: { reading: number }): PageElement {
	const element = examplePage.elements["tracing-reading"];
	if (element?.type !== "Reading") throw new Error("no example reading");
	return {
		type: "Reading",
		props: {
			...element.props,
			topic: "k8s-networking",
			why: { kind: "source", ref: `source:${ids.reading}` },
			source: ids.reading,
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

/** The mock's incidents table (ST5): `exampleSqlDataset`. */
export const FIXTURE_SQL_DATASET = {
	name: "incidents",
	title: "Incidents of November",
	kind: "sql",
	data: exampleSqlDataset,
} as const;

/** The mock's bastion with the checkout pods (ST5): `exampleShellDataset`. */
export const FIXTURE_SHELL_DATASET = {
	name: "checkout-pods",
	title: "The checkout namespace, one pod restarting",
	kind: "shell",
	data: exampleShellDataset,
} as const;

/**
 * The exercise page of sql-indexes (ST5): the mock's sql check
 * ("per-service"), manifest check ("probe-fix") and shell check
 * ("oom-pod"), each citing the Postgres primary source.
 */
export function fixtureExercisePage(ids: {
	primary: number;
	sql: number;
	shell: number;
}): PageDocument {
	const topic = "sql-indexes";
	const why = { kind: "source" as const, ref: `source:${ids.primary}` };
	const common = { topic, why, source: ids.primary };
	return {
		root: "page",
		elements: {
			page: {
				type: "Page",
				props: { topic, title: "SQL by hand" },
				children: ["per-service", "probe-fix", "oom-pod", "sources"],
			},
			"per-service": {
				type: "Check",
				props: { ...exampleSqlCheck, ...common, dataset: ids.sql },
			},
			"probe-fix": {
				type: "Check",
				props: { ...exampleManifestCheck, ...common },
			},
			"oom-pod": {
				type: "Check",
				props: { ...exampleShellCheck, ...common, dataset: ids.shell },
			},
			sources: { type: "Sources", props: { items: [ids.primary] } },
		},
	};
}
