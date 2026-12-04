// The study home (`#study`): one Start button with the 5, 12 and 30 minute
// choice and what each holds and the interview countdown, then the modular
// components in the saved order (`home/HomeModules.tsx`).

import type { StudyHome as Home } from "@exporter/contract";
import { useCallback, useEffect, useState } from "react";
import { client } from "../../client.ts";
import { LoadGate, useLoad } from "../../components/ui.tsx";
import { hashOf, navigate } from "../../route.ts";
import { HomeModules } from "./home/HomeModules.tsx";
import { READY_AT } from "./home/Readiness.tsx";
import { StarProvider } from "./home/stars.tsx";
import { ROUND_LABEL, roundWords } from "./interview.tsx";
import {
	clearSession,
	LENGTHS,
	loadMinutes,
	loadSession,
	MINUTES_KEY,
	type StoredSession,
} from "./session.ts";
import "./study.css";

const NUMBER_WORDS = [
	"Zero",
	"One",
	"Two",
	"Three",
	"Four",
	"Five",
	"Six",
	"Seven",
	"Eight",
	"Nine",
	"Ten",
	"Eleven",
	"Twelve",
];

function words(n: number): string {
	return NUMBER_WORDS[n] ?? String(n);
}

function plural(n: number, one: string, many = `${one}s`): string {
	return `${n} ${n === 1 ? one : many}`;
}

/** "Wednesday, 2 December" from `YYYY-MM-DD`. */
function longDate(day: string): string {
	const date = new Date(`${day}T12:00:00`);
	return Number.isNaN(date.getTime())
		? day
		: `${date.toLocaleDateString("en-GB", { weekday: "long" })}, ${date.toLocaleDateString("en-GB", { day: "numeric", month: "long" })}`;
}

/** Whole days from now until `iso`, at least 0. */
function daysUntil(iso: string, now: Date): number {
	return Math.max(0, Math.ceil((Date.parse(iso) - now.getTime()) / 86_400_000));
}

function inDays(days: number): string {
	return days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

export function StudyHome() {
	const load = useCallback(() => client.study.home({}), []);
	const home = useLoad(load);
	return (
		<div className="st-root">
			<div className="st-page">
				<StarProvider>
					<LoadGate loaded={home} what="study">
						{(data) => <HomeBody home={data} />}
					</LoadGate>
				</StarProvider>
			</div>
		</div>
	);
}

function HomeBody({ home }: { home: Home }) {
	const [now] = useState(() => new Date());
	const [minutes, setMinutes] = useState(() => loadMinutes(localStorage));
	const [stored, setStored] = useState<StoredSession | null>(() =>
		loadSession(localStorage, now),
	);
	const preview = home.previews[String(minutes) as "5" | "12" | "30"];
	const items =
		preview.cards +
		preview.clips +
		preview.checks +
		preview.handsOn +
		preview.drills +
		preview.readings +
		preview.stories +
		preview.probes;

	function choose(value: number) {
		setMinutes(value);
		localStorage.setItem(MINUTES_KEY, String(value));
	}
	function start() {
		if (items === 0) return;
		clearSession(localStorage);
		navigate(hashOf("study/session", { minutes }));
	}

	if (home.counts.pages === 0) {
		return (
			<>
				<section className="st-hero">
					<p className="st-greet">{longDate(home.today)}</p>
					<h1>Nothing to study yet.</h1>
					<p className="st-contains">
						Topic pages are written by the study update, or through MCP (
						<code>study.putPage</code>).
					</p>
					<div className="st-start-row">
						<button type="button" className="st-btn primary big" disabled>
							Start {minutes} minutes
						</button>
					</div>
				</section>
				<HomeModules home={home} />
			</>
		);
	}

	const interview = home.interview;
	const noDemand = home.topics.every((topic) => topic.demandCount === 0);
	const active = home.topics[0]?.activeCount ?? 0;
	const interviewTopics = interview
		? home.topics.filter((topic) =>
				topic.demand.some((d) => d.submissionId === interview.submissionId),
			)
		: [];
	const left = interviewTopics.filter((t) => (t.mastery ?? 0) < READY_AT);
	const weakestLeft = [...left].sort(
		(a, b) => (a.mastery ?? 0) - (b.mastery ?? 0),
	)[0];

	return (
		<>
			<section className="st-hero">
				<p className="st-greet">{longDate(home.today)}</p>
				<h1>
					{stored
						? "Pick up where you left off."
						: `${words(minutes)} minutes on what matters most.`}
				</h1>
				{home.debriefDue.map((due) => (
					<div key={`${due.submissionId}:${due.at}`}>
						<a className="st-nudge" href={`#study/debrief/${due.submissionId}`}>
							How did the {due.companyName} {roundWords(due.kind)} go?{" "}
							<span className="st-muted">Record what they asked</span>
						</a>
					</div>
				))}
				{interview && (
					<div>
						<span className="st-countdown">
							{interview.companyName} {interview.title},{" "}
							{interview.kind
								? `${ROUND_LABEL[interview.kind].toLowerCase()} `
								: ""}
							interview {inDays(daysUntil(interview.at, now))}
							{left.length > 0 && weakestLeft ? (
								<>
									:{" "}
									<a href={`#study/topic/${weakestLeft.slug}`}>
										{plural(left.length, "topic")} left
									</a>
								</>
							) : (
								": every topic ready"
							)}
						</span>
						<WarRoomLink submissionId={interview.submissionId} />
					</div>
				)}
				{stored ? (
					<div className="st-start-row">
						<a
							className="st-btn primary big"
							href={`${hashOf("study/session", { minutes: stored.minutes })}${stored.scope ? `&${stored.scope}` : ""}`}
						>
							Continue session (item {stored.index + 1} of {stored.items.length}
							)
						</a>
						<button
							type="button"
							className="st-btn"
							onClick={() => {
								clearSession(localStorage);
								setStored(null);
							}}
						>
							Start over
						</button>
					</div>
				) : (
					<StartRow
						minutes={minutes}
						choose={choose}
						start={start}
						disabled={items === 0}
					/>
				)}
				{!stored && (
					<>
						<p className="st-contains">
							{items === 0 ? (
								<CaughtUp nextDueAt={home.nextDueAt} />
							) : (
								<Contents preview={preview} />
							)}
						</p>
						<p className="st-hint-line">
							{noDemand
								? "No demand recorded yet: topics are ordered by your mastery alone."
								: interview
									? `Picked for the ${interview.companyName} interview first, then by demand across your ${plural(active, "application")}.`
									: `Picked by demand across your ${plural(active, "application")}. Set an interview on its application page or war room.`}
						</p>
					</>
				)}
			</section>

			<nav className="st-home-more" aria-label="Interview practice">
				<a href="#study/stories">
					<b>Story bank</b>
					<span>Your STAR stories, and Claude's drafts to review</span>
				</a>
				<a href="#study/library">
					<b>Library</b>
					<span>Every page, deck, check and drill, searchable</span>
				</a>
				<a href="#study/probes">
					<b>CV probes</b>
					<span>Questions your CV invites, to answer aloud</span>
				</a>
			</nav>

			<HomeModules home={home} />
		</>
	);
}

/** "War room" for the interview's company, once its submission says which. */
function WarRoomLink({ submissionId }: { submissionId: number }) {
	const load = useCallback(
		() => client.submissions.get({ id: submissionId }),
		[submissionId],
	);
	const submission = useLoad(load);
	const companyId = submission.data?.companyId ?? null;
	return (
		<span className="st-countdown-link">
			{companyId === null ? (
				<a href={`#submission/${submissionId}`}>The application</a>
			) : (
				<a href={`#study/company/${companyId}`}>War room →</a>
			)}
		</span>
	);
}

function StartRow({
	minutes,
	choose,
	start,
	disabled,
}: {
	minutes: number;
	choose: (value: number) => void;
	start: () => void;
	disabled: boolean;
}) {
	useEffect(() => {
		function onKey(event: KeyboardEvent) {
			if (event.key !== "Enter" || event.metaKey || event.ctrlKey) return;
			if (document.activeElement !== document.body) return;
			start();
		}
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [start]);
	return (
		<div className="st-start-row">
			<button
				type="button"
				className="st-btn primary big"
				disabled={disabled}
				onClick={start}
			>
				Start {minutes} minutes <kbd className="st-kbd">⏎</kbd>
			</button>
			<fieldset className="st-seg">
				<legend className="st-sr">Session length</legend>
				{LENGTHS.map((value) => (
					<button
						key={value}
						type="button"
						aria-pressed={value === minutes}
						onClick={() => choose(value)}
					>
						{value} min
					</button>
				))}
			</fieldset>
		</div>
	);
}

function Contents({ preview }: { preview: Home["previews"]["12"] }) {
	const parts = [
		preview.cards > 0 ? plural(preview.cards, "card") : null,
		// Video items: clips and playlist parts.
		preview.clips > 0 ? plural(preview.clips, "video") : null,
		preview.checks > 0 ? plural(preview.checks, "check") : null,
		preview.handsOn > 0 ? plural(preview.handsOn, "hands-on exercise") : null,
		preview.drills > 0 ? plural(preview.drills, "drill") : null,
		preview.readings > 0 ? plural(preview.readings, "reading") : null,
		preview.stories > 0 ? plural(preview.stories, "story", "stories") : null,
		preview.probes > 0 ? plural(preview.probes, "CV probe") : null,
	].filter((p): p is string => p !== null);
	return (
		<>
			{parts.map((part, i) => (
				<span key={part}>
					{i > 0 ? (i === parts.length - 1 ? " and " : ", ") : ""}
					<b>{part}</b>
				</span>
			))}
			<span className="st-muted">
				, about {Math.round(preview.minutes)} min
			</span>
		</>
	);
}

/** "All caught up. Next card due Thu 09:00." */
function CaughtUp({ nextDueAt }: { nextDueAt: string | null }) {
	return (
		<>
			All caught up.
			{nextDueAt
				? ` Next card due ${new Date(nextDueAt).toLocaleString("en-GB", {
						weekday: "short",
						hour: "2-digit",
						minute: "2-digit",
					})}.`
				: ""}
		</>
	);
}
