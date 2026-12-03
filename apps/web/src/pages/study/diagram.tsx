// A flow diagram (ST4): both orientations computed by `layoutDiagram` from
// the one set of props, drawn as two inline SVGs at their own size (never
// smaller, so no text is under 12 px). The portrait one shows unless the
// diagram's own column holds the landscape one whole: a container query
// written for this diagram, with its landscape width as the threshold. Each
// SVG keeps its viewBox's aspect ratio, so nothing moves after the first
// paint. A visually hidden list of the edges says the same for a screen
// reader.

import {
	DIAGRAM_BOX_PAD,
	DIAGRAM_TEXT,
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

type Wire = DiagramLayout["wires"][number];

/** How much bigger than its own size a portrait drawing may be drawn in a wide column. */
const PORTRAIT_GROWTH = 1.25;

/** Lines of text centred in a rectangle, one `<text>` per line. */
function Lines({
	lines,
	x,
	top,
	line,
	size,
	className,
	keyPrefix,
}: {
	lines: string[];
	x: number;
	top: number;
	line: number;
	size: number;
	className?: string;
	keyPrefix: string;
}) {
	return lines.map((text, i) => (
		<text
			// biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines in order
			key={`${keyPrefix}${i}`}
			className={className}
			x={x}
			y={top + line * i + line / 2}
			fontSize={size}
			dominantBaseline="central"
			textAnchor="middle"
		>
			{text}
		</text>
	));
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
	const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
	const main = `${id}-main`;
	const alt = `${id}-alt`;
	const T = DIAGRAM_TEXT;
	// Drawn at its own size or larger, never smaller, so no text is under 12 px.
	const size =
		orientation === "landscape"
			? { minWidth: `${layout.width}px`, maxWidth: `${layout.width}px` }
			: {
					minWidth: `${layout.width}px`,
					maxWidth: `${Math.round(layout.width * PORTRAIT_GROWTH)}px`,
				};
	const label = (wire: Wire) => {
		if (!wire.label) return null;
		const { x, y, w, h, lines } = wire.label;
		return (
			<g key={`${wire.from}>${wire.to}:label`} className="st-wire-label">
				<rect x={x} y={y} width={w} height={h} rx="5" />
				<Lines
					lines={lines}
					x={x + w / 2}
					top={y + (h - lines.length * T.wire.line) / 2}
					line={T.wire.line}
					size={T.wire.size}
					keyPrefix="w"
				/>
			</g>
		);
	};
	return (
		<svg
			className={`st-diagram-svg ${orientation}`}
			viewBox={`0 0 ${layout.width} ${layout.height}`}
			style={{ aspectRatio: `${layout.width} / ${layout.height}`, ...size }}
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
				</g>
			))}
			{layout.boxes.map((box) => {
				const textHeight =
					T.label.line * box.label.length +
					(box.note.length
						? DIAGRAM_BOX_PAD.gap + T.note.line * box.note.length
						: 0);
				const top = box.y + (box.h - textHeight) / 2;
				const cx = box.x + box.w / 2;
				return (
					<g
						key={box.key}
						className={box.emphasis ? "st-node emphasis" : "st-node"}
						data-node={box.key}
					>
						<rect x={box.x} y={box.y} width={box.w} height={box.h} rx="9" />
						<Lines
							lines={box.label}
							className="st-t"
							x={cx}
							top={top}
							line={T.label.line}
							size={T.label.size}
							keyPrefix="l"
						/>
						<Lines
							lines={box.note}
							className="st-s"
							x={cx}
							top={top + T.label.line * box.label.length + DIAGRAM_BOX_PAD.gap}
							line={T.note.line}
							size={T.note.size}
							keyPrefix="n"
						/>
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
			{layout.wires.map(label)}
			{layout.wires.map((wire) =>
				wire.step ? (
					<g key={`${wire.from}>${wire.to}:step`} className="st-step">
						<circle cx={wire.step.x} cy={wire.step.y} r={wire.step.r} />
						<text
							x={wire.step.x}
							y={wire.step.y}
							fontSize={T.step.size}
							dominantBaseline="central"
							textAnchor="middle"
						>
							{wire.step.n}
						</text>
					</g>
				) : null,
			)}
			{/* Zone names last, on the panel colour, so no wire runs through them. */}
			{layout.zones.map((zone) => (
				<g key={`${zone.key}:head`} className="st-zone-head">
					<rect
						className="st-zone-plate"
						x={zone.head.x - 4}
						y={zone.head.y}
						width={zone.head.w + 8}
						height={zone.head.h}
						rx="4"
					/>
					{zone.lines.map((line, i) => (
						<text
							// biome-ignore lint/suspicious/noArrayIndexKey: wrapped lines in order
							key={i}
							className="st-zone-name"
							x={zone.head.x}
							y={zone.head.y + T.zone.line * i + T.zone.line / 2}
							fontSize={T.zone.size}
							dominantBaseline="central"
						>
							{line}
						</text>
					))}
				</g>
			))}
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
	// The landscape drawing shows only where the diagram's own column holds
	// it at full size; the threshold is the drawing's width, so it is set
	// here, for this diagram, before the first paint.
	const scope = useId().replace(/[^a-zA-Z0-9_-]/g, "");
	const sel = `.st-diagram[data-diagram="${scope}"]`;
	const css = `@container (min-width: ${layouts.landscape.width}px) { ${sel} > .st-diagram-svg.landscape { display: block; } ${sel} > .st-diagram-svg.portrait { display: none; } }`;
	return (
		<>
			<div className="st-diagram" data-diagram={scope}>
				<style>{css}</style>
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
