// Stories and CV probes (ST6), shared by the session player, the war room,
// the story bank and the probes page: the story card, and the two practice
// items. Practice is self-graded: a timer that counts down and never stops
// the user, then the points as a checklist (its space held from the start, so
// revealing it moves nothing), then nailed, shaky or blanked, suggested
// from the ticks and changeable. Saving calls `study.practice` once.

import type {
	Chip,
	Outcome,
	ProbeView,
	SessionItem,
	StoryView,
} from "@exporter/contract";
import {
	type ReactNode,
	type Ref,
	useEffect,
	useImperativeHandle,
	useRef,
	useState,
} from "react";
import { describeError } from "../../client.ts";
import { type ItemHandle, WhyChips } from "./items.tsx";
import { clock, type Phase, suggestedOutcome } from "./session.ts";

/** The four STAR parts, in order: a story's checklist. */
export const STAR = [
	["situation", "Situation"],
	["task", "Task"],
	["action", "Action"],
	["result", "Result"],
] as const;

export const OUTCOME_LABEL: Record<Outcome, string> = {
	nailed: "Nailed",
	shaky: "Shaky",
	blanked: "Blanked",
};

const OUTCOME_KEY: Record<Outcome, string> = {
	nailed: "N",
	shaky: "S",
	blanked: "B",
};

const OUTCOMES: readonly Outcome[] = ["nailed", "shaky", "blanked"];

/** "customer-focus" → "customer focus". */
export function competencyLabel(value: string): string {
	return value.replace(/-/g, " ");
}

/** "3 days ago", "today". */
function daysAgo(iso: string, now: Date): string {
	const days = Math.floor((now.getTime() - Date.parse(iso)) / 86_400_000);
	return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
}

/** "Last told: shaky, 3 days ago", or nothing before the first practice. */
export function LastLine({
	last,
	verb,
}: {
	last: { outcome: Outcome; at: string } | null;
	verb: string;
}) {
	if (last === null) return null;
	return (
		<span className={`st-last-practice ${last.outcome}`}>
			Last {verb}: {last.outcome}, {daysAgo(last.at, new Date())}
		</span>
	);
}

// Story card -------------------------------------------------------------

/**
 * A reviewed story, as the war room, the sheet and the story bank draw it:
 * its title, the CV item it stands on, the four STAR parts (each to one line
 * when compact) and what it shows.
 */
export function StoryCard({
	story,
	picked = false,
	cvLabel,
	compact = false,
	children,
}: {
	story: StoryView;
	picked?: boolean;
	cvLabel?: string | null;
	compact?: boolean;
	children?: ReactNode;
}) {
	return (
		<article className={compact ? "st-story compact" : "st-story"}>
			<div className="st-story-head">
				<h3>{story.title}</h3>
				{picked && <span className="st-badge">picked for the round</span>}
			</div>
			{cvLabel && <p className="st-story-cv">CV: {cvLabel}</p>}
			<dl className="st-star">
				{STAR.map(([key, label]) => (
					<div key={key}>
						<dt>{label}</dt>
						<dd>{story[key]}</dd>
					</div>
				))}
			</dl>
			<div className="st-tags">
				{story.competencies.map((c) => (
					<span key={c} className="st-tag">
						{competencyLabel(c)}
					</span>
				))}
			</div>
			{children}
		</article>
	);
}

// Practice ---------------------------------------------------------------

export type Practised = {
	outcome: Outcome;
	covered: number[];
	durationMs: number;
};

/** Records a practice; the session passes its ID, a page passes none. */
export type SubmitPractice = (practised: Practised) => Promise<void>;

type PracticeProps = {
	mode: "session" | "page";
	why: readonly Chip[];
	submit: SubmitPractice;
	/** After the practice is saved: the player moves on, a page closes it. */
	onDone: (practised: Practised) => void;
	onPhase?: (phase: Phase) => void;
	ref?: Ref<ItemHandle>;
};

/** The longest a practice may say it took (the API's cap). */
const MAX_MS = 1_800_000;

function Practice({
	kindLabel,
	timerLabel,
	head,
	prompt,
	points,
	revealLabel,
	seconds,
	last,
	mode,
	why,
	submit,
	onDone,
	onPhase,
	ref,
}: PracticeProps & {
	kindLabel: string;
	timerLabel: string;
	head?: ReactNode;
	prompt: ReactNode;
	points: { label?: string; text: string }[];
	revealLabel: string;
	seconds: number;
	last: ReactNode;
}) {
	const startedAt = useRef(Date.now());
	const [now, setNow] = useState(() => Date.now());
	const [revealedAt, setRevealedAt] = useState<number | null>(null);
	const [ticked, setTicked] = useState<number[]>([]);
	const [chosen, setChosen] = useState<Outcome | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const sent = useRef(false);
	const revealed = revealedAt !== null;
	const suggested = suggestedOutcome(ticked.length, points.length);
	const outcome = chosen ?? suggested;

	// The clock runs until the checklist shows, then holds the telling's time.
	useEffect(() => {
		if (revealed) return;
		const timer = setInterval(() => setNow(Date.now()), 250);
		return () => clearInterval(timer);
	}, [revealed]);

	// The reveal button hides itself, so focus moves to the checklist itself (not
	// a button: Enter and Space on a focused button would not reach the keys).
	const pointsList = useRef<HTMLOListElement>(null);
	useEffect(() => {
		if (revealed) pointsList.current?.focus();
	}, [revealed]);

	const elapsed = Math.floor(((revealedAt ?? now) - startedAt.current) / 1000);
	const left = seconds - elapsed;

	function reveal() {
		if (revealed) return;
		setRevealedAt(Date.now());
		onPhase?.("answered");
	}
	function tick(index: number) {
		if (!revealed || index < 0 || index >= points.length) return;
		setTicked((list) =>
			list.includes(index)
				? list.filter((i) => i !== index)
				: [...list, index].sort((a, b) => a - b),
		);
	}
	function rate(value: Outcome) {
		if (revealed) setChosen(value);
	}
	async function save() {
		if (!revealed || sent.current) return;
		sent.current = true;
		setBusy(true);
		setError(null);
		const practised: Practised = {
			outcome,
			covered: ticked,
			durationMs: Math.min(MAX_MS, Date.now() - startedAt.current),
		};
		try {
			await submit(practised);
			onDone(practised);
		} catch (e) {
			sent.current = false;
			setBusy(false);
			setError(`The practice was not recorded: ${describeError(e)}`);
		}
	}

	useImperativeHandle(ref, () => ({
		act: (action) => {
			if (action.type === "reveal") reveal();
			if (action.type === "tick") tick(action.index);
			if (action.type === "rate") rate(action.outcome);
			if (action.type === "continue") void save();
		},
	}));

	const over = left < 0;
	const fill = Math.min(1, elapsed / seconds);

	return (
		<section
			className={`st-item st-pr ${mode}${revealed ? " revealed" : ""}`}
			aria-label={kindLabel}
		>
			<div className="st-item-kind">
				<span className="st-kind-label">{kindLabel}</span>
				<span
					className={over ? "st-timer over" : "st-timer"}
					role="timer"
					aria-label={timerLabel}
				>
					<span className="st-timer-track" aria-hidden="true">
						<i style={{ transform: `scaleX(${fill})` }} />
					</span>
					<span className="st-num">
						{over ? `+${clock(-left)} over` : `${clock(left)} left`}
					</span>
				</span>
			</div>
			{head}
			<h2 className="st-pr-prompt">{prompt}</h2>
			<p className="st-pr-last st-small">{last}</p>
			<WhyChips chips={why} />
			<ol
				className="st-pr-points"
				aria-hidden={!revealed}
				ref={pointsList}
				tabIndex={-1}
			>
				{points.map((point, i) => (
					<li key={`${point.label ?? ""}:${point.text}`}>
						<button
							type="button"
							aria-pressed={ticked.includes(i)}
							disabled={!revealed || busy}
							tabIndex={revealed ? 0 : -1}
							onClick={() => tick(i)}
						>
							<span className="st-pr-box" aria-hidden="true">
								{ticked.includes(i) ? "✓" : ""}
							</span>
							<span className="st-pr-text">
								{point.label && <b>{point.label}</b>}
								<span>{point.text}</span>
							</span>
							<kbd className="st-kbd">{i + 1}</kbd>
						</button>
					</li>
				))}
			</ol>
			<fieldset className="st-pr-grades" aria-hidden={!revealed}>
				<legend>
					How did it go?{" "}
					<span className="st-muted">
						{chosen === null || chosen === suggested
							? "suggested from your ticks"
							: `your grade (the ticks suggest ${suggested})`}
					</span>
				</legend>
				<div className="st-pr-seg">
					{OUTCOMES.map((value) => (
						<button
							key={value}
							type="button"
							className={value}
							aria-pressed={outcome === value}
							disabled={!revealed || busy}
							tabIndex={revealed ? 0 : -1}
							onClick={() => rate(value)}
						>
							{OUTCOME_LABEL[value]}{" "}
							<kbd className="st-kbd">{OUTCOME_KEY[value]}</kbd>
						</button>
					))}
				</div>
			</fieldset>
			{error !== null && (
				<p className="st-error" role="alert">
					{error}
				</p>
			)}
			<div className="st-actions st-dock">
				<span className="st-keyhint">
					{revealed ? (
						<>
							<kbd className="st-kbd">1</kbd>–
							<kbd className="st-kbd">{points.length}</kbd> tick ·{" "}
							<kbd className="st-kbd">⏎</kbd> save
						</>
					) : (
						<>
							<kbd className="st-kbd">space</kbd> show the checklist
						</>
					)}
				</span>
				<span className="st-spacer" />
				<span className="st-slot">
					<button
						type="button"
						className="st-btn primary"
						hidden={revealed}
						onClick={reveal}
					>
						{revealLabel}
					</button>
					<button
						type="button"
						className="st-btn primary"
						hidden={!revealed}
						disabled={busy}
						onClick={() => void save()}
					>
						{busy ? "Saving…" : `Save · ${outcome}`}
					</button>
				</span>
			</div>
		</section>
	);
}

type StoryItemData = Extract<SessionItem, { kind: "story" }>;
type ProbeItemData = Extract<SessionItem, { kind: "probe" }>;

/** "Tell it in two minutes": a reviewed story, told aloud, then ticked. */
export function StoryItem({
	story,
	picked,
	last,
	...rest
}: PracticeProps & {
	story: StoryView;
	picked: StoryItemData["picked"];
	last: StoryItemData["last"];
}) {
	return (
		<Practice
			{...rest}
			kindLabel="Story · tell it in two minutes"
			timerLabel="Two minutes to tell the story"
			seconds={120}
			head={
				<div className="st-tags st-pr-tags">
					{picked && <span className="st-badge">picked for the round</span>}
					{story.competencies.map((c) => (
						<span key={c} className="st-tag">
							{competencyLabel(c)}
						</span>
					))}
				</div>
			}
			prompt={story.title}
			last={<LastLine last={last} verb="told" />}
			revealLabel="Show the checklist"
			points={STAR.map(([key, label]) => ({ label, text: story[key] }))}
		/>
	);
}

/** "Answer as you would in the interview": a question on the user's CV line. */
export function ProbeItem({
	probe,
	cvItem,
	last,
	...rest
}: PracticeProps & {
	probe: Pick<ProbeView, "id" | "question" | "points">;
	cvItem: ProbeItemData["cvItem"];
	last: ProbeItemData["last"];
}) {
	return (
		<Practice
			{...rest}
			kindLabel="CV probe · answer as you would in the interview"
			timerLabel="Two minutes to answer"
			seconds={120}
			head={
				<blockquote className="st-cvline">
					<span className="st-eyebrow">
						Your CV{cvItem.title ? ` · ${cvItem.title}` : ""}
					</span>
					<span>{cvItem.text ?? cvItem.title}</span>
				</blockquote>
			}
			prompt={probe.question}
			last={<LastLine last={last} verb="answered" />}
			revealLabel="Show what a strong answer covers"
			points={probe.points.map((text) => ({ text }))}
		/>
	);
}
