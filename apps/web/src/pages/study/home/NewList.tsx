// The latest update day's entries. "See all new" opens the Library from that
// day on (`since=<day>`), which holds the added and the changed alike; `new=1`
// would leave out the ones already tried.

import type { StudyHome } from "@exporter/contract";
import { buildLibraryHash, NO_FILTERS } from "../libraryQuery.ts";
import { daysAgo, dayText, EntryRow } from "./entries.tsx";
import { EmptyNote, type Frame, Module } from "./Module.tsx";

function dayLabel(day: string, today: string): string {
	const ago = daysAgo(day, today);
	const text = dayText(day);
	return ago === 0
		? `Today · ${text}`
		: ago === 1
			? `Yesterday · ${text}`
			: text;
}

export function NewList({ home, frame }: { home: StudyHome; frame: Frame }) {
	const { day, added, changed, entries } = home.new;
	return (
		<Module
			title="New"
			reason="Added or changed on the latest update day."
			{...frame}
		>
			{entries.length === 0 ? (
				<EmptyNote home={home}>Nothing new on the latest update day.</EmptyNote>
			) : (
				<>
					<ul className="st-entries">
						{entries.map((entry) => (
							<EntryRow key={entry.id} entry={entry} today={home.today} />
						))}
					</ul>
					<div className="st-mod-foot">
						<span className="st-muted">
							{day ? `${dayLabel(day, home.today)} · ` : ""}
							{added} added, {changed} changed
						</span>
						{day && (
							<a href={buildLibraryHash({ ...NO_FILTERS, since: day })}>
								See all new
							</a>
						)}
					</div>
				</>
			)}
		</Module>
	);
}
