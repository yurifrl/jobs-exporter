// What Yuri starred: the server's list, kept in step with the stars given on
// this page (the shared star store), first four, the rest in the Library.

import type { StudyHome } from "@exporter/contract";
import { buildLibraryHash, NO_FILTERS } from "../libraryQuery.ts";
import { EntryRow } from "./entries.tsx";
import { type Frame, Module } from "./Module.tsx";
import { useStarredEntries } from "./stars.tsx";

const SHOWN = 4;

export function Starred({ home, frame }: { home: StudyHome; frame: Frame }) {
	const starred = useStarredEntries(home.starred);
	return (
		<Module
			title="Starred"
			reason="What you starred, kept here until you unstar it."
			{...frame}
		>
			{starred.length === 0 ? (
				<p className="st-mod-empty">
					Nothing starred yet. Star any entry, here or in the Library, and it
					stays on this list until you unstar it.
				</p>
			) : (
				<>
					<ul className="st-entries">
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
		</Module>
	);
}
