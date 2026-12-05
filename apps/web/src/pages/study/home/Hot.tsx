// The topics worth the most, one entry each, with what the score is made of.

import type { StudyHome } from "@exporter/contract";
import { buildLibraryHash, NO_FILTERS } from "../libraryQuery.ts";
import { EntryRow } from "./entries.tsx";
import { EmptyNote, type Frame, Module } from "./Module.tsx";

type HotRow = StudyHome["hot"][number];

/** "in 9 of 14 applications · mastery 20% · score 5.7" ("in 1 of 1 application"). */
export function hotReason(row: HotRow): string {
	const parts = [
		row.activeCount > 0
			? `in ${row.inPlay} of ${row.activeCount} ${row.activeCount === 1 ? "application" : "applications"}`
			: null,
		row.mastery === null
			? "not studied"
			: `mastery ${Math.round(row.mastery * 100)}%`,
		`score ${Number(row.score.toFixed(1))}`,
	];
	return parts.filter(Boolean).join(" · ");
}

export function Hot({ home, frame }: { home: StudyHome; frame: Frame }) {
	return (
		<Module
			title="Hot"
			reason="Ranked by how many applications ask for the topic and how weak you are in it."
			{...frame}
		>
			{home.hot.length === 0 ? (
				<EmptyNote home={home}>Nothing ranked yet.</EmptyNote>
			) : (
				<>
					<ul className="st-entries">
						{home.hot.map((row, i) => (
							<EntryRow
								key={row.entry.id}
								entry={row.entry}
								today={home.today}
								rank={i + 1}
								reason={hotReason(row)}
							/>
						))}
					</ul>
					<div className="st-mod-foot">
						<span />
						<a href={buildLibraryHash({ ...NO_FILTERS, sort: "hot" })}>
							See all by score
						</a>
					</div>
				</>
			)}
		</Module>
	);
}
