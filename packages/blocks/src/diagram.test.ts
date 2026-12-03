import { describe, expect, test } from "vitest";
import { diagramRules, layoutDiagram } from "./diagram.ts";
import type { DiagramProps } from "./page.ts";

const AT = "/elements/packet-path/props";

/** A pod-to-pod packet across two nodes, with zones, steps and one alt edge. */
const fixture: DiagramProps = {
	topic: "kubernetes-networking",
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
};

const clone = (edit?: (props: DiagramProps) => void): DiagramProps => {
	const props = structuredClone(fixture);
	edit?.(props);
	return props;
};
const codes = (props: DiagramProps) => [
	...new Set(diagramRules(AT, props).map((p) => p.code)),
];

/** A bare diagram: nodes by key, edges as "from>to" pairs. */
function bare(
	keys: string[],
	pairs: string[],
	extra: Partial<DiagramProps> = {},
): DiagramProps {
	return {
		topic: "kubernetes-networking",
		why: { kind: "source", ref: "source:1" },
		title: "t",
		source: 1,
		layout: "flow",
		nodes: keys.map((key) => ({ key, label: key })),
		edges: pairs.map((pair) => {
			const [from, to] = pair.split(">") as [string, string];
			return { from, to };
		}),
		...extra,
	};
}

describe("layoutDiagram", () => {
	test("the fixture is sound and draws without crossings in both orientations", () => {
		expect(diagramRules(AT, fixture)).toEqual([]);
		const landscape = layoutDiagram(fixture, "landscape");
		const portrait = layoutDiagram(fixture, "portrait");
		expect(landscape.crossings).toBe(0);
		expect(portrait.crossings).toBe(0);
		expect(landscape.width).toBe(720);
		expect(portrait.width).toBe(360);
		expect(landscape.layers).toBe(6);
		expect(landscape.widest).toBe(2);
		expect(landscape.boxes).toHaveLength(6);
		expect(landscape.wires).toHaveLength(6);
		expect(landscape.zones.map((z) => z.label)).toEqual(["NODE 1", "NODE 2"]);
	});

	test("is deterministic", () => {
		for (const o of ["landscape", "portrait"] as const)
			expect(layoutDiagram(fixture, o)).toEqual(layoutDiagram(clone(), o));
	});

	test("keeps every coordinate on a half pixel and every box inside the viewBox", () => {
		for (const o of ["landscape", "portrait"] as const) {
			const layout = layoutDiagram(fixture, o);
			const half = (n: number) => Number.isInteger(n * 2);
			for (const box of layout.boxes) {
				expect([box.x, box.y, box.w, box.h].every(half)).toBe(true);
				expect(box.x).toBeGreaterThanOrEqual(0);
				expect(box.x + box.w).toBeLessThanOrEqual(layout.width);
				expect(box.y + box.h).toBeLessThanOrEqual(layout.height);
			}
			for (const wire of layout.wires)
				for (const [x, y] of wire.points) {
					expect(half(x) && half(y)).toBe(true);
					expect(x).toBeLessThanOrEqual(layout.width);
					expect(y).toBeLessThanOrEqual(layout.height);
				}
		}
	});

	test("wires are right-angled and meet their boxes", () => {
		const layout = layoutDiagram(fixture, "landscape");
		const box = (key: string) => layout.boxes.find((b) => b.key === key);
		for (const wire of layout.wires) {
			for (let i = 0; i + 1 < wire.points.length; i++) {
				const [a, b] = [wire.points[i], wire.points[i + 1]] as [
					[number, number],
					[number, number],
				];
				expect(a[0] === b[0] || a[1] === b[1]).toBe(true);
			}
			const from = box(wire.from);
			const to = box(wire.to);
			expect(wire.points[0]?.[0]).toBe((from?.x ?? 0) + (from?.w ?? 0));
			expect(wire.points[wire.points.length - 1]?.[0]).toBe(to?.x);
		}
		const labelled = layout.wires.find((w) => w.label);
		expect(labelled?.label?.text).toBe("routed");
		expect(layout.wires.find((w) => w.step?.n === 2)).toBeDefined();
	});

	test("a long edge passes the layer it skips without touching its box", () => {
		const layout = layoutDiagram(fixture, "landscape");
		const alt = layout.wires.find((w) => w.style === "alt");
		const host = layout.boxes.find((b) => b.key === "host-eth0");
		const points = alt?.points ?? [];
		let passes = false;
		for (let i = 0; i + 1 < points.length; i++) {
			const [a, b] = [points[i], points[i + 1]] as [
				[number, number],
				[number, number],
			];
			if (
				a[1] === b[1] &&
				Math.min(a[0], b[0]) <= (host?.x ?? 0) &&
				Math.max(a[0], b[0]) >= (host?.x ?? 0) + (host?.w ?? 0)
			) {
				passes = true;
				expect(
					a[1] < (host?.y ?? 0) || a[1] > (host?.y ?? 0) + (host?.h ?? 0),
				).toBe(true);
			}
		}
		expect(passes).toBe(true);
	});

	test("a K2,2 case has exactly one crossing, whatever the order", () => {
		const props = bare(["a", "b", "c", "d"], ["a>c", "a>d", "b>c", "b>d"]);
		expect(layoutDiagram(props, "landscape").crossings).toBe(1);
		expect(layoutDiagram(props, "portrait").crossings).toBe(1);
		expect(diagramRules(AT, props)).toEqual([]);
	});

	test("two crossings are accepted and three are refused", () => {
		const two = bare(
			["a", "b", "c", "d", "e", "f"],
			["a>c", "a>d", "b>c", "b>d", "c>e", "c>f", "d>e", "d>f"],
		);
		expect(layoutDiagram(two, "landscape").crossings).toBe(2);
		expect(codes(two)).not.toContain("diagram_crossings");
		const three = bare(
			["a", "b", "c", "d", "e"],
			["a>c", "a>d", "a>e", "b>c", "b>d", "b>e"],
		);
		expect(layoutDiagram(three, "landscape").crossings).toBe(3);
		const found = diagramRules(AT, three).filter(
			(p) => p.code === "diagram_crossings",
		);
		expect(found).toHaveLength(1);
		expect(found[0]?.message).toContain("a → d");
		expect(found[0]?.message).toContain(
			"reorder the nodes or split the diagram",
		);
	});

	test("barycenter sweeps uncross a bad listing order", () => {
		const props = bare(["a", "b", "c", "d"], ["a>d", "b>c"]);
		expect(layoutDiagram(props, "landscape").crossings).toBe(0);
	});

	test("zones take consecutive, separate layer ranges", () => {
		const landscape = layoutDiagram(fixture, "landscape");
		const portrait = layoutDiagram(fixture, "portrait");
		const one = ["pod-a", "veth", "host-eth0"];
		const two = ["node-eth0", "bridge", "pod-b"];
		const pick = (layout: typeof landscape, keys: string[]) =>
			layout.boxes.filter((b) => keys.includes(b.key));
		const l1 = pick(landscape, one);
		const l2 = pick(landscape, two);
		for (const a of l1) for (const b of l2) expect(a.x + a.w).toBeLessThan(b.x);
		const p1 = pick(portrait, one);
		const p2 = pick(portrait, two);
		for (const a of p1) for (const b of p2) expect(a.y + a.h).toBeLessThan(b.y);
		const [z1, z2] = landscape.zones;
		expect((z1?.x ?? 0) + (z1?.w ?? 0)).toBeLessThanOrEqual(z2?.x ?? 0);
		const [q1, q2] = portrait.zones;
		expect((q1?.y ?? 0) + (q1?.h ?? 0)).toBeLessThanOrEqual(q2?.y ?? 0);
	});

	test("a later zone starts after the earlier zone's last layer", () => {
		const props = clone((p) => {
			// node-2's first node would sit in layer 0 without zones.
			p.nodes.push({ key: "extra", label: "Extra", zone: "node-2" });
			p.edges.push({ from: "extra", to: "pod-b" });
		});
		const layout = layoutDiagram(props, "landscape");
		const extra = layout.boxes.find((b) => b.key === "extra");
		const host = layout.boxes.find((b) => b.key === "host-eth0");
		expect(extra?.x ?? 0).toBeGreaterThan((host?.x ?? 0) + (host?.w ?? 0));
	});

	test("portrait box widths follow the formula for 1, 2 and 3 in a row", () => {
		const widthOf = (props: DiagramProps, key: string) =>
			layoutDiagram(props, "portrait").boxes.find((b) => b.key === key)?.w;
		expect(widthOf(bare(["a", "b"], ["a>b"]), "a")).toBe(220);
		expect(widthOf(bare(["a", "b", "c"], ["a>c", "b>c"]), "a")).toBe(157);
		expect(
			widthOf(bare(["a", "b", "c", "d"], ["a>d", "b>d", "c>d"]), "a"),
		).toBe(100);
	});

	test("landscape box width follows the formula for the layer count", () => {
		const layout = layoutDiagram(fixture, "landscape");
		expect(layout.boxes[0]?.w).toBe(84.5);
		const two = layoutDiagram(bare(["a", "b"], ["a>b"]), "landscape");
		expect(two.boxes[0]?.w).toBe(170);
	});

	test("a back edge runs outside the drawing and is not counted", () => {
		const props = bare(["a", "b", "c"], ["a>b", "b>c"]);
		props.edges.push({ from: "c", to: "a", back: true });
		expect(diagramRules(AT, props)).toEqual([]);
		const landscape = layoutDiagram(props, "landscape");
		const back = landscape.wires.find((w) => w.back);
		expect(back).toBeDefined();
		expect(landscape.layers).toBe(3);
		expect(landscape.crossings).toBe(0);
		const top = Math.min(...landscape.boxes.map((b) => b.y));
		expect(Math.min(...(back?.points ?? []).map(([, y]) => y))).toBeLessThan(
			top,
		);
		const portrait = layoutDiagram(props, "portrait");
		const right = Math.max(...portrait.boxes.map((b) => b.x + b.w));
		const pback = portrait.wires.find((w) => w.back);
		expect(Math.max(...(pback?.points ?? []).map(([x]) => x))).toBeGreaterThan(
			right,
		);
		expect(Math.max(...(pback?.points ?? []).map(([x]) => x))).toBeLessThan(
			360,
		);
		// Without the back edge the layers and crossings are the same.
		const plain = layoutDiagram(
			bare(["a", "b", "c"], ["a>b", "b>c"]),
			"landscape",
		);
		expect(plain.layers).toBe(landscape.layers);
		expect(plain.crossings).toBe(landscape.crossings);
	});

	test("wraps a label to two lines and cuts a long note with an ellipsis", () => {
		const props = bare(["a", "b", "c"], ["a>c", "b>c"]);
		props.nodes[0] = {
			key: "a",
			label: "Packet filtering and NAT",
			note: "a very long note that keeps going on and on and on until it is cut",
		};
		const box = layoutDiagram(props, "portrait").boxes.find(
			(b) => b.key === "a",
		);
		expect(box?.w).toBe(157);
		expect(box?.label).toEqual(["Packet filtering", "and NAT"]);
		expect(box?.note).toHaveLength(2);
		expect(box?.note[1]?.endsWith("…")).toBe(true);
		expect(box?.h).toBe(22 + 18 * 2 + 15 * 2);
	});

	test("a label longer than two lines ends with an ellipsis", () => {
		const props = bare(["a", "b"], ["a>b"]);
		props.nodes[0] = {
			key: "a",
			label: "aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj",
		};
		props.nodes[1] = { key: "b", label: "b" };
		const box = layoutDiagram(props, "landscape").boxes.find(
			(b) => b.key === "a",
		);
		expect(box?.label).toHaveLength(2);
		expect(box?.label[1]?.endsWith("…")).toBe(true);
		expect(box?.note).toEqual([]);
	});
});

describe("diagramRules", () => {
	test("the fixture has no problem", () => {
		expect(diagramRules(AT, fixture)).toEqual([]);
	});

	test("duplicate_key: two nodes, or two zones, with one key", () => {
		const node = diagramRules(
			AT,
			clone((p) =>
				p.nodes.push({ ...(p.nodes[0] as DiagramProps["nodes"][number]) }),
			),
		);
		expect(node.map((p) => p.code)).toContain("duplicate_key");
		expect(node.find((p) => p.code === "duplicate_key")?.path).toBe(
			`${AT}/nodes/6/key`,
		);
		const zone = clone((p) => {
			(p.zones ?? [])[1] = { key: "node-1", label: "again" };
		});
		expect(codes(zone)).toContain("duplicate_key");
	});

	test("duplicate_item: the same edge twice", () => {
		const props = clone((p) => p.edges.push({ from: "pod-a", to: "veth" }));
		expect(codes(props)).toContain("duplicate_item");
	});

	test("diagram_edge_unknown", () => {
		const props = clone((p) => p.edges.push({ from: "pod-a", to: "ghost" }));
		const found = diagramRules(AT, props).find(
			(p) => p.code === "diagram_edge_unknown",
		);
		expect(found?.path).toBe(`${AT}/edges/6/to`);
	});

	test("diagram_self_edge", () => {
		const props = clone((p) => p.edges.push({ from: "veth", to: "veth" }));
		expect(codes(props)).toContain("diagram_self_edge");
	});

	test("diagram_orphan", () => {
		const props = clone((p) =>
			p.nodes.push({ key: "lonely", label: "Lonely", zone: "node-1" }),
		);
		const found = diagramRules(AT, props).find(
			(p) => p.code === "diagram_orphan",
		);
		expect(found?.path).toBe(`${AT}/nodes/6/key`);
	});

	test("diagram_cycle: a cycle among the edges that are not back", () => {
		const props = bare(["a", "b", "c"], ["a>b", "b>c", "c>a"]);
		expect(codes(props)).toEqual(["diagram_cycle"]);
		props.edges[2] = { from: "c", to: "a", back: true };
		expect(codes(props)).toEqual([]);
	});

	test("diagram_back_edge: more than two, or one that runs forward", () => {
		const many = clone((p) => {
			p.edges.push(
				{ from: "pod-b", to: "bridge", back: true },
				{ from: "bridge", to: "node-eth0", back: true },
				{ from: "node-eth0", to: "host-eth0", back: true },
			);
		});
		expect(codes(many)).toContain("diagram_back_edge");
		const two = clone((p) => {
			p.edges.push(
				{ from: "pod-b", to: "bridge", back: true },
				{ from: "bridge", to: "node-eth0", back: true },
			);
		});
		expect(codes(two)).not.toContain("diagram_back_edge");
		const forward = clone((p) =>
			p.edges.push({ from: "pod-a", to: "host-eth0", back: true }),
		);
		const found = diagramRules(AT, forward).find(
			(p) => p.code === "diagram_back_edge",
		);
		expect(found?.path).toBe(`${AT}/edges/6`);
	});

	test("diagram_back_edge: one within a layer, or one drawn through another box", () => {
		// api → cache and api → db; db is listed after cache, so a back edge
		// from db would leave db's top through cache in landscape.
		const through = bare(
			["web", "api", "cache", "db"],
			["web>api", "api>cache", "api>db"],
		);
		through.edges.push({ from: "db", to: "web", back: true });
		const found = diagramRules(AT, through).find(
			(p) => p.code === "diagram_back_edge",
		);
		expect(found?.message).toContain('through "cache"');
		const sameLayer = bare(
			["web", "api", "cache", "db"],
			["web>api", "api>cache", "api>db"],
		);
		sameLayer.edges.push({ from: "db", to: "cache", back: true });
		expect(codes(sameLayer)).toContain("diagram_back_edge");
	});

	test("diagram_zone: a node without a zone, an unknown zone, or a zone without zones", () => {
		const none = clone((p) => {
			delete (p.nodes[0] as { zone?: string }).zone;
		});
		expect(codes(none)).toContain("diagram_zone");
		const unknown = clone((p) => {
			(p.nodes[0] as { zone?: string }).zone = "node-9";
		});
		expect(codes(unknown)).toContain("diagram_zone");
		const stray = bare(["a", "b"], ["a>b"]);
		(stray.nodes[0] as { zone?: string }).zone = "node-1";
		expect(codes(stray)).toEqual(["diagram_zone"]);
	});

	test("diagram_zone_order: an edge from a later zone to an earlier one", () => {
		const props = clone((p) => {
			p.nodes.push({ key: "logger", label: "Logger", zone: "node-1" });
			p.edges.push({ from: "bridge", to: "logger" });
		});
		expect(codes(props)).toEqual(["diagram_zone_order"]);
	});

	test("diagram_too_deep: more than six layers", () => {
		const keys = ["a", "b", "c", "d", "e", "f", "g"];
		const props = bare(keys, ["a>b", "b>c", "c>d", "d>e", "e>f", "f>g"]);
		expect(codes(props)).toEqual(["diagram_too_deep"]);
		const six = bare(keys.slice(0, 6), ["a>b", "b>c", "c>d", "d>e", "e>f"]);
		expect(codes(six)).toEqual([]);
	});

	test("diagram_too_wide: four real nodes, or five with virtual ones", () => {
		const four = bare(["a", "b", "c", "d", "e"], ["a>e", "b>e", "c>e", "d>e"]);
		expect(codes(four)).toContain("diagram_too_wide");
		const virtual = bare(
			["a", "b", "c", "d", "f", "g", "e"],
			["a>d", "a>f", "a>g", "d>e", "f>e", "g>e", "b>e", "c>e"],
		);
		expect(layoutDiagram(virtual, "landscape").widest).toBe(5);
		expect(codes(virtual)).toContain("diagram_too_wide");
	});

	test("diagram_crossings", () => {
		const three = bare(
			["a", "b", "c", "d", "e"],
			["a>c", "a>d", "a>e", "b>c", "b>d", "b>e"],
		);
		expect(codes(three)).toContain("diagram_crossings");
	});

	test("diagram_steps: markers that are not 1..n once each, or the wrong number of steps", () => {
		const gap = clone((p) => {
			(p.edges[5] as { step?: number }).step = 4;
		});
		expect(codes(gap)).toContain("diagram_steps");
		const twice = clone((p) => {
			(p.edges[5] as { step?: number }).step = 1;
		});
		expect(codes(twice)).toContain("diagram_steps");
		const short = clone((p) => {
			p.steps = ["one", "two"];
		});
		expect(codes(short)).toContain("diagram_steps");
		const missing = clone((p) => {
			delete p.steps;
		});
		expect(codes(missing)).toContain("diagram_steps");
		const unmarked = bare(["a", "b"], ["a>b"], { steps: ["a step"] });
		expect(codes(unmarked)).toEqual(["diagram_steps"]);
		expect(codes(bare(["a", "b"], ["a>b"]))).toEqual([]);
	});

	test("collects every problem and skips the layout rules on an unsound graph", () => {
		const props = bare(
			["a", "b", "c", "d"],
			["a>b", "b>c", "c>a", "a>ghost", "d>d"],
			{ steps: ["a step"] },
		);
		props.nodes.push({ key: "a", label: "again" }, { key: "e", label: "e" });
		const found = new Set(diagramRules(AT, props).map((p) => p.code));
		for (const code of [
			"duplicate_key",
			"diagram_edge_unknown",
			"diagram_self_edge",
			"diagram_cycle",
			"diagram_orphan",
			"diagram_steps",
		])
			expect(found.has(code)).toBe(true);
		for (const code of [
			"diagram_too_deep",
			"diagram_too_wide",
			"diagram_crossings",
		])
			expect(found.has(code)).toBe(false);
	});

	test("never throws on odd input", () => {
		const odd = bare(["a", "b"], ["a>ghost", "ghost>a", "b>b", "a>b", "a>b"], {
			zones: [
				{ key: "z", label: "z" },
				{ key: "z", label: "z" },
			],
		});
		expect(() => diagramRules(AT, odd)).not.toThrow();
		expect(diagramRules(AT, odd).length).toBeGreaterThan(0);
		const empty = { ...odd, nodes: [], edges: [] } as DiagramProps;
		expect(() => diagramRules(AT, empty)).not.toThrow();
		expect(() => diagramRules(AT, {} as DiagramProps)).not.toThrow();
		for (const problem of diagramRules(AT, odd))
			expect(problem.message.startsWith(`${problem.code}:`)).toBe(true);
	});
});
