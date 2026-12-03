// A flow diagram (ST4): both orientations computed by `layoutDiagram` from
// the one set of props, drawn as two inline SVGs; CSS shows the portrait one
// when the block's own column is narrower than 640 px. Each SVG keeps its
// viewBox's aspect ratio, so nothing moves after the first paint. A visually
// hidden list of the edges says the same for a screen reader.

import {
	type DiagramLayout,
	type DiagramProps,
	layoutDiagram,
	type Orientation,
} from "@exporter/blocks";
import { useId, useMemo } from "react";

/** One edge as a sentence: "Pod A → veth pair, step 1". */
export function edgeText(
	props: DiagramProps,
	edge: DiagramProps["edges"][number],
): string {
	const label = (key: string) =>
		props.nodes.find((n) => n.key === key)?.label ?? key;
	const parts = [
		edge.label ? `labelled ${edge.label}` : null,
		edge.step !== undefined ? `step ${edge.step}` : null,
		edge.style === "alt" ? (props.legend?.alt ?? "the alternative path") : null,
		edge.back ? "returns" : null,
	].filter((p): p is string => p !== null);
	return `${label(edge.from)} → ${label(edge.to)}${parts.length ? `, ${parts.join(", ")}` : ""}`;
}

/** An estimate of an 11 px label's width, for the box behind a wire's label. */
function labelWidth(text: string): number {
	return Math.ceil(text.length * 5.9 + 10);
}

type Wire = DiagramLayout["wires"][number];

/**
 * Where a wire's label is drawn: the layout's point, unless the wire's step
 * marker (r 10) would cover it, as on a short wire across one gap; then the
 * label moves away from the marker along the flow's cross axis, just clear
 * of it.
 */
export function labelPoint(wire: Wire): { x: number; y: number } | null {
	if (!wire.label) return null;
	const { x, y } = wire.label;
	if (!wire.step) return { x, y };
	const halfW = labelWidth(wire.label.text) / 2;
	const dx = x - wire.step.x;
	const dy = y - wire.step.y;
	if (Math.abs(dx) >= halfW + 11 || Math.abs(dy) >= 9 + 11) return { x, y };
	// Move across the wire's first segment: down when it runs sideways, right when it runs down.
	const [a, b] = wire.points;
	const sideways = a && b ? a[1] === b[1] : true;
	return sideways
		? { x, y: wire.step.y + (dy < 0 ? -21 : 21) }
		: { x: wire.step.x + (dx < 0 ? -(halfW + 11) : halfW + 11), y };
}

function Svg({
	layout,
	orientation,
	title,
}: {
	layout: DiagramLayout;
	orientation: Orientation;
	title: string;
}) {
	const id = useId().replace(/:/g, "");
	const main = `${id}-main`;
	const alt = `${id}-alt`;
	return (
		<svg
			className={`st-diagram-svg ${orientation}`}
			viewBox={`0 0 ${layout.width} ${layout.height}`}
			style={{ aspectRatio: `${layout.width} / ${layout.height}` }}
			role="img"
			aria-label={title}
			data-orientation={orientation}
		>
			<defs>
				{[
					[main, "st-arrow"],
					[alt, "st-arrow alt"],
				].map(([key, cls]) => (
					<marker
						key={key}
						id={key}
						viewBox="0 0 10 10"
						refX="9"
						refY="5"
						markerWidth="7"
						markerHeight="7"
						orient="auto-start-reverse"
					>
						<path d="M0 0L10 5L0 10z" className={cls} />
					</marker>
				))}
			</defs>
			{layout.zones.map((zone) => (
				<g key={zone.key} className="st-zone">
					<rect x={zone.x} y={zone.y} width={zone.w} height={zone.h} rx="12" />
					<text x={zone.x + 12} y={zone.y + 15}>
						{zone.label}
					</text>
				</g>
			))}
			{layout.boxes.map((box) => {
				const textHeight = 18 * box.label.length + 15 * box.note.length;
				const top = box.y + (box.h - textHeight) / 2;
				const cx = box.x + box.w / 2;
				return (
					<g
						key={box.key}
						className={box.emphasis ? "st-node emphasis" : "st-node"}
						data-node={box.key}
					>
						<rect x={box.x} y={box.y} width={box.w} height={box.h} rx="9" />
						{box.label.map((line, i) => (
							<text
								// biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines in order
								key={`l${i}`}
								className="st-t"
								x={cx}
								y={top + 18 * i + 13.5}
								textAnchor="middle"
							>
								{line}
							</text>
						))}
						{box.note.map((line, i) => (
							<text
								// biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines in order
								key={`n${i}`}
								className="st-s"
								x={cx}
								y={top + 18 * box.label.length + 15 * i + 11.5}
								textAnchor="middle"
							>
								{line}
							</text>
						))}
					</g>
				);
			})}
			{layout.wires.map((wire) => (
				<path
					key={`${wire.from}>${wire.to}`}
					className={wire.style === "alt" ? "st-wire alt" : "st-wire"}
					data-edge={`${wire.from}>${wire.to}`}
					d={wire.points
						.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x} ${y}`)
						.join("")}
					markerEnd={`url(#${wire.style === "alt" ? alt : main})`}
				/>
			))}
			{layout.wires.map((wire) => {
				const at = labelPoint(wire);
				if (!wire.label || !at) return null;
				const w = labelWidth(wire.label.text);
				return (
					<g key={`${wire.from}>${wire.to}:label`} className="st-wire-label">
						<rect x={at.x - w / 2} y={at.y - 9} width={w} height="18" rx="5" />
						<text x={at.x} y={at.y + 4} textAnchor="middle">
							{wire.label.text}
						</text>
					</g>
				);
			})}
			{layout.wires.map((wire) =>
				wire.step ? (
					<g key={`${wire.from}>${wire.to}:step`} className="st-step">
						<circle cx={wire.step.x} cy={wire.step.y} r="10" />
						<text x={wire.step.x} y={wire.step.y + 4} textAnchor="middle">
							{wire.step.n}
						</text>
					</g>
				) : null,
			)}
		</svg>
	);
}

/** The diagram: both SVGs, the legend, the numbered steps and the hidden edge list. */
export function DiagramBlock({ props }: { props: DiagramProps }) {
	const layouts = useMemo(
		() => ({
			landscape: layoutDiagram(props, "landscape"),
			portrait: layoutDiagram(props, "portrait"),
		}),
		[props],
	);
	const hasAlt = props.edges.some((e) => e.style === "alt");
	return (
		<>
			<div className="st-diagram">
				<Svg
					layout={layouts.landscape}
					orientation="landscape"
					title={props.title}
				/>
				<Svg
					layout={layouts.portrait}
					orientation="portrait"
					title={props.title}
				/>
				{props.legend && (
					<div className="st-legend">
						<span>
							<i />
							{props.legend.main}
						</span>
						{hasAlt && props.legend.alt && (
							<span>
								<i className="alt" />
								{props.legend.alt}
							</span>
						)}
					</div>
				)}
			</div>
			{props.steps && (
				<ol className="st-diagram-steps">
					{props.steps.map((step, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: the steps are a fixed list, and two may read the same
						<li key={i}>{step}</li>
					))}
				</ol>
			)}
			<ul className="st-sr st-diagram-edges">
				{props.edges.map((edge) => (
					<li key={`${edge.from}>${edge.to}`}>{edgeText(props, edge)}</li>
				))}
			</ul>
		</>
	);
}
