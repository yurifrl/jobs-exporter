// What the user starred: the server's list, kept in step with the stars given on
// this page (the shared star store), first four, the rest in the Library.
// Unstarring a row here removes it, so focus moves to the next row's star
// (or the one before, else the heading) instead of falling to the page,
// where a following Enter would start a session.

import type { StudyHome } from "@exporter/contract";
import { useLayoutEffect, useRef } from "react";
import { buildLibraryHash, NO_FILTERS } from "../libraryQuery.ts";
import { EntryRow } from "./entries.tsx";
import { type Frame, Module } from "./Module.tsx";
import { useStarredEntries } from "./stars.tsx";

const SHOWN = 4;

export function Starred({ home, frame }: { home: StudyHome; frame: Frame }) {
	const starred = useStarredEntries(home.starred);
	const box = useRef<HTMLDivElement>(null);
	/** The row whose star was just switched off here, until focus has moved. */
	const unstarred = useRef<number | null>(null);

	function onClickCapture(event: React.MouseEvent) {
		const star = (event.target as Element).closest("button.st-star");
		const row = star?.closest("li");
		if (!star || !row || star.getAttribute("aria-pressed") !== "true") return;
		unstarred.current = [...(row.parentElement?.children ?? [])].indexOf(row);
	}

	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the list changes
	useLayoutEffect(() => {
		const i = unstarred.current;
		if (i === null) return;
		unstarred.current = null;
		const stars = [
			...(box.current?.querySelectorAll<HTMLElement>("li button.st-star") ??
				[]),
		];
		const heading = box.current
			?.closest("section")
			?.querySelector<HTMLElement>("h2");
		(stars[i] ?? stars[i - 1] ?? heading)?.focus();
	}, [starred]);

	return (
		<Module
			title="Starred"
			reason="What you starred, kept here until you unstar it."
			{...frame}
		>
			<div ref={box}>
				{starred.length === 0 ? (
					<p className="st-mod-empty">
						Nothing starred yet. Star any entry, here or in the Library, and it
						stays on this list until you unstar it.
					</p>
				) : (
					<>
						<ul className="st-entries" onClickCapture={onClickCapture}>
							{starred.slice(0, SHOWN).map((entry) => (
								<EntryRow key={entry.id} entry={entry} today={home.today} />
							))}
						</ul>
						{starred.length > SHOWN && (
							<div className="st-mod-foot">
								<span />
								<a href={buildLibraryHash({ ...NO_FILTERS, starred: true })}>
									See all {starred.length} starred
								</a>
							</div>
						)}
					</>
				)}
			</div>
		</Module>
	);
}
