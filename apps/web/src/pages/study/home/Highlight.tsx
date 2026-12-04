// The one entry worth the most now, with the sentences the app wrote from
// numbers. Start/Continue/Again and the star are the entry's own.

import type { StudyHome } from "@exporter/contract";
import { WhyChips } from "../items.tsx";
import { badgeOf, kindLabel, startLabel, whenLabel } from "./entries.tsx";
import { EmptyNote, type Frame, Module } from "./Module.tsx";
import { StarButton } from "./stars.tsx";
import { startHash } from "./start.ts";

export function Highlight({ home, frame }: { home: StudyHome; frame: Frame }) {
	const hl = home.highlight;
	const entry = hl?.entry;
	const badge = entry ? badgeOf(entry) : null;
	return (
		<Module
			title="Highlight"
			reason="The one thing worth the most right now."
			{...frame}
		>
			{hl && entry ? (
				<article className="st-hl" data-id={entry.id}>
					<div className="st-e-line">
						<span className="st-e-kind">{kindLabel(entry)}</span>
						{badge && (
							<span className={`st-ebadge ${badge.tone}`}>{badge.text}</span>
						)}
						{entry.topic && (
							<span className="st-topic-chip">{entry.topic.title}</span>
						)}
					</div>
					<h3 className="st-hl-title">
						<a href={startHash(entry.start)}>{entry.title}</a>
					</h3>
					{hl.reasons.map((reason) => (
						<p key={reason} className="st-hl-why">
							{reason}
						</p>
					))}
					{entry.summary && <p className="st-hl-what">{entry.summary}</p>}
					{entry.why && <WhyChips chips={[entry.why]} />}
					<div className="st-hl-act">
						<a className="st-btn primary big" href={startHash(entry.start)}>
							{startLabel(entry.state)}
						</a>
						<span className="st-muted st-num">
							{entry.minutes} min · {whenLabel(entry, home.today)}
						</span>
						<span className="st-spacer" />
						<StarButton
							entryId={entry.id}
							title={entry.title}
							starred={entry.starred}
							entry={entry}
						/>
					</div>
				</article>
			) : (
				<EmptyNote home={home}>
					Nothing to highlight: everything is done.
				</EmptyNote>
			)}
		</Module>
	);
}
