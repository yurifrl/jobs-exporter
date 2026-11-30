import { useEffect, useRef, useState } from "react";

/**
 * A page the app rendered (the CV, the cover letter) in a frame of its own
 * (`srcdoc`), so no style of the app reaches it and none of its style leaks
 * out. The frame allows no scripts.
 */

/**
 * An A4 page at 96 dpi, in pixels: the shortest a page shows, so a page with
 * little text still shows as one sheet of paper.
 */
const PAGE_HEIGHT = 1123;

/** The page at its own width, as tall as its content, and never less than A4. */
export function PageFrame({
	html,
	width,
	title,
	onHeight,
}: {
	html: string;
	width: number;
	title: string;
	onHeight?: (height: number) => void;
}) {
	const frame = useRef<HTMLIFrameElement>(null);
	const [height, setHeight] = useState(PAGE_HEIGHT);

	function measure() {
		const doc = frame.current?.contentDocument;
		if (doc?.documentElement) {
			const next = Math.max(
				doc.documentElement.scrollHeight,
				doc.body?.scrollHeight ?? 0,
				PAGE_HEIGHT,
			);
			setHeight(next);
			onHeight?.(next);
		}
	}

	return (
		<iframe
			ref={frame}
			title={title}
			className="page-frame"
			srcDoc={html}
			sandbox="allow-same-origin"
			style={{ width, height }}
			onLoad={measure}
		/>
	);
}

/**
 * The page scaled down to the width of `className`'s box (never up), with the
 * box measured again as the window changes.
 */
export function ScaledPage({
	html,
	width,
	title,
	className,
}: {
	html: string;
	width: number;
	title: string;
	className: string;
}) {
	const box = useRef<HTMLDivElement>(null);
	const [available, setAvailable] = useState(372);
	const [height, setHeight] = useState(PAGE_HEIGHT);

	useEffect(() => {
		const element = box.current;
		if (!element) {
			return;
		}
		const watch = new ResizeObserver(() =>
			setAvailable(element.clientWidth - 24),
		);
		watch.observe(element);
		return () => watch.disconnect();
	}, []);

	const scale = Math.min(1, Math.max(0.1, available / width));

	return (
		<div className={className} ref={box}>
			<div style={{ width: width * scale, height: height * scale }}>
				<div
					style={{
						width,
						transform: `scale(${scale})`,
						transformOrigin: "top left",
					}}
				>
					<PageFrame
						html={html}
						width={width}
						title={title}
						onHeight={setHeight}
					/>
				</div>
			</div>
		</div>
	);
}
