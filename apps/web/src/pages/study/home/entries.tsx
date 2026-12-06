// One row and one card for a study entry, shared by the home's lists and the
// Library (docs/designs/study-home.md, section 3). Start goes to the entry;
// the star is on every entry.

import type { EntryKind, EntryState, EntryView } from "@exporter/contract";
import { WhyChips } from "../items.tsx";
import { StarButton } from "./stars.tsx";
import { startHash } from "./start.ts";

const KIND_LABEL: Record<EntryKind, string> = {
	topic: "Topic page",
	cards: "Card deck",
	check: "Check",
	exercise: "Exercise",
	drill: "Incident drill",
	diagram: "Diagram",
	clip: "Video clip",
	playlist: "Playlist",
	reading: "Reading",
	warroom: "War room",
	sheet: "Night-before sheet",
};

const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];

/** The local date as YYYY-MM-DD (not UTC: the entries' days are local days). */
export function localToday(now: Date = new Date()): string {
	const month = String(now.getMonth() + 1).padStart(2, "0");
	const day = String(now.getDate()).padStart(2, "0");
	return `${now.getFullYear()}-${month}-${day}`;
}

function parts(day: string): { y: number; m: number; d: number } {
	const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
	return { y, m, d };
}

/** "4 December" (long) or "4 Dec". */
export function dayText(day: string, long = true): string {
	const { m, d } = parts(day);
	const month = MONTHS[m - 1] ?? "";
	return `${d} ${long ? month : month.slice(0, 3)}`;
}

/** Whole days from `day` to `today` (0 today, 1 yesterday). */
export function daysAgo(day: string, today: string): number {
	const a = parts(day);
	const b = parts(today);
	return Math.round(
		(Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86_400_000,
	);
}

function relative(day: string, today: string): string {
	const n = daysAgo(day, today);
	return n === 0 ? "today" : n === 1 ? "yesterday" : dayText(day, false);
}

/** "added today", "changed yesterday", "added 2 Dec". */
export function whenLabel(entry: EntryView, today: string): string {
	return entry.day > entry.addedDay
		? `changed ${relative(entry.day, today)}`
		: `added ${relative(entry.addedDay, today)}`;
}

export function kindLabel(entry: EntryView): string {
	const base = KIND_LABEL[entry.kind];
	return entry.subtype ? `${base} · ${entry.subtype}` : base;
}

export function startLabel(state: EntryState): string {
	return state === "inProgress"
		? "Continue"
		: state === "done"
			? "Again"
			: "Start";
}

/**
 * Why Start would lead to nothing to do, said instead of the button; null
 * when there is something to do.
 */
export function idleText(entry: EntryView): string | null {
	if (entry.off) return "Switched off on this server";
	if (entry.kind === "cards" && entry.count === 0) return "No cards";
	return null;
}

/** The state's badge text; none for a diagram not tried (it has nothing to try), nor for an idle entry. */
export function badgeOf(
	entry: EntryView,
): { text: string; tone: "new" | "due" | "prog" | "pass" } | null {
	if (idleText(entry)) return null;
	switch (entry.state) {
		case "new":
			return { text: "New", tone: "new" };
		case "notTried":
			return entry.kind === "diagram"
				? null
				: { text: "Not tried", tone: "new" };
		case "due":
			return {
				text: entry.due ? `${entry.due} due` : "Due",
				tone: "due",
			};
		case "inProgress":
			return { text: "In progress", tone: "prog" };
		case "done":
			return { text: "Done", tone: "pass" };
	}
}

function Badge({ entry }: { entry: EntryView }) {
	const badge = badgeOf(entry);
	return (
		badge && <span className={`st-ebadge ${badge.tone}`}>{badge.text}</span>
	);
}

type Common = {
	entry: EntryView;
	/** The local date, to say "added today"; defaults to now. */
	today?: string;
};

export function EntryRow({
	entry,
	today = localToday(),
	showSummary = false,
	showWhy = false,
	rank,
	reason,
}: Common & {
	/** The entry's own one line (the Library shows it). */
	showSummary?: boolean;
	showWhy?: boolean;
	/** The Hot list's place, 1 to 5. */
	rank?: number;
	/** A sentence the app wrote from numbers, under the title. */
	reason?: string;
}) {
	const href = startHash(entry.start);
	return (
		<li
			className={`st-entry-row${rank === undefined ? "" : " ranked"}`}
			data-id={entry.id}
		>
			{rank !== undefined && <span className="st-e-rank">{rank}</span>}
			<div className="st-e-body">
				<div className="st-e-line">
					<span className="st-e-kind">{kindLabel(entry)}</span>
					<Badge entry={entry} />
				</div>
				<h3 className="st-e-title">
					<a href={href}>{entry.title}</a>
				</h3>
				{showSummary && entry.summary && (
					<p className="st-e-sum">{entry.summary}</p>
				)}
				{reason && <p className="st-e-reason">{reason}</p>}
				<div className="st-e-meta">
					{entry.topic && (
						<span className="st-topic-chip">{entry.topic.title}</span>
					)}
					{showWhy && entry.why && <WhyChips chips={[entry.why]} />}
					<span>{whenLabel(entry, today)}</span>
					<span className="st-num">{entry.minutes} min</span>
				</div>
			</div>
			{idleText(entry) ? (
				<span className="st-e-quiet">{idleText(entry)}</span>
			) : (
				<a className="st-btn small st-e-start" href={href}>
					{startLabel(entry.state)}
				</a>
			)}
			<span className="st-e-star">
				<StarButton
					entryId={entry.id}
					title={entry.title}
					starred={entry.starred}
					entry={entry}
				/>
			</span>
		</li>
	);
}

export function EntryCard({
	entry,
	today = localToday(),
	showSummary = false,
}: Common & { showSummary?: boolean }) {
	const href = startHash(entry.start);
	return (
		<article className="st-entry-card" data-id={entry.id}>
			<div className="st-e-top">
				<span className="st-e-kind">{kindLabel(entry)}</span>
				<span className="st-e-star">
					<StarButton
						entryId={entry.id}
						title={entry.title}
						starred={entry.starred}
						entry={entry}
					/>
				</span>
			</div>
			<h3 className="st-e-title">
				<a href={href}>{entry.title}</a>
			</h3>
			<p className="st-e-sub">
				{[entry.topic?.title, showSummary ? whenLabel(entry, today) : null]
					.filter(Boolean)
					.join(" · ")}
			</p>
			{entry.progress && <p className="st-e-sub">{entry.progress}</p>}
			{showSummary && entry.summary && (
				<p className="st-e-sum">{entry.summary}</p>
			)}
			{entry.why && <WhyChips chips={[entry.why]} />}
			<div className="st-e-foot">
				{idleText(entry) ? (
					<span className="st-e-quiet">{idleText(entry)}</span>
				) : (
					<a className="st-btn small" href={href}>
						{startLabel(entry.state)}
					</a>
				)}
				<Badge entry={entry} />
				<span className="st-num">{entry.minutes} min</span>
			</div>
		</article>
	);
}
