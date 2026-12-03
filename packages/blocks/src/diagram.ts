/**
 * A flow diagram's layout and structure rules (ST4). `layoutDiagram` is pure
 * and deterministic: the page check uses it to count crossings, and the web
 * uses it to draw, so what is refused is exactly what would be drawn badly.
 *
 * Layers follow the non-`back` edges (left to right in landscape, top to
 * bottom in portrait). Order inside a layer starts from the node list and
 * is improved by barycenter sweeps, so the agent steers the result by the
 * order it lists nodes in.
 */
import { type DiagramProps, type PageProblem, problem } from "./page.ts";

export type Orientation = "landscape" | "portrait";

export type DiagramLayout = {
	/** The viewBox: 720 wide in landscape, 360 in portrait. */
	width: number;
	height: number;
	boxes: {
		key: string;
		x: number;
		y: number;
		w: number;
		h: number;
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
		label?: { text: string; x: number; y: number };
		step?: { n: number; x: number; y: number };
	}[];
	zones: {
		key: string;
		label: string;
		x: number;
		y: number;
		w: number;
		h: number;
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

const WIDTH_LANDSCAPE = 720;
const WIDTH_PORTRAIT = 360;
/** Outer margin of the viewBox. */
const MARGIN = 16;
/** Landscape: gap between columns, and between boxes in a column. */
const COLUMN_GAP = 36;
const STACK_GAP = 16;
const BOX_WIDTH_LANDSCAPE = 170;
/** Portrait: gap between boxes in a row, and between rows. */
const ROW_BOX_GAP = 14;
const ROW_GAP = 32;
const BOX_WIDTH_PORTRAIT = 220;
/** A virtual node's thickness across the flow. */
const VIRTUAL_SIZE = 12;
/** Zone band: header height, padding round its boxes, gap between bands. */
const ZONE_HEAD = 22;
const ZONE_PAD = 10;
const ZONE_GAP = 8;
/** Landscape: height of one lane for back edges above the drawing. */
const BACK_LANE = 14;
/** Portrait: x of the first back-edge lane, and the step between lanes. */
const BACK_LANE_X = 353;
const BACK_LANE_STEP = 4;
const LABEL_CHAR = 7.5;
const NOTE_CHAR = 6.5;
const TEXT_PAD = 16;
const LINES_MAX = 2;
/** How far from its source a step marker sits on the first segment. */
const STEP_OFFSET = 10;

const round = (value: number) => Math.round(value * 2) / 2;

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

/** A text wrapped to at most two lines of `max` characters, with an ellipsis if cut. */
function wrap(text: string, max: number): string[] {
	const width = Math.max(1, Math.floor(max));
	const lines: string[] = [];
	let line = "";
	for (const word of text.split(/\s+/).filter(Boolean)) {
		let rest = word;
		while (rest.length > width) {
			if (line) {
				lines.push(line);
				line = "";
			}
			lines.push(rest.slice(0, width));
			rest = rest.slice(width);
		}
		if (!line) line = rest;
		else if (line.length + 1 + rest.length <= width) line += ` ${rest}`;
		else {
			lines.push(line);
			line = rest;
		}
	}
	if (line) lines.push(line);
	if (lines.length <= LINES_MAX) return lines;
	const last = lines[LINES_MAX - 1] as string;
	const cut = last.length < width ? last : last.slice(0, width - 1);
	return [...lines.slice(0, LINES_MAX - 1), `${cut}…`];
}

const textLines = (node: Node, w: number) => ({
	label: wrap(node.label, (w - TEXT_PAD) / LABEL_CHAR),
	note: node.note ? wrap(node.note, (w - TEXT_PAD) / NOTE_CHAR) : [],
});
const boxHeight = (label: string[], note: string[]) =>
	22 + 18 * Math.max(1, label.length) + 15 * note.length;

/** A placed item. `a` runs along the flow, `b` across it. */
type Placed = { a0: number; sa: number; b0: number; sb: number };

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
	const backIdx = props.edges.flatMap((edge, i) => (edge.back ? [i] : []));
	const index = new Map(props.nodes.map((node, i) => [node.key, i]));

	// Sizes: the width of each layer's boxes, then each item's box.
	const widthOf = (layer: number): number => {
		const k = (p.order[layer] as number[]).length;
		return landscape
			? Math.min(
					BOX_WIDTH_LANDSCAPE,
					(WIDTH_LANDSCAPE - 2 * MARGIN - (p.layers - 1) * COLUMN_GAP) /
						p.layers,
				)
			: Math.min(
					BOX_WIDTH_PORTRAIT,
					(WIDTH_PORTRAIT - 2 * MARGIN - (k - 1) * ROW_BOX_GAP) / k,
				);
	};
	const text = new Map<
		number,
		{ label: string[]; note: string[]; w: number; h: number }
	>();
	const placed = new Map<number, Placed>();
	const boxW = (layer: number) => round(widthOf(layer));
	for (const [id, item] of p.items.entries()) {
		if (item.edge >= 0) continue;
		const w = boxW(item.layer);
		const lines = textLines(props.nodes[item.node] as Node, w);
		text.set(id, { ...lines, w, h: boxHeight(lines.label, lines.note) });
	}
	const sizeA = (id: number): number => {
		const item = p.items[id] as Item;
		if (landscape) return boxW(item.layer);
		return text.get(id)?.h ?? VIRTUAL_SIZE;
	};
	const sizeB = (id: number): number => {
		const item = p.items[id] as Item;
		if (!landscape) return boxW(item.layer);
		return text.get(id)?.h ?? VIRTUAL_SIZE;
	};

	// Along the flow: where each layer starts, and how thick it is.
	const aExtent = p.order.map((row) => Math.max(...row.map(sizeA)));
	const aStart: number[] = [];
	const zoneBand = new Map<number, { a0: number; a1: number }>();
	const layerStart = new Map<number, number>();
	const layerEnd = new Map<number, number>();
	for (const [z, [first, last]] of p.zoneRange) {
		layerStart.set(first, z);
		layerEnd.set(last, z);
	}
	const backLane =
		landscape && backIdx.length > 0 ? BACK_LANE * backIdx.length + 4 : 0;
	const headRoom = zones.length > 0 ? ZONE_HEAD : 0;
	let cursor: number;
	if (landscape) {
		const w = boxW(0);
		const total = p.layers * w + (p.layers - 1) * COLUMN_GAP;
		cursor = round(MARGIN + (WIDTH_LANDSCAPE - 2 * MARGIN - total) / 2);
		for (let l = 0; l < p.layers; l++) {
			aStart.push(cursor);
			cursor += w + COLUMN_GAP;
		}
		for (const [z, [first, last]] of zones.length ? p.zoneRange : [])
			zoneBand.set(z, {
				a0: (aStart[first] as number) - ZONE_PAD,
				a1: (aStart[last] as number) + w + ZONE_PAD,
			});
	} else {
		cursor = MARGIN;
		for (let l = 0; l < p.layers; l++) {
			const z = layerStart.get(l);
			if (zones.length > 0 && z !== undefined) {
				if (l > 0) cursor += ZONE_PAD + ZONE_GAP;
				zoneBand.set(z, { a0: cursor, a1: 0 });
				cursor += ZONE_HEAD + ZONE_PAD;
			} else if (l > 0) cursor += ROW_GAP;
			aStart.push(cursor);
			cursor += aExtent[l] as number;
			const closing = layerEnd.get(l);
			if (zones.length > 0 && closing !== undefined) {
				const band = zoneBand.get(closing) as { a0: number; a1: number };
				band.a1 = cursor + ZONE_PAD;
			}
		}
		if (zones.length > 0) cursor += ZONE_PAD;
	}

	// Across the flow.
	let crossSpan: number; // extent of the cross axis, for landscape centring
	let bTop: number;
	if (landscape) {
		bTop = MARGIN + backLane + headRoom;
		crossSpan = Math.max(
			...p.order.map(
				(row) =>
					row.reduce((sum, id) => sum + sizeB(id), 0) +
					(row.length - 1) * STACK_GAP,
			),
		);
	} else {
		bTop = 0;
		crossSpan = WIDTH_PORTRAIT;
	}
	for (const [l, row] of p.order.entries()) {
		const total =
			row.reduce((sum, id) => sum + sizeB(id), 0) +
			(row.length - 1) * (landscape ? STACK_GAP : ROW_BOX_GAP);
		let b = landscape
			? bTop + (crossSpan - total) / 2
			: (WIDTH_PORTRAIT - total) / 2;
		for (const id of row) {
			const sa = sizeA(id);
			const sb = sizeB(id);
			placed.set(id, {
				a0: (aStart[l] as number) + ((aExtent[l] as number) - sa) / 2,
				sa,
				b0: b,
				sb,
			});
			b += sb + (landscape ? STACK_GAP : ROW_BOX_GAP);
		}
	}
	const at = (id: number) => placed.get(id) as Placed;
	const centreB = (id: number) => at(id).b0 + at(id).sb / 2;
	const pt = (a: number, b: number): [number, number] =>
		landscape ? [round(a), round(b)] : [round(b), round(a)];

	// Ports: wires on one side of a box are spread evenly, ordered by where they go.
	type Wire = { edge: number; chain: number[] };
	const wires: Wire[] = [...p.chains].map(([edge, chain]) => ({ edge, chain }));
	const outPort = new Map<string, number>();
	const inPort = new Map<string, number>();
	const spread = (
		map: Map<string, number>,
		side: "out" | "in",
		node: number,
		list: { edge: number; other: number }[],
	) => {
		list.sort((x, y) => centreB(x.other) - centreB(y.other) || x.edge - y.edge);
		const placedNode = at(node);
		for (const [i, entry] of list.entries())
			map.set(
				`${side}${entry.edge}`,
				placedNode.b0 + (placedNode.sb * (i + 1)) / (list.length + 1),
			);
	};
	for (let n = 0; n < props.nodes.length; n++) {
		spread(
			outPort,
			"out",
			n,
			wires
				.filter((w) => w.chain[0] === n)
				.map((w) => ({ edge: w.edge, other: w.chain[1] as number })),
		);
		spread(
			inPort,
			"in",
			n,
			wires
				.filter((w) => w.chain[w.chain.length - 1] === n)
				.map((w) => ({
					edge: w.edge,
					other: w.chain[w.chain.length - 2] as number,
				})),
		);
	}

	// Back edges leave a box on its back side (top in landscape, right in portrait).
	const backPort = new Map<string, number>();
	for (let n = 0; n < props.nodes.length; n++) {
		const mine = backIdx.filter((i) => {
			const edge = props.edges[i] as Edge;
			return index.get(edge.from) === n || index.get(edge.to) === n;
		});
		for (const [k, i] of mine.entries()) {
			const box = at(n);
			const along = box.a0 + (box.sa * (k + 1)) / (mine.length + 1);
			backPort.set(`${n}:${i}`, along);
		}
	}

	const outWires: DiagramLayout["wires"] = [];
	for (const [i, edge] of props.edges.entries()) {
		const style = edge.style ?? "main";
		let pts: [number, number][];
		if (edge.back) {
			const from = index.get(edge.from) as number;
			const to = index.get(edge.to) as number;
			const lane = backIdx.indexOf(i);
			const sideOf = (n: number) =>
				landscape ? at(n).b0 : at(n).b0 + at(n).sb;
			const laneAt = landscape
				? MARGIN + 6 + BACK_LANE * lane
				: BACK_LANE_X + BACK_LANE_STEP * lane;
			const a1 = backPort.get(`${from}:${i}`) as number;
			const a2 = backPort.get(`${to}:${i}`) as number;
			pts = [
				pt(a1, sideOf(from)),
				pt(a1, laneAt),
				pt(a2, laneAt),
				pt(a2, sideOf(to)),
			];
		} else {
			const chain = p.chains.get(i) as number[];
			const first = at(chain[0] as number);
			let bOut = outPort.get(`out${i}`) as number;
			pts = [pt(first.a0 + first.sa, bOut)];
			for (let k = 0; k + 1 < chain.length; k++) {
				const next = at(chain[k + 1] as number);
				const last = k + 2 === chain.length;
				const bIn = last
					? (inPort.get(`in${i}`) as number)
					: centreB(chain[k + 1] as number);
				const from = at(chain[k] as number);
				const mid = (from.a0 + from.sa + next.a0) / 2;
				pts.push(pt(mid, bOut), pt(mid, bIn), pt(next.a0, bIn));
				if (!last) {
					pts.push(pt(next.a0 + next.sa, bIn));
					bOut = bIn;
				}
			}
		}
		pts = simplify(pts);
		const wire: DiagramLayout["wires"][number] = {
			from: edge.from,
			to: edge.to,
			points: pts,
			style,
			back: edge.back === true,
		};
		const segments = pts.length - 1;
		if (edge.label) {
			const [x, y] = midpoint(pts, Math.floor((segments - 1) / 2));
			wire.label = { text: edge.label, x, y };
		}
		if (edge.step !== undefined) {
			const [x, y] = along(pts, STEP_OFFSET);
			wire.step = { n: edge.step, x, y };
		}
		outWires.push(wire);
	}

	const boxes: DiagramLayout["boxes"] = [];
	for (const [id, t] of text) {
		const node = props.nodes[(p.items[id] as Item).node] as Node;
		const pl = at(id);
		boxes.push({
			key: node.key,
			x: round(landscape ? pl.a0 : pl.b0),
			y: round(landscape ? pl.b0 : pl.a0),
			w: t.w,
			h: t.h,
			label: t.label,
			note: t.note,
			emphasis: node.emphasis === true,
		});
	}

	const zoneRects: DiagramLayout["zones"] = [];
	for (const [z, band] of [...zoneBand].sort((x, y) => x[0] - y[0])) {
		const zone = zones[z] as NonNullable<DiagramProps["zones"]>[number];
		if (landscape) {
			const top = MARGIN + backLane;
			zoneRects.push({
				key: zone.key,
				label: zone.label,
				x: round(band.a0),
				y: round(top),
				w: round(band.a1 - band.a0),
				h: round(ZONE_HEAD + crossSpan + ZONE_PAD),
			});
		} else {
			zoneRects.push({
				key: zone.key,
				label: zone.label,
				x: 8,
				y: round(band.a0),
				w: WIDTH_PORTRAIT - 16 - 2 * BACK_LANE_STEP + 2,
				h: round(band.a1 - band.a0),
			});
		}
	}

	return {
		width: landscape ? WIDTH_LANDSCAPE : WIDTH_PORTRAIT,
		height: round(
			landscape
				? MARGIN +
						backLane +
						headRoom +
						crossSpan +
						(zones.length > 0 ? ZONE_PAD : 0) +
						MARGIN
				: cursor + MARGIN,
		),
		boxes,
		wires: outWires,
		zones: zoneRects,
		layers: p.layers,
		widest: Math.max(...p.order.map((row) => row.length)),
		crossings: p.crossings,
	};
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

function midpoint(
	points: [number, number][],
	segment: number,
): [number, number] {
	const a = points[segment] as [number, number];
	const b = points[segment + 1] as [number, number];
	return [round((a[0] + b[0]) / 2), round((a[1] + b[1]) / 2)];
}

/** The point `distance` along the first segment, or its middle if shorter. */
function along(points: [number, number][], distance: number): [number, number] {
	const a = points[0] as [number, number];
	const b = points[1] as [number, number];
	const length = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
	const t = Math.min(distance, length / 2) / (length || 1);
	return [round(a[0] + (b[0] - a[0]) * t), round(a[1] + (b[1] - a[1]) * t)];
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
