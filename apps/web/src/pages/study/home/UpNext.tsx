// A carousel of what to pick up: in progress, then due, then not tried. A
// CSS scroll-snap rail (swipe, focusable, arrow keys), prev/next buttons and
// the position as text; no autoplay.

import type { StudyHome } from "@exporter/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { buildLibraryHash, NO_FILTERS } from "../libraryQuery.ts";
import { type CarouselPosition, carouselPosition } from "./carousel.ts";
import { EntryCard } from "./entries.tsx";
import { EmptyNote, type Frame, Module } from "./Module.tsx";

function measure(rail: HTMLElement, count: number): CarouselPosition {
	const card = rail.firstElementChild as HTMLElement | null;
	const gap = Number.parseFloat(getComputedStyle(rail).columnGap) || 0;
	return carouselPosition({
		scrollLeft: rail.scrollLeft,
		clientWidth: rail.clientWidth,
		scrollWidth: rail.scrollWidth,
		cardWidth: card?.offsetWidth ?? 0,
		gap,
		count,
	});
}

function Rail({
	home,
	entries,
	onPosition,
	railRef,
}: {
	home: StudyHome;
	entries: StudyHome["upNext"];
	onPosition: (p: CarouselPosition) => void;
	railRef: React.RefObject<HTMLElement | null>;
}) {
	const frame = useRef(0);
	const update = useCallback(() => {
		const rail = railRef.current;
		if (rail) onPosition(measure(rail, entries.length));
	}, [railRef, onPosition, entries.length]);

	useEffect(() => {
		update();
		const rail = railRef.current;
		const onScroll = () => {
			if (frame.current) return;
			frame.current = requestAnimationFrame(() => {
				frame.current = 0;
				update();
			});
		};
		rail?.addEventListener("scroll", onScroll, { passive: true });
		window.addEventListener("resize", update);
		const observer =
			typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
		if (rail && observer) observer.observe(rail);
		return () => {
			rail?.removeEventListener("scroll", onScroll);
			window.removeEventListener("resize", update);
			observer?.disconnect();
			if (frame.current) cancelAnimationFrame(frame.current);
			frame.current = 0;
		};
	}, [railRef, update]);

	return (
		<section
			className="st-rail"
			ref={railRef}
			// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be keyboard reachable
			tabIndex={0}
			aria-label="Continue and up next"
			onKeyDown={(event) => {
				if (event.target !== event.currentTarget) return;
				if (event.key === "ArrowRight") {
					event.preventDefault();
					scrollOne(event.currentTarget, 1);
				} else if (event.key === "ArrowLeft") {
					event.preventDefault();
					scrollOne(event.currentTarget, -1);
				}
			}}
		>
			{entries.map((entry) => (
				<EntryCard key={entry.id} entry={entry} today={home.today} />
			))}
		</section>
	);
}

/** Scrolls by one card (or one view when the card's width is unknown). */
function scrollOne(rail: HTMLElement, dir: -1 | 1) {
	const card = rail.firstElementChild as HTMLElement | null;
	const gap = Number.parseFloat(getComputedStyle(rail).columnGap) || 0;
	const step = (card?.offsetWidth ?? 0) + gap || rail.clientWidth;
	const reduced =
		typeof matchMedia === "function" &&
		matchMedia("(prefers-reduced-motion: reduce)").matches;
	rail.scrollBy({ left: dir * step, behavior: reduced ? "auto" : "smooth" });
}

export function UpNext({ home, frame }: { home: StudyHome; frame: Frame }) {
	const entries = home.upNext;
	const railRef = useRef<HTMLElement>(null);
	const [pos, setPos] = useState<CarouselPosition>({
		first: Math.min(1, entries.length),
		last: entries.length,
		atStart: true,
		atEnd: entries.length <= 1,
	});
	const arrows =
		entries.length > 0 ? (
			<div className="st-rail-arrows">
				<button
					type="button"
					className="st-ibtn st-rail-btn"
					aria-label="Previous cards"
					disabled={pos.atStart}
					onClick={() => railRef.current && scrollOne(railRef.current, -1)}
				>
					<svg viewBox="0 0 24 24" aria-hidden="true">
						<path d="M14.5 6l-6 6 6 6" />
					</svg>
				</button>
				<button
					type="button"
					className="st-ibtn st-rail-btn"
					aria-label="Next cards"
					disabled={pos.atEnd}
					onClick={() => railRef.current && scrollOne(railRef.current, 1)}
				>
					<svg viewBox="0 0 24 24" aria-hidden="true">
						<path d="M9.5 6l6 6-6 6" />
					</svg>
				</button>
			</div>
		) : undefined;
	return (
		<Module
			title="Continue and up next"
			reason="What you left half done, what is due, and what you have not tried."
			action={arrows}
			{...frame}
		>
			{entries.length === 0 ? (
				<EmptyNote home={home}>
					Nothing to continue: everything is done.
				</EmptyNote>
			) : (
				<>
					<Rail
						home={home}
						entries={entries}
						onPosition={setPos}
						railRef={railRef}
					/>
					<div className="st-mod-foot">
						<span className="st-rail-pos" aria-live="polite">
							{pos.first === pos.last
								? `${pos.first} of ${entries.length}`
								: `${pos.first}–${pos.last} of ${entries.length}`}
						</span>
						<a href={buildLibraryHash({ ...NO_FILTERS, sort: "due" })}>
							Everything due and in progress
						</a>
					</div>
				</>
			)}
		</Module>
	);
}
