// A tile per kind of entry, each opening the Library on that kind.

import type { StudyHome } from "@exporter/contract";
import { buildLibraryHash, GROUP_LABEL, NO_FILTERS } from "../libraryQuery.ts";
import { type Frame, hasNoEntries, Module, NOTHING_YET } from "./Module.tsx";

type Kind = StudyHome["byKind"][number];

function status(k: Kind): string {
	if (k.total === 0) return "nothing yet";
	const parts = [
		k.new > 0 ? `${k.new} new` : null,
		k.due > 0 ? `${k.due} due` : null,
	].filter(Boolean);
	if (parts.length > 0) return parts.join(" · ");
	if (k.done === k.total) return "all done";
	// Nothing new or due and not all done: a blank line keeps the tiles even.
	return k.done > 0 ? `${k.done} done` : "\u00a0";
}

export function ByKind({ home, frame }: { home: StudyHome; frame: Frame }) {
	return (
		<Module
			title="By kind"
			reason="Everything the update runs have written, by what it is."
			{...frame}
		>
			{hasNoEntries(home) ? (
				<p className="st-mod-empty">{NOTHING_YET}</p>
			) : (
				<nav className="st-kind-tiles" aria-label="Entries by kind">
					{home.byKind.map((k) => (
						<a
							key={k.group}
							href={buildLibraryHash({ ...NO_FILTERS, kind: k.group })}
						>
							<b>{k.total}</b>
							<span>{GROUP_LABEL[k.group]}</span>
							<small>{status(k)}</small>
						</a>
					))}
				</nav>
			)}
			<div className="st-mod-foot">
				<a href="#study/stories">Story bank</a>
				<a href="#study/probes">CV probes</a>
			</div>
		</Module>
	);
}
