/**
 * A flow diagram's layout and structure rules (ST4). `layoutDiagram` is pure
 * and deterministic: the page check uses it to count crossings, and the web
 * uses it to draw, so what is refused is exactly what would be drawn badly.
 *
 * Layers follow the non-`back` edges (left to right in landscape, top to
 * bottom in portrait). Order inside a layer starts from the node list and
 * is improved by barycenter sweeps, so the agent steers the result by the
 * order it lists nodes in.
 *
 * The drawing is sized from its text: every text is measured by an estimate
 * of its width (no DOM, so it runs on the server), node titles and notes
 * wrap inside their boxes, which grow in height, and a wire's label gets its
 * own stretch of the gap after its source, which grows to hold it. Nothing
 * is cut. The page draws a layout at its own size (one viewBox unit is one
 * CSS pixel, never less), so no text is under 12 px: the portrait drawing
 * fits a 360 px phone's column, and the landscape one is shown only where
 * its `width` fits.
 */
import { type DiagramProps, type PageProblem, problem } from "./page.ts";

export type Orientation = "landscape" | "portrait";

/** A rectangle in the drawing's coordinates. */
type Rect = { x: number; y: number; w: number; h: number };

export type DiagramLayout = {
	/**
	 * The viewBox, sized from the content. Portrait is at most 320 wide;
	 * landscape is as wide as its columns and their labelled gaps need.
	 */
	width: number;
	height: number;
	boxes: {
		key: string;
		x: number;
		y: number;
		w: number;
		h: number;
		/** The title's lines, wrapped to the box; nothing is cut. */
		label: string[];
		note: string[];
		emphasis: boolean;
	}[];
	wires: {
		from: string;
		to: string;
		points: [number, number][];
		style: "main" | "alt";
		back: boolean;
		/** The label's box (its text centred in it), clear of every box and other text. */
		label?: Rect & { text: string; lines: string[] };
		/** A numbered marker: a circle of radius `r` centred on x, y. */
		step?: { n: number; x: number; y: number; r: number };
	}[];
	zones: {
		key: string;
		label: string;
		/** The label's lines, wrapped to the zone. */
		lines: string[];
		x: number;
		y: number;
		w: number;
		h: number;
		/** Where the label's lines are drawn, from the top left. */
		head: Rect;
	}[];
	layers: number;
	/** The most nodes in one layer, virtual ones counted. */
	widest: number;
	crossings: number;
};

export const DIAGRAM_LAYERS_MAX = 6;
/** Real nodes in one layer. */
export const DIAGRAM_LAYER_NODES_MAX = 3;
/** Nodes in one layer, virtual ones counted. */
export const DIAGRAM_LAYER_SLOTS_MAX = 4;
export const DIAGRAM_CROSSINGS_MAX = 2;
export const DIAGRAM_BACK_EDGES_MAX = 2;

/**
 * Font sizes and line heights, in px at the drawing's own size. The page
 * draws each text with these, so the layout's measures hold. Node titles
 * are semibold.
 */
export const DIAGRAM_TEXT = {
	label: { size: 13, line: 17 },
	note: { size: 12, line: 15 },
	wire: { size: 12, line: 15 },
	zone: { size: 12, line: 15 },
	step: { size: 12, line: 15 },
} as const;

/** Inside a box: side and top padding, and the space between title and note. */
export const DIAGRAM_BOX_PAD = { x: 9, y: 9, gap: 2 } as const;

/** The portrait viewBox's width: a 360 px phone's diagram column is 326 px. */
const WIDTH_PORTRAIT = 320;
/** Outer margin of the viewBox. */
const MARGIN = 12;
/** Landscape: box widths, the smallest gap between columns, and between boxes in a column. */
const BOX_MIN = 84;
const BOX_MAX_LANDSCAPE = 168;
const GAP_MIN_LANDSCAPE = 36;
const STACK_GAP = 16;
/** Portrait: the widest box, the gap between boxes in a row, and the smallest gap between rows. */
const BOX_MAX_PORTRAIT = 220;
const ROW_BOX_GAP = 12;
const GAP_MIN_PORTRAIT = 28;
const BOX_MIN_HEIGHT = 40;
/** A virtual node's thickness across the flow. */
const VIRTUAL_SIZE = 12;
/** Zone band: padding round its boxes, gap between bands, and round its label. */
const ZONE_PAD = 10;
const ZONE_GAP = 8;
const ZONE_HEAD_TOP = 6;
const ZONE_HEAD_SIDE = 10;
const ZONE_HEAD_BELOW = 6;
/** A wire label's widest text, and its padding. */
const WIRE_LABEL_MAX = 116;
const LABEL_PAD = { x: 5, y: 2 };
/** Clearance between two texts, or a text and a box. */
const CLEAR = 4;
/** How far before the next layer a labelled gap's wires bend. */
const BEND_END = 10;
/** The step marker's radius, and the space between two markers. */
const STEP_R = 11;
const STEP_SPACE = 2 * STEP_R + 3;
/** Back edges: a lane's height (landscape) or the step between lanes. */
const BACK_LANE = 14;
const BACK_LANE_STEP = 6;

const round = (value: number) => Math.round(value * 2) / 2;
const ceilHalf = (value: number) => Math.ceil(value * 2) / 2;
const floorHalf = (value: number) => Math.floor(value * 2) / 2;

/**
 * An estimate of a text's width in px, on the generous side for the
 * system-ui fonts the page uses (San Francisco, Segoe UI, Roboto), so text
 * laid out by it fits when drawn. The widths per character class were
 * checked against San Francisco at 12 and 13 px, where it is widest
 * (W 0.97 em, m 0.91 em semibold, digits 0.63 em, a hyphen 0.47 em).
 */
export function diagramTextWidth(
	text: string,
	size: number,
	bold = false,
): number {
	let em = 0;
	for (const c of text) {
		if (c === " ") em += 0.3;
		else if ("iljI.,:;'|!".includes(c)) em += 0.3;
		else if ('ft()[]{}r/"`'.includes(c)) em += 0.42;
		else if (c === "-") em += 0.5;
		else if ("mwMW@%".includes(c)) em += 1;
		else if (c >= "A" && c <= "Z") em += 0.74;
		else if (c >= "0" && c <= "9") em += 0.66;
		else if (c >= "a" && c <= "z") em += 0.6;
		else em += 0.95;
	}
	return em * size * (bold ? 1.07 : 1);
}

/**
 * A text wrapped at spaces to lines no wider than `max`; a word wider than
 * a line is broken between letters. Never cut.
 */
function wrapText(
	text: string,
	max: number,
	size: number,
	bold = false,
): string[] {
	const fits = (s: string) => diagramTextWidth(s, size, bold) <= max;
	const lines: string[] = [];
	let line = "";
	for (const word of text.split(/\s+/).filter(Boolean)) {
		const joined = line ? `${line} ${word}` : word;
		if (fits(joined)) {
			line = joined;
			continue;
		}
		if (line) lines.push(line);
		line = "";
		let rest = word;
		while (!fits(rest)) {
			let cut = 1;
			while (cut < rest.length && fits(rest.slice(0, cut + 1))) cut++;
			lines.push(rest.slice(0, cut));
			rest = rest.slice(cut);
		}
		line = rest;
	}
	if (line) lines.push(line);
	return lines;
}

const widest = (lines: string[], size: number, bold = false) =>
	Math.max(0, ...lines.map((l) => diagramTextWidth(l, size, bold)));

type Node = DiagramProps["nodes"][number];
type Edge = DiagramProps["edges"][number];

/** The graph checks: what is wrong with it, and whether a layout is possible. */
type Soundness = {
	problems: PageProblem[];
	sound: boolean;
};

function checkGraph(at: string, props: DiagramProps): Soundness {
	const problems: PageProblem[] = [];
	let sound = true;
	const fail = (
		code: Parameters<typeof problem>[0],
		path: string,
		text: string,
	) => {
		problems.push(problem(code, path, text));
		sound = false;
	};
	const index = new Map<string, number>();
	for (const [i, node] of props.nodes.entries()) {
		if (index.has(node.key))
			fail(
				"duplicate_key",
				`${at}/nodes/${i}/key`,
				`node ${node.key} is listed twice`,
			);
		else index.set(node.key, i);
	}
	const zoneIndex = new Map<string, number>();
	for (const [i, zone] of (props.zones ?? []).entries()) {
		if (zoneIndex.has(zone.key))
			fail(
				"duplicate_key",
				`${at}/zones/${i}/key`,
				`zone ${zone.key} is listed twice`,
			);
		else zoneIndex.set(zone.key, i);
	}
	const seen = new Set<string>();
	const used = new Set<string>();
	const live: number[] = [];
	for (const [i, edge] of props.edges.entries()) {
		used.add(edge.from);
		used.add(edge.to);
		let usable = true;
		for (const side of ["from", "to"] as const) {
			if (!index.has(edge[side])) {
				fail(
					"diagram_edge_unknown",
					`${at}/edges/${i}/${side}`,
					`${edge[side]} is not a node of the diagram`,
				);
				usable = false;
			}
		}
		if (edge.from === edge.to) {
			fail(
				"diagram_self_edge",
				`${at}/edges/${i}`,
				`${edge.from} points at itself`,
			);
			usable = false;
		}
		const pair = `${edge.from}\n${edge.to}`;
		if (seen.has(pair)) {
			fail(
				"duplicate_item",
				`${at}/edges/${i}`,
				`the edge ${edge.from} → ${edge.to} is listed twice`,
			);
			usable = false;
		}
		seen.add(pair);
		if (usable && !edge.back) live.push(i);
	}
	for (const [i, node] of props.nodes.entries()) {
		if (!used.has(node.key))
			problems.push(
				problem(
					"diagram_orphan",
					`${at}/nodes/${i}/key`,
					`${node.key} has no edge`,
				),
			);
	}
	const zoned = (props.zones ?? []).length > 0;
	let zonesValid = zoneIndex.size === (props.zones ?? []).length;
	for (const [i, node] of props.nodes.entries()) {
		if (zoned && (node.zone === undefined || !zoneIndex.has(node.zone))) {
			zonesValid = false;
			fail(
				"diagram_zone",
				`${at}/nodes/${i}/zone`,
				node.zone === undefined
					? `${node.key} has no zone, and the diagram has zones`
					: `${node.key} is in ${node.zone}, which is not a zone of the diagram`,
			);
		} else if (!zoned && node.zone !== undefined) {
			fail(
				"diagram_zone",
				`${at}/nodes/${i}/zone`,
				`${node.key} names a zone, and the diagram has none`,
			);
		}
	}
	if (zoned && zonesValid) {
		const zoneOf = (key: string): number =>
			zoneIndex.get(props.nodes[index.get(key) as number]?.zone ?? "") ?? 0;
		for (const i of live) {
			const edge = props.edges[i] as Edge;
			if (zoneOf(edge.from) > zoneOf(edge.to))
				fail(
					"diagram_zone_order",
					`${at}/edges/${i}`,
					`${edge.from} → ${edge.to} runs from a later zone back to an earlier one`,
				);
		}
	}
	if (topoOrder(props, index, live) === undefined)
		fail(
			"diagram_cycle",
			`${at}/edges`,
			"the edges that are not back edges form a cycle; mark the returning edge back: true",
		);
	return { problems, sound };
}

/** Kahn's algorithm over the live edges; `undefined` when there is a cycle. */
function topoOrder(
	props: DiagramProps,
	index: Map<string, number>,
	live: number[],
): number[] | undefined {
	const count = props.nodes.length;
	const indegree = new Array<number>(count).fill(0);
	const next: number[][] = props.nodes.map(() => []);
	for (const i of live) {
		const edge = props.edges[i] as Edge;
		const from = index.get(edge.from) as number;
		const to = index.get(edge.to) as number;
		next[from]?.push(to);
		indegree[to] = (indegree[to] ?? 0) + 1;
	}
	const queue: number[] = [];
	for (let n = 0; n < count; n++) if (indegree[n] === 0) queue.push(n);
	const order: number[] = [];
	for (let head = 0; head < queue.length; head++) {
		const n = queue[head] as number;
		order.push(n);
		for (const m of next[n] ?? []) {
			indegree[m] = (indegree[m] ?? 0) - 1;
			if (indegree[m] === 0) queue.push(m);
		}
	}
	return order.length === count ? order : undefined;
}

/** An item of a layer: a real node, or a virtual node of a long edge. */
type Item = { layer: number; node: number; edge: number };

type Plan = {
	layers: number;
	/** The layer of each node. */
	nodeLayer: number[];
	items: Item[];
	/** Item ids by layer, in their final order. */
	order: number[][];
	/** For each non-back edge: the chain of items, source to target. */
	chains: Map<number, number[]>;
	crossings: number;
	/** Pairs of edge indices that cross. */
	crossing: [number, number][];
	/** [first, last] layer of each zone that has nodes, by zone index. */
	zoneRange: Map<number, [number, number]>;
};

/** Layers, virtual nodes and order. Call it only on a sound graph. */
function plan(props: DiagramProps): Plan {
	const index = new Map<string, number>();
	for (const [i, node] of props.nodes.entries()) index.set(node.key, i);
	const live: number[] = [];
	for (const [i, edge] of props.edges.entries()) if (!edge.back) live.push(i);
	const topo = topoOrder(props, index, live);
	if (topo === undefined) throw new Error("the diagram has a cycle");
	const preds: number[][] = props.nodes.map(() => []);
	for (const i of live) {
		const edge = props.edges[i] as Edge;
		preds[index.get(edge.to) as number]?.push(index.get(edge.from) as number);
	}

	const zones = props.zones ?? [];
	const zoneKeys = zones.map((zone) => zone.key);
	const groups: number[][] = zones.length
		? zoneKeys.map((key) => topo.filter((n) => props.nodes[n]?.zone === key))
		: [topo];
	const nodeLayer = new Array<number>(props.nodes.length).fill(0);
	const zoneRange = new Map<number, [number, number]>();
	let start = 0;
	for (const [z, group] of groups.entries()) {
		let last = start - 1;
		for (const n of group) {
			let layer = start;
			for (const p of preds[n] ?? [])
				layer = Math.max(layer, (nodeLayer[p] ?? 0) + 1);
			nodeLayer[n] = layer;
			last = Math.max(last, layer);
		}
		if (group.length > 0) {
			zoneRange.set(z, [start, last]);
			start = last + 1;
		}
	}
	const layers = Math.max(...nodeLayer) + 1;

	const items: Item[] = props.nodes.map((_, n) => ({
		layer: nodeLayer[n] as number,
		node: n,
		edge: -1,
	}));
	const chains = new Map<number, number[]>();
	for (const i of live) {
		const edge = props.edges[i] as Edge;
		const from = index.get(edge.from) as number;
		const to = index.get(edge.to) as number;
		const chain = [from];
		for (
			let l = (nodeLayer[from] as number) + 1;
			l < (nodeLayer[to] as number);
			l++
		) {
			items.push({ layer: l, node: from, edge: i });
			chain.push(items.length - 1);
		}
		chain.push(to);
		chains.set(i, chain);
	}

	// Start from the list order: real nodes, then virtual nodes after them
	// by source and edge.
	const order: number[][] = Array.from({ length: layers }, () => []);
	for (let id = 0; id < items.length; id++) {
		const item = items[id] as Item;
		order[item.layer]?.push(id);
	}
	const rank = (id: number): number => {
		const item = items[id] as Item;
		return item.edge < 0
			? id
			: props.nodes.length + item.node * 1000 + item.edge;
	};
	for (const layer of order) layer.sort((a, b) => rank(a) - rank(b));

	const segments: { upper: number; lower: number; edge: number }[] = [];
	const above: number[][] = items.map(() => []);
	const below: number[][] = items.map(() => []);
	for (const [edge, chain] of chains) {
		for (let k = 0; k + 1 < chain.length; k++) {
			const upper = chain[k] as number;
			const lower = chain[k + 1] as number;
			segments.push({ upper, lower, edge });
			below[upper]?.push(lower);
			above[lower]?.push(upper);
		}
	}

	const position = (rows: number[][]): number[] => {
		const pos = new Array<number>(items.length).fill(0);
		for (const row of rows) for (const [p, id] of row.entries()) pos[id] = p;
		return pos;
	};
	const cross = (rows: number[][], collect?: [number, number][]): number => {
		const pos = position(rows);
		let total = 0;
		for (let a = 0; a < segments.length; a++) {
			const s = segments[a] as (typeof segments)[number];
			for (let b = a + 1; b < segments.length; b++) {
				const t = segments[b] as (typeof segments)[number];
				if ((items[s.upper] as Item).layer !== (items[t.upper] as Item).layer)
					continue;
				const du = (pos[s.upper] as number) - (pos[t.upper] as number);
				const dl = (pos[s.lower] as number) - (pos[t.lower] as number);
				if (du * dl < 0) {
					total++;
					if (s.edge !== t.edge) collect?.push([s.edge, t.edge]);
				}
			}
		}
		return total;
	};

	let best = order.map((row) => [...row]);
	let bestCount = cross(best);
	const sweep = (down: boolean) => {
		const layersInOrder = [...order.keys()];
		if (!down) layersInOrder.reverse();
		for (const l of layersInOrder.slice(1)) {
			const row = order[l] as number[];
			const pos = position(order);
			const neighbours = down ? above : below;
			const key = (id: number): number => {
				const near = neighbours[id] ?? [];
				return near.length === 0
					? (pos[id] as number)
					: near.reduce((sum, n) => sum + (pos[n] as number), 0) / near.length;
			};
			const before = new Map(row.map((id) => [id, pos[id] as number]));
			row.sort(
				(a, b) =>
					key(a) - key(b) ||
					(before.get(a) as number) - (before.get(b) as number),
			);
		}
		const count = cross(order);
		if (count < bestCount) {
			bestCount = count;
			best = order.map((r) => [...r]);
		}
	};
	for (const down of [true, false, true, false]) sweep(down);

	const crossing: [number, number][] = [];
	cross(best, crossing);
	return {
		layers,
		nodeLayer,
		items,
		order: best,
		chains,
		crossings: bestCount,
		crossing,
		zoneRange,
	};
}

/** A placed item. `a` runs along the flow, `b` across it. */
type Placed = { a0: number; sa: number; b0: number; sb: number };

/** A wire label being placed: its lines and size, and where it wants to sit across the flow. */
type Pending = {
	edge: number;
	lines: string[];
	w: number;
	h: number;
	/** The wanted centre across the flow (landscape), or the left edge (portrait). */
	b: number;
	/** Portrait: offset of its shelf from the start of the label region. */
	shelf: number;
};

/** What a gap between two layers holds: markers, labels, and the room they take. */
type Gap = {
	markers: { edge: number; b: number; slot: number }[];
	labels: Pending[];
	/** Offsets from the gap's start: the first marker's room, the labels' region, the bend. */
	lead: number;
	region: number;
	bend: number;
	size: number;
};

/**
 * Lays a sound diagram out. Pure and deterministic. Call it only on props
 * that pass `diagramRules`' graph checks (known edges, no cycle among the
 * edges that are not back); it throws on a cycle.
 */
export function layoutDiagram(
	props: DiagramProps,
	orientation: Orientation,
): DiagramLayout {
	const p = plan(props);
	const landscape = orientation === "landscape";
	const zones = props.zones ?? [];
	const zoned = zones.length > 0;
	const backIdx = props.edges.flatMap((edge, i) => (edge.back ? [i] : []));
	const index = new Map(props.nodes.map((node, i) => [node.key, i]));
	const T = DIAGRAM_TEXT;
	const isReal = (id: number) => (p.items[id] as Item).edge < 0;
	const layerOf = (id: number) => (p.items[id] as Item).layer;
	const nodeOf = (id: number) =>
		props.nodes[(p.items[id] as Item).node] as Node;

	// Portrait keeps a strip on the right for back-edge lanes (wide enough
	// for a step marker centred on a lane when one has a marker).
	const backStep = backIdx.some((i) => props.edges[i]?.step !== undefined);
	const laneFirst = backStep ? CLEAR + STEP_R : 6;
	const backStrip =
		!landscape && backIdx.length > 0
			? laneFirst +
				BACK_LANE_STEP * (backIdx.length - 1) +
				(backStep ? STEP_R : 2)
			: 0;
	const contentRight = WIDTH_PORTRAIT - MARGIN - backStrip;
	const contentW = contentRight - MARGIN;
	const laneX = (lane: number) =>
		contentRight + laneFirst + BACK_LANE_STEP * lane;

	// Box widths by layer: landscape from the text, portrait from the row.
	const prefer = (node: Node) =>
		Math.max(
			diagramTextWidth(node.label, T.label.size, true),
			node.note ? diagramTextWidth(node.note, T.note.size) : 0,
		) +
		2 * DIAGRAM_BOX_PAD.x;
	const layerW = p.order.map((row) => {
		const real = row.filter(isReal);
		if (landscape)
			return ceilHalf(
				Math.min(
					BOX_MAX_LANDSCAPE,
					Math.max(BOX_MIN, ...real.map((id) => prefer(nodeOf(id)))),
				),
			);
		const room =
			(contentW -
				(row.length - 1) * ROW_BOX_GAP -
				(row.length - real.length) * VIRTUAL_SIZE) /
			real.length;
		return floorHalf(Math.min(BOX_MAX_PORTRAIT, room));
	});

	// Each box's lines and height.
	const text = new Map<
		number,
		{ label: string[]; note: string[]; w: number; h: number }
	>();
	for (const [id, item] of p.items.entries()) {
		if (item.edge >= 0) continue;
		const node = nodeOf(id);
		const w = layerW[item.layer] as number;
		const inner = w - 2 * DIAGRAM_BOX_PAD.x;
		const label = wrapText(node.label, inner, T.label.size, true);
		const note = node.note ? wrapText(node.note, inner, T.note.size) : [];
		const h = ceilHalf(
			Math.max(
				BOX_MIN_HEIGHT,
				2 * DIAGRAM_BOX_PAD.y +
					label.length * T.label.line +
					(note.length ? DIAGRAM_BOX_PAD.gap + note.length * T.note.line : 0),
			),
		);
		text.set(id, { label, note, w, h });
	}
	const sizeA = (id: number): number =>
		landscape
			? (layerW[layerOf(id)] as number)
			: (text.get(id)?.h ?? VIRTUAL_SIZE);
	const sizeB = (id: number): number =>
		landscape
			? (text.get(id)?.h ?? VIRTUAL_SIZE)
			: isReal(id)
				? (layerW[layerOf(id)] as number)
				: VIRTUAL_SIZE;

	// Across the flow: landscape columns are centred on one another (and
	// moved into place once the labels are known); portrait rows are centred
	// in the content width.
	const between = landscape ? STACK_GAP : ROW_BOX_GAP;
	const rowSpan = (row: number[]) =>
		row.reduce((sum, id) => sum + sizeB(id), 0) + (row.length - 1) * between;
	const crossSpan = Math.max(...p.order.map(rowSpan));
	const placed = new Map<number, Placed>();
	for (const row of p.order) {
		let b = landscape
			? (crossSpan - rowSpan(row)) / 2
			: MARGIN + (contentW - rowSpan(row)) / 2;
		for (const id of row) {
			placed.set(id, { a0: 0, sa: sizeA(id), b0: b, sb: sizeB(id) });
			b += sizeB(id) + between;
		}
	}
	const at = (id: number) => placed.get(id) as Placed;
	const centreB = (id: number) => at(id).b0 + at(id).sb / 2;

	// Ports: wires on one side of a box are spread evenly, ordered by where they go.
	type Wire = { edge: number; chain: number[] };
	const wires: Wire[] = [...p.chains].map(([edge, chain]) => ({ edge, chain }));
	const outPort = new Map<number, number>();
	const inPort = new Map<number, number>();
	const spread = (
		map: Map<number, number>,
		node: number,
		list: { edge: number; other: number }[],
	) => {
		list.sort((x, y) => centreB(x.other) - centreB(y.other) || x.edge - y.edge);
		const box = at(node);
		for (const [i, entry] of list.entries())
			map.set(entry.edge, box.b0 + (box.sb * (i + 1)) / (list.length + 1));
	};
	for (let n = 0; n < props.nodes.length; n++) {
		spread(
			outPort,
			n,
			wires
				.filter((w) => w.chain[0] === n)
				.map((w) => ({ edge: w.edge, other: w.chain[1] as number })),
		);
		spread(
			inPort,
			n,
			wires
				.filter((w) => w.chain[w.chain.length - 1] === n)
				.map((w) => ({
					edge: w.edge,
					other: w.chain[w.chain.length - 2] as number,
				})),
		);
	}

	const wrapLabel = (edge: number, max: number) => {
		const lines = wrapText(
			(props.edges[edge] as Edge).label ?? "",
			max,
			T.wire.size,
		);
		return {
			lines,
			w: ceilHalf(widest(lines, T.wire.size) + 2 * LABEL_PAD.x),
			h: lines.length * T.wire.line + 2 * LABEL_PAD.y,
		};
	};
	const labelMax = landscape
		? WIRE_LABEL_MAX
		: Math.min(WIRE_LABEL_MAX, contentW - 2 * LABEL_PAD.x);

	// What each gap holds: the markers and labels of the wires that leave
	// its layer, and in portrait the labels of back edges, beside their lane
	// in the gap above their source.
	const gaps: Gap[] = Array.from({ length: Math.max(0, p.layers - 1) }, () => ({
		markers: [],
		labels: [],
		lead: 0,
		region: 0,
		bend: 0,
		size: 0,
	}));
	for (const { edge, chain } of wires) {
		const gap = gaps[layerOf(chain[0] as number)] as Gap;
		const e = props.edges[edge] as Edge;
		const b = outPort.get(edge) as number;
		if (e.step !== undefined) gap.markers.push({ edge, b, slot: 0 });
		if (e.label) {
			const size = wrapLabel(edge, labelMax);
			gap.labels.push({
				edge,
				...size,
				b: landscape
					? b
					: Math.min(Math.max(b - size.w / 2, MARGIN), contentRight - size.w),
				shelf: 0,
			});
		}
	}
	if (!landscape)
		for (const [lane, i] of backIdx.entries()) {
			const e = props.edges[i] as Edge;
			if (!e.label) continue;
			const from = p.nodeLayer[index.get(e.from) as number] as number;
			const gap = gaps[from - 1];
			if (!gap) continue;
			const size = wrapLabel(i, labelMax);
			gap.labels.push({
				edge: i,
				...size,
				b: Math.max(MARGIN, laneX(lane) - CLEAR - size.w),
				shelf: 0,
			});
		}

	for (const [g, gap] of gaps.entries()) {
		// Markers close together across the flow take turns along it.
		gap.markers.sort((x, y) => x.b - y.b || x.edge - y.edge);
		const last: number[] = [];
		for (const marker of gap.markers) {
			let slot = last.findIndex((b) => marker.b - b >= STEP_SPACE);
			if (slot < 0) slot = last.length;
			last[slot] = marker.b;
			marker.slot = slot;
		}
		const boundary =
			landscape && zoned && p.zoneRange.size > 0 && closesZone(p, g);
		const edgeRoom = boundary ? ZONE_PAD + CLEAR : CLEAR;
		gap.lead = edgeRoom;
		gap.region =
			edgeRoom + last.length * STEP_SPACE + (last.length ? CLEAR : 0);
		let extent = 0;
		if (landscape) {
			extent = Math.max(0, ...gap.labels.map((l) => l.w));
		} else {
			// Shelves: a label goes on the first shelf where it does not
			// touch another one across the flow.
			gap.labels.sort((x, y) => x.b - y.b || x.edge - y.edge);
			const shelves: { spans: [number, number][]; h: number }[] = [];
			const offsets: number[] = [];
			for (const label of gap.labels) {
				const span: [number, number] = [label.b, label.b + label.w];
				let s = shelves.findIndex((shelf) =>
					shelf.spans.every(
						([x0, x1]) => span[1] + CLEAR <= x0 || x1 + CLEAR <= span[0],
					),
				);
				if (s < 0) {
					s = shelves.length;
					shelves.push({ spans: [], h: 0 });
				}
				const shelf = shelves[s] as (typeof shelves)[number];
				shelf.spans.push(span);
				shelf.h = Math.max(shelf.h, label.h);
				label.shelf = s;
			}
			let offset = 0;
			for (const shelf of shelves) {
				offsets.push(offset);
				offset += shelf.h + CLEAR;
			}
			for (const label of gap.labels)
				label.shelf = offsets[label.shelf] as number;
			extent = Math.max(0, offset - CLEAR);
		}
		const busy = gap.labels.length + gap.markers.length > 0;
		const tail = (boundary ? ZONE_PAD + CLEAR : 0) + BEND_END;
		const min = landscape ? GAP_MIN_LANDSCAPE : GAP_MIN_PORTRAIT;
		gap.size = ceilHalf(
			Math.max(min, busy ? gap.region + extent + CLEAR + tail : 0),
		);
		gap.bend = busy ? gap.size - tail : gap.size / 2;
	}

	// Zone labels, wrapped to their zone: landscape bands are as wide as
	// their columns, portrait bands as wide as the content.
	const zoneLines = new Map<number, string[]>();
	const zoneHeadH = (lines: string[]) =>
		ZONE_HEAD_TOP + lines.length * T.zone.line + ZONE_HEAD_BELOW;

	// Along the flow: where each layer and gap starts.
	const aStart: number[] = [];
	const gapStart: number[] = [];
	const zoneBand = new Map<number, { a0: number; a1: number }>();
	let headH = 0;
	let cursor: number;
	if (landscape) {
		cursor = MARGIN + (zoned ? ZONE_PAD : 0);
		for (let l = 0; l < p.layers; l++) {
			aStart.push(cursor);
			cursor += layerW[l] as number;
			if (l + 1 < p.layers) {
				gapStart.push(cursor);
				cursor += (gaps[l] as Gap).size;
			}
		}
		for (const [z, [first, last]] of zoned ? p.zoneRange : []) {
			const band = {
				a0: (aStart[first] as number) - ZONE_PAD,
				a1: (aStart[last] as number) + (layerW[last] as number) + ZONE_PAD,
			};
			zoneBand.set(z, band);
			const lines = wrapText(
				(zones[z] as { label: string }).label,
				band.a1 - band.a0 - 2 * ZONE_HEAD_SIDE,
				T.zone.size,
			);
			zoneLines.set(z, lines);
			headH = Math.max(headH, zoneHeadH(lines));
		}
		cursor += (zoned ? ZONE_PAD : 0) + MARGIN;
	} else {
		const headOf = (z: number) => {
			const lines = wrapText(
				(zones[z] as { label: string }).label,
				contentW + ZONE_PAD - 2 * ZONE_HEAD_SIDE,
				T.zone.size,
			);
			zoneLines.set(z, lines);
			return zoneHeadH(lines);
		};
		const opens = new Map<number, number>();
		const closes = new Map<number, number>();
		for (const [z, [first, last]] of p.zoneRange) {
			opens.set(first, z);
			closes.set(last, z);
		}
		cursor = MARGIN;
		for (let l = 0; l < p.layers; l++) {
			const z = opens.get(l);
			if (zoned && z !== undefined) {
				zoneBand.set(z, { a0: cursor, a1: 0 });
				cursor += headOf(z);
			}
			aStart.push(cursor);
			cursor += Math.max(...(p.order[l] as number[]).map(sizeA));
			if (l + 1 < p.layers) {
				gapStart.push(cursor);
				cursor += (gaps[l] as Gap).size;
			}
			const closing = closes.get(l);
			if (zoned && closing !== undefined) {
				if (l + 1 === p.layers) cursor += ZONE_PAD;
				(zoneBand.get(closing) as { a1: number }).a1 = cursor;
				if (l + 1 < p.layers) cursor += ZONE_GAP;
			}
		}
		cursor += MARGIN;
	}
	for (const [id, pl] of placed) {
		const l = layerOf(id);
		const extent = landscape
			? (layerW[l] as number)
			: Math.max(...(p.order[l] as number[]).map(sizeA));
		pl.a0 = (aStart[l] as number) + (extent - pl.sa) / 2;
	}

	// Landscape labels: in the gap's label region, pushed apart across the flow.
	const labelRect = new Map<number, Rect & { lines: string[] }>();
	for (const [g, gap] of gaps.entries()) {
		const start = (gapStart[g] as number) + gap.region;
		if (landscape) {
			const regionW = Math.max(0, ...gap.labels.map((l) => l.w));
			const ordered = [...gap.labels].sort(
				(x, y) => x.b - y.b || x.edge - y.edge,
			);
			let floor = -Infinity;
			for (const label of ordered) {
				const top = Math.max(label.b - label.h / 2, floor);
				floor = top + label.h + CLEAR;
				labelRect.set(label.edge, {
					x: start + (regionW - label.w) / 2,
					y: top,
					w: label.w,
					h: label.h,
					lines: label.lines,
				});
			}
		} else {
			for (const label of gap.labels)
				labelRect.set(label.edge, {
					x: label.b,
					y: start + label.shelf,
					w: label.w,
					h: label.h,
					lines: label.lines,
				});
		}
	}

	// Landscape: back-edge lanes above the drawing (a labelled lane is as
	// tall as its label, a lane with a marker as tall as the marker), then
	// the zone heads, then the content, moved down to sit below them.
	const laneH = backIdx.map((i) => {
		const e = props.edges[i] as Edge;
		return Math.max(
			BACK_LANE,
			e.label ? wrapLabel(i, WIRE_LABEL_MAX).h + CLEAR : 0,
			e.step !== undefined ? 2 * STEP_R + CLEAR : 0,
		);
	});
	const backBand =
		landscape && backIdx.length > 0
			? laneH.reduce((s, h) => s + h, 0) + CLEAR
			: 0;
	const laneY = (lane: number) =>
		MARGIN +
		laneH.slice(0, lane).reduce((s, h) => s + h, 0) +
		(laneH[lane] as number) / 2;
	let contentTop = 0;
	let contentBottom = 0;
	if (landscape) {
		const tops: number[] = [];
		const bottoms: number[] = [];
		for (const pl of placed.values()) {
			tops.push(pl.b0);
			bottoms.push(pl.b0 + pl.sb);
		}
		for (const r of labelRect.values()) {
			tops.push(r.y);
			bottoms.push(r.y + r.h);
		}
		for (const gap of gaps)
			for (const m of gap.markers) {
				tops.push(m.b - STEP_R);
				bottoms.push(m.b + STEP_R);
			}
		const minB = Math.min(...tops);
		const shift = MARGIN + backBand + (zoned ? headH : 0) - minB;
		for (const pl of placed.values()) pl.b0 += shift;
		for (const map of [outPort, inPort])
			for (const [k, v] of map) map.set(k, v + shift);
		for (const r of labelRect.values()) r.y += shift;
		for (const gap of gaps) for (const m of gap.markers) m.b += shift;
		contentTop = MARGIN + backBand;
		contentBottom = Math.max(...bottoms) + shift;
	}

	const pt = (a: number, b: number): [number, number] =>
		landscape ? [round(a), round(b)] : [round(b), round(a)];
	const rectOf = (a0: number, b0: number, sa: number, sb: number): Rect =>
		landscape
			? { x: round(a0), y: round(b0), w: round(sa), h: round(sb) }
			: { x: round(b0), y: round(a0), w: round(sb), h: round(sa) };

	// Back edges leave a box on its back side (top in landscape, right in portrait).
	const backPort = new Map<string, number>();
	for (let n = 0; n < props.nodes.length; n++) {
		const mine = backIdx.filter((i) => {
			const edge = props.edges[i] as Edge;
			return index.get(edge.from) === n || index.get(edge.to) === n;
		});
		for (const [k, i] of mine.entries()) {
			const box = at(n);
			backPort.set(
				`${n}:${i}`,
				box.a0 + (box.sa * (k + 1)) / (mine.length + 1),
			);
		}
	}

	const outWires: DiagramLayout["wires"] = [];
	for (const [i, edge] of props.edges.entries()) {
		const style = edge.style ?? "main";
		let pts: [number, number][];
		const wire: DiagramLayout["wires"][number] = {
			from: edge.from,
			to: edge.to,
			points: [],
			style,
			back: edge.back === true,
		};
		if (edge.back) {
			const from = index.get(edge.from) as number;
			const to = index.get(edge.to) as number;
			const lane = backIdx.indexOf(i);
			const sideOf = (n: number) =>
				landscape ? at(n).b0 : at(n).b0 + at(n).sb;
			const laneAt = landscape ? laneY(lane) : laneX(lane);
			const a1 = backPort.get(`${from}:${i}`) as number;
			const a2 = backPort.get(`${to}:${i}`) as number;
			pts = [
				pt(a1, sideOf(from)),
				pt(a1, laneAt),
				pt(a2, laneAt),
				pt(a2, sideOf(to)),
			];
			// The marker sits on the lane just after it leaves the source.
			const markerA = a1 - STEP_R - CLEAR;
			if (edge.step !== undefined) {
				const [x, y] = pt(markerA, laneAt);
				wire.step = { n: edge.step, x, y, r: STEP_R };
			}
			if (edge.label && landscape) {
				const size = wrapLabel(i, WIRE_LABEL_MAX);
				const end = edge.step !== undefined ? markerA - STEP_R - CLEAR : a1;
				const centre = (a2 + end) / 2;
				const x = Math.max(MARGIN, Math.min(centre - size.w / 2, end - size.w));
				labelRect.set(i, {
					x,
					y: laneAt - size.h / 2,
					w: size.w,
					h: size.h,
					lines: size.lines,
				});
			}
		} else {
			const chain = p.chains.get(i) as number[];
			const first = at(chain[0] as number);
			let bOut = outPort.get(i) as number;
			pts = [pt(first.a0 + first.sa, bOut)];
			for (let k = 0; k + 1 < chain.length; k++) {
				const next = at(chain[k + 1] as number);
				const last = k + 2 === chain.length;
				const bIn = last
					? (inPort.get(i) as number)
					: centreB(chain[k + 1] as number);
				const g = layerOf(chain[k] as number);
				const bend = (gapStart[g] as number) + (gaps[g] as Gap).bend;
				pts.push(pt(bend, bOut), pt(bend, bIn), pt(next.a0, bIn));
				if (!last) {
					pts.push(pt(next.a0 + next.sa, bIn));
					bOut = bIn;
				}
			}
			const g = layerOf(chain[0] as number);
			const marker = (gaps[g] as Gap).markers.find((m) => m.edge === i);
			if (marker && edge.step !== undefined) {
				const [x, y] = pt(
					(gapStart[g] as number) +
						(gaps[g] as Gap).lead +
						STEP_R +
						marker.slot * STEP_SPACE,
					marker.b,
				);
				wire.step = { n: edge.step, x, y, r: STEP_R };
			}
		}
		wire.points = simplify(pts);
		const rect = labelRect.get(i);
		if (rect && edge.label) {
			wire.label = {
				text: edge.label,
				lines: rect.lines,
				x: round(rect.x),
				y: round(rect.y),
				w: round(rect.w),
				h: round(rect.h),
			};
		}
		outWires.push(wire);
	}

	const boxes: DiagramLayout["boxes"] = [];
	for (const [id, t] of text) {
		const node = nodeOf(id);
		const pl = at(id);
		const r = rectOf(pl.a0, pl.b0, pl.sa, pl.sb);
		boxes.push({
			key: node.key,
			...r,
			label: t.label,
			note: t.note,
			emphasis: node.emphasis === true,
		});
	}

	const zoneRects: DiagramLayout["zones"] = [];
	const height = landscape
		? contentBottom + (zoned ? ZONE_PAD : 0) + MARGIN
		: cursor;
	for (const [z, band] of [...zoneBand].sort((x, y) => x[0] - y[0])) {
		const zone = zones[z] as NonNullable<DiagramProps["zones"]>[number];
		const lines = zoneLines.get(z) ?? [];
		const r = landscape
			? {
					x: band.a0,
					y: contentTop,
					w: band.a1 - band.a0,
					h: contentBottom + ZONE_PAD - contentTop,
				}
			: {
					x: MARGIN - ZONE_PAD / 2,
					y: band.a0,
					w: contentW + ZONE_PAD,
					h: band.a1 - band.a0,
				};
		zoneRects.push({
			key: zone.key,
			label: zone.label,
			lines,
			x: round(r.x),
			y: round(r.y),
			w: round(r.w),
			h: round(r.h),
			head: {
				x: round(r.x + ZONE_HEAD_SIDE),
				y: round(r.y + ZONE_HEAD_TOP),
				w: ceilHalf(widest(lines, T.zone.size)),
				h: lines.length * T.zone.line,
			},
		});
	}

	return {
		width: round(landscape ? cursor : WIDTH_PORTRAIT),
		height: ceilHalf(height),
		boxes,
		wires: outWires,
		zones: zoneRects,
		layers: p.layers,
		widest: Math.max(...p.order.map((row) => row.length)),
		crossings: p.crossings,
	};
}

/** Whether layer `l` is the last of a zone that another zone follows. */
function closesZone(p: Plan, l: number): boolean {
	for (const [, [, last]] of p.zoneRange)
		if (last === l) return l + 1 < p.layers;
	return false;
}

/** Drops repeated points and points in the middle of a straight run. */
function simplify(points: [number, number][]): [number, number][] {
	const out: [number, number][] = [];
	for (const point of points) {
		const last = out[out.length - 1];
		if (last && last[0] === point[0] && last[1] === point[1]) continue;
		out.push(point);
	}
	const result: [number, number][] = [];
	for (const [i, point] of out.entries()) {
		const before = result[result.length - 1];
		const after = out[i + 1];
		if (
			before &&
			after &&
			((before[0] === point[0] && point[0] === after[0]) ||
				(before[1] === point[1] && point[1] === after[1]))
		)
			continue;
		result.push(point);
	}
	return result;
}

/**
 * Every structure problem of one Diagram block; `at` is the block's props
 * pointer. The rules that need the layout run only when the graph is sound.
 * Never throws.
 */
export function diagramRules(at: string, props: DiagramProps): PageProblem[] {
	try {
		return collectRules(at, props);
	} catch {
		// Never accepted unchecked: what cannot be laid out cannot be drawn.
		return [problem("invalid_block", at, "the diagram could not be laid out")];
	}
}

function collectRules(at: string, props: DiagramProps): PageProblem[] {
	const { problems, sound } = checkGraph(at, props);
	problems.push(...stepProblems(at, props));
	const backs = props.edges.flatMap((edge, i) => (edge.back ? [i] : []));
	if (backs.length > DIAGRAM_BACK_EDGES_MAX)
		problems.push(
			problem(
				"diagram_back_edge",
				`${at}/edges/${backs[DIAGRAM_BACK_EDGES_MAX]}`,
				`there are ${backs.length} back edges and the most is ${DIAGRAM_BACK_EDGES_MAX}`,
			),
		);
	if (!sound) return problems;

	const p = plan(props);
	const index = new Map(props.nodes.map((node, i) => [node.key, i]));
	for (const i of backs) {
		const edge = props.edges[i] as Edge;
		const from = p.nodeLayer[index.get(edge.from) as number] as number;
		const to = p.nodeLayer[index.get(edge.to) as number] as number;
		if (to >= from)
			problems.push(
				problem(
					"diagram_back_edge",
					`${at}/edges/${i}`,
					`${edge.from} → ${edge.to} is marked back but does not return to an earlier layer`,
				),
			);
		else {
			const through = backEdgeObstacle(props, i);
			if (through)
				problems.push(
					problem(
						"diagram_back_edge",
						`${at}/edges/${i}`,
						`${edge.from} → ${edge.to} would be drawn through "${through}"; list the nodes so a back edge's ends come first in their layers`,
					),
				);
		}
	}
	if (p.layers > DIAGRAM_LAYERS_MAX)
		problems.push(
			problem(
				"diagram_too_deep",
				`${at}/nodes`,
				`the diagram has ${p.layers} layers and the most is ${DIAGRAM_LAYERS_MAX}; split it`,
			),
		);
	for (const [l, row] of p.order.entries()) {
		const real = row.filter((id) => (p.items[id] as Item).edge < 0).length;
		if (real > DIAGRAM_LAYER_NODES_MAX || row.length > DIAGRAM_LAYER_SLOTS_MAX)
			problems.push(
				problem(
					"diagram_too_wide",
					`${at}/nodes`,
					`layer ${l + 1} holds ${real} nodes and ${row.length - real} edge passes; the most is ${DIAGRAM_LAYER_NODES_MAX} nodes and ${DIAGRAM_LAYER_SLOTS_MAX} in all`,
				),
			);
	}
	if (p.crossings > DIAGRAM_CROSSINGS_MAX) {
		const name = (i: number) => {
			const edge = props.edges[i] as Edge;
			return `${edge.from} → ${edge.to}`;
		};
		const pairs = p.crossing.map(([x, y]) => `${name(x)} with ${name(y)}`);
		problems.push(
			problem(
				"diagram_crossings",
				`${at}/edges`,
				`the wires cross ${p.crossings} times and the most is ${DIAGRAM_CROSSINGS_MAX} (${pairs.join(", ")}); reorder the nodes or split the diagram`,
			),
		);
	}
	return problems;
}

/**
 * The first box, other than its own ends, that back edge `i` would be drawn
 * through in either orientation; null when it runs clear.
 */
function backEdgeObstacle(props: DiagramProps, i: number): string | null {
	const edge = props.edges[i] as Edge;
	for (const orientation of ["landscape", "portrait"] as const) {
		const layout = layoutDiagram(props, orientation);
		const wire = layout.wires.find(
			(w) => w.back && w.from === edge.from && w.to === edge.to,
		);
		if (!wire) continue;
		for (const box of layout.boxes) {
			if (box.key === edge.from || box.key === edge.to) continue;
			for (let k = 1; k < wire.points.length; k++) {
				const [x1, y1] = wire.points[k - 1] as [number, number];
				const [x2, y2] = wire.points[k] as [number, number];
				const crossesX =
					Math.max(x1, x2) > box.x && Math.min(x1, x2) < box.x + box.w;
				const crossesY =
					Math.max(y1, y2) > box.y && Math.min(y1, y2) < box.y + box.h;
				if (crossesX && crossesY) return box.key;
			}
		}
	}
	return null;
}

function stepProblems(at: string, props: DiagramProps): PageProblem[] {
	const marks = props.edges.flatMap((edge, i) =>
		edge.step === undefined ? [] : [{ n: edge.step, i }],
	);
	const steps = props.steps?.length ?? 0;
	if (marks.length === 0) {
		return steps > 0
			? [
					problem(
						"diagram_steps",
						`${at}/steps`,
						"steps are given and no edge has a step marker",
					),
				]
			: [];
	}
	const found: PageProblem[] = [];
	const sorted = marks.map((m) => m.n).sort((a, b) => a - b);
	const wanted = marks.map((_, k) => k + 1);
	if (sorted.some((n, k) => n !== wanted[k]))
		found.push(
			problem(
				"diagram_steps",
				`${at}/edges`,
				`the step markers are ${sorted.join(", ")} and must be exactly 1 to ${marks.length}, each once`,
			),
		);
	if (steps !== marks.length)
		found.push(
			problem(
				"diagram_steps",
				`${at}/steps`,
				`there are ${marks.length} step markers and ${steps} steps; the counts must match`,
			),
		);
	return found;
}
