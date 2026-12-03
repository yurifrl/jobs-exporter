// An incident drill (ST4, `drill.html`): the alert, the panels drawn from
// the drill's series dataset, the log, one decision at a time with its
// consequence, the timeline of moves, and the debrief. The run is graded at
// once on the page with `gradeDrill` and sent once, at the debrief; the
// server's verdict, from the same function, is the one recorded and shown.
// The same `DrillRun` draws the session item and the drill's own screen; the
// topic page shows the compact `DrillLauncher`.

import {
	bestPath,
	clockSeconds,
	type DrillGrade,
	type DrillProps,
	type DrillStep,
	type DrillVerdict,
	drillPaths,
	gradeDrill,
	longestRun,
	type SeriesDataset,
} from "@exporter/blocks";
import type { Chip } from "@exporter/contract";
import {
	type CSSProperties,
	type ReactNode,
	type Ref,
	useEffect,
	useImperativeHandle,
	useRef,
	useState,
} from "react";
import { describeError } from "../../client.ts";
import { FlagButton, type ItemHandle, WhyChips } from "./items.tsx";
import type { DrillProgress, Phase } from "./session.ts";

// Pure parts ---------------------------------------------------------------

/**
 * The steps a run has visited, from `steps[0]`: one per choice, then the
 * step the last choice leads to (not yet answered). `ended` once the last
 * choice names no next step (or one already visited, as `gradeDrill` reads it).
 */
export function walkDrill(
	props: DrillProps,
	choices: readonly number[],
): { steps: DrillStep[]; ended: boolean } {
	const byKey = new Map(props.steps.map((s) => [s.key, s]));
	const steps: DrillStep[] = [];
	let step: DrillStep | undefined = props.steps[0];
	for (const choice of choices) {
		if (!step) break;
		steps.push(step);
		const next: string | undefined = step.options[choice]?.next;
		const following = next === undefined ? undefined : byKey.get(next);
		step =
			following && !steps.some((s) => s.key === following.key)
				? following
				: undefined;
	}
	if (step) steps.push(step);
	return { steps, ended: step === undefined };
}

/** What a run's progress puts on screen. */
export function drillView(props: DrillProps, progress: DrillProgress) {
	const walk = walkDrill(props, progress.choices);
	const answered = progress.choices.length;
	const debrief = walk.ended && progress.step >= answered;
	const step = Math.min(Math.max(progress.step, answered - 1, 0), answered);
	return {
		steps: walk.steps,
		debrief,
		/** The index of the step on screen (the last one at the debrief). */
		at: debrief ? answered - 1 : step,
		/** Its choice, once made. */
		chosen: debrief ? undefined : progress.choices[step],
		/** The answered step on screen is the last of the run. */
		last: walk.ended && step === answered - 1,
	};
}

/** "3 decisions", or "3 to 4 decisions" when runs differ in length. */
export function decisionsText(props: DrillProps): string {
	const lengths = drillPaths(props).map((p) => p.choices.length);
	const min = Math.min(...lengths);
	const max = Math.max(...lengths);
	const unit = max === 1 ? "decision" : "decisions";
	return min === max ? `${max} ${unit}` : `${min} to ${max} ${unit}`;
}

/** A drill's planned minutes, as the session plans it: 1 + 1.5 per decision on its longest run. */
export function drillMinutes(props: DrillProps): number {
	return Math.round(1 + 1.5 * longestRun(props));
}

const SPARK_W = 300;
const SPARK_H = 64;

/** A sparkline's path on a 300 × 64 viewBox, between `min` and `max` (4 px kept at each edge). */
export function sparkPath(
	values: readonly number[],
	min: number,
	max: number,
): string {
	const span = max - min || 1;
	const n = Math.max(values.length - 1, 1);
	return values
		.map((v, i) => {
			const x = (i / n) * SPARK_W;
			const y = SPARK_H - 4 - ((v - min) / span) * (SPARK_H - 8);
			return `${i === 0 ? "M" : "L"}${round1(x)} ${round1(y)}`;
		})
		.join("");
}

function round1(n: number): number {
	return Math.round(n * 10) / 10;
}

/** Seconds from the dataset's start to `at` on the scenario clock. */
function since(dataset: SeriesDataset, at: string): number {
	const s = clockSeconds(at) - clockSeconds(dataset.axis.start);
	return s < 0 ? s + 86_400 : s;
}

/** The index of the last point at or before `now` (at least 1, so a line has two points). */
function pointAt(dataset: SeriesDataset, now: string): number {
	const i = Math.floor(since(dataset, now) / dataset.axis.stepSeconds);
	return Math.min(Math.max(i, 1), dataset.axis.points - 1);
}

/** The clock of point `i`. */
function clockOf(dataset: SeriesDataset, i: number): string {
	const s = clockSeconds(dataset.axis.start) + i * dataset.axis.stepSeconds;
	const m = Math.floor(s / 60) % (24 * 60);
	return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

function valueText(value: number): string {
	return Math.abs(value) >= 100
		? String(Math.round(value))
		: String(Math.round(value * 10) / 10);
}

// Alert, panels, log -------------------------------------------------------

export function AlertStrip({
	alert,
	compact,
}: {
	alert: DrillProps["alert"];
	compact?: boolean;
}) {
	return (
		<div className={compact ? "st-alert-strip compact" : "st-alert-strip"}>
			<span className="st-sev">{alert.severity.toUpperCase()}</span>
			<div>
				<p className="st-alert-name">{alert.name}</p>
				{!compact && <p className="st-alert-summary">{alert.summary}</p>}
			</div>
			<span className="st-small st-muted st-num">fired {alert.firedAt}</span>
		</div>
	);
}

/** One panel: its label, the value now, the sparkline up to now and its time axis. */
function Panel({
	panel,
	dataset,
	end,
}: {
	panel: DrillProps["panels"][number];
	dataset: SeriesDataset;
	end: number;
}) {
	const series = dataset.series.find((s) => s.key === panel.series);
	if (!series) return null;
	const shown = series.values.slice(0, end + 1);
	const threshold = panel.threshold;
	const all = threshold ? [...series.values, threshold.value] : series.values;
	const min = Math.min(...all);
	const max = Math.max(...all);
	const now = shown[shown.length - 1] ?? 0;
	const bad = threshold
		? threshold.badWhen === "above"
			? now > threshold.value
			: now < threshold.value
		: false;
	const y = (v: number) =>
		round1(SPARK_H - 4 - ((v - min) / (max - min || 1)) * (SPARK_H - 8));
	const x = (seconds: number) =>
		round1((seconds / dataset.axis.stepSeconds / end) * SPARK_W);
	const markers = (dataset.markers ?? []).filter(
		(m) => since(dataset, m.at) <= end * dataset.axis.stepSeconds,
	);
	const marker = markers[markers.length - 1];
	const label = panel.label ?? series.label;
	return (
		<div className="st-panel">
			<div className="st-ph">
				<span>{label}</span>
				<span>{threshold?.label ?? ""}</span>
			</div>
			<div className={bad ? "st-pv bad" : "st-pv"}>
				{valueText(now)} <small className="st-pv-unit">{series.unit}</small>
			</div>
			<svg
				viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
				preserveAspectRatio="none"
				aria-hidden="true"
			>
				{threshold && (
					<line
						className="st-thr"
						x1="0"
						x2={SPARK_W}
						y1={y(threshold.value)}
						y2={y(threshold.value)}
					/>
				)}
				{markers.map((m) => (
					<line
						key={m.at}
						className="st-marker"
						x1={x(since(dataset, m.at))}
						x2={x(since(dataset, m.at))}
						y1="0"
						y2={SPARK_H}
					/>
				))}
				<path
					className={bad ? "st-ln bad" : "st-ln"}
					d={sparkPath(shown, min, max)}
				/>
			</svg>
			<div className="st-axis-t">
				<span>{dataset.axis.start}</span>
				<span className="st-axis-marker" title={marker?.at}>
					{marker?.label ?? ""}
				</span>
				<span>{clockOf(dataset, end)}</span>
			</div>
		</div>
	);
}

/** The panels up to the scenario's clock `now`: three across on a wide column, rows on a narrow one. */
export function Panels({
	props,
	dataset,
	now,
}: {
	props: DrillProps;
	dataset: SeriesDataset;
	now: string;
}) {
	const end = pointAt(dataset, now);
	return (
		<div
			className="st-panels"
			style={{ "--cols": props.panels.length } as CSSProperties}
		>
			{props.panels.map((panel) => (
				<Panel key={panel.series} panel={panel} dataset={dataset} end={end} />
			))}
		</div>
	);
}

const LEVEL: Record<string, string> = {
	debug: "DEBUG",
	info: "INFO ",
	warn: "WARN ",
	error: "ERROR",
};

/** The dataset's log lines up to `now`; the box scrolls sideways inside itself. */
export function LogExcerpt({
	dataset,
	now,
}: {
	dataset: SeriesDataset;
	now: string;
}) {
	const limit = since(dataset, now) + 59;
	const lines = (dataset.logs ?? []).filter(
		(l) => since(dataset, l.at) <= limit,
	);
	if (lines.length === 0) return null;
	return (
		// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region is reachable by keyboard
		<section className="st-term st-logs" tabIndex={0} aria-label="Log excerpt">
			{lines.map((l) => (
				<div key={`${l.at}:${l.from}:${l.text}`}>
					<span className="st-dim">{l.at}</span>{" "}
					<span
						className={
							l.level === "warn" || l.level === "error" ? "st-red" : "st-dim"
						}
					>
						{LEVEL[l.level]}
					</span>{" "}
					<span className="st-dim">{l.from}</span> {l.text}
				</div>
			))}
		</section>
	);
}

// The run ------------------------------------------------------------------

const LETTERS = "ABCD";

const GRADE: Record<DrillGrade, { label: string; choice: string }> = {
	good: { label: "Good move", choice: "right" },
	meh: { label: "Partly right", choice: "meh" },
	bad: { label: "Bad move", choice: "wrong" },
};

/** A card the debrief lists. */
export type DrillCard = { id: number; front: string; inDeck?: boolean };

export type DrillRunProps = {
	topic: string;
	blockKey: string;
	props: DrillProps;
	dataset: SeriesDataset | null;
	cards: readonly DrillCard[];
	why: readonly Chip[];
	/** One item in the session player, or the drill's own screen. */
	mode: "session" | "screen";
	progress: DrillProgress;
	onProgress: (progress: DrillProgress) => void;
	/** Sends the finished run; resolves to the verdict the server recorded. */
	submit: (
		choices: number[],
		durationMs: number,
	) => Promise<DrillVerdict | null>;
	/** The player's: whether a key picks a move or goes on. */
	onPhase?: (phase: Phase) => void;
	/** The session's Continue, after the run is recorded. */
	onDone?: (verdict: DrillVerdict) => void;
	/** The screen's "Run it again". */
	onAgain?: () => void;
	/** The screen's "Back to the topic". */
	backHref?: string;
	ref?: Ref<ItemHandle>;
};

/** The most a drill's duration may be (`study.answer` takes up to 30 minutes). */
const MAX_DRILL_MS = 1_800_000;

export function DrillRun(p: DrillRunProps) {
	const { props, progress } = p;
	const view = drillView(props, progress);
	const [server, setServer] = useState<DrillVerdict | null>(null);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const mountedAt = useRef(Date.now());
	const stepRef = useRef<HTMLElement>(null);
	const flag = useRef<{ open: () => void }>(null);

	const local = view.debrief
		? gradeDrill(props, { kind: "drill", choices: progress.choices })
		: null;
	const verdict =
		server ?? (local !== null && !("invalid" in local) ? local : null);
	const answered = view.chosen !== undefined;
	const phase: Phase = view.debrief || answered ? "answered" : "ask";

	const onPhase = p.onPhase;
	useEffect(() => {
		onPhase?.(phase);
	}, [phase, onPhase]);

	const save = (next: Omit<DrillProgress, "startedAt">) =>
		p.onProgress({
			...next,
			startedAt: progress.startedAt ?? mountedAt.current,
		});

	function choose(index: number) {
		if (view.debrief || answered) return;
		const step = view.steps[view.at];
		if (!step || index < 0 || index >= step.options.length) return;
		save({ choices: [...progress.choices, index], step: view.at });
	}

	async function send() {
		setSaving(true);
		setError(null);
		const durationMs = Math.min(
			MAX_DRILL_MS,
			Date.now() - (progress.startedAt ?? mountedAt.current),
		);
		try {
			const recorded = await p.submit(progress.choices, durationMs);
			if (recorded) setServer(recorded);
			setSaving(false);
			save({
				choices: progress.choices,
				step: progress.choices.length,
				sent: true,
			});
		} catch (e) {
			setSaving(false);
			setError(`The run was not recorded: ${describeError(e)}`);
		}
	}

	function next() {
		if (!answered) return;
		if (view.last) {
			save({ choices: progress.choices, step: progress.choices.length });
			void send();
			return;
		}
		save({ choices: progress.choices, step: view.at + 1 });
	}

	// A run resumed at its debrief before it was recorded: send it now (the
	// server records a session's answer to a block once). The ref keeps it to
	// one request when StrictMode runs this effect twice.
	const resent = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: once, on mount
	useEffect(() => {
		if (resent.current) return;
		resent.current = true;
		if (view.debrief && progress.sent !== true) void send();
	}, []);

	// A new decision or the debrief: bring its top into view when it is above.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs per step
	useEffect(() => {
		const el = stepRef.current;
		if (!el || progress.choices.length === 0) return;
		if (el.getBoundingClientRect().top < 0)
			el.scrollIntoView?.({ block: "start" });
	}, [view.at, view.debrief]);

	const done =
		view.debrief && (progress.sent === true || server !== null) && !saving;
	function continueOn() {
		if (done && verdict) p.onDone?.(verdict);
	}

	useImperativeHandle(p.ref, () => ({
		act: (action) => {
			if (action.type === "flag") flag.current?.open();
			if (action.type === "choose") choose(action.index);
			if (action.type === "continue") {
				if (view.debrief) {
					if (p.mode === "session") continueOn();
				} else next();
			}
		},
	}));

	const step = view.steps[view.at];
	const now = step?.at ?? props.alert.firedAt;
	const session = p.mode === "session";
	const Root = session ? "section" : "div";

	return (
		<Root className={session ? "st-item st-drill" : "st-drill"}>
			{session && (
				<>
					<div className="st-item-kind">
						<span className="st-kind-label">
							Incident drill <span className="st-faint">·</span>{" "}
							{decisionsText(props)} <span className="st-faint">·</span> about{" "}
							{drillMinutes(props)} minutes
						</span>
						<FlagButton
							ref={flag}
							target={{ topic: p.topic, block: p.blockKey }}
							label="drill"
						/>
					</div>
					<h2>{props.title}</h2>
					<WhyChips chips={p.why} />
				</>
			)}
			<div className="st-drill-scene">
				<AlertStrip alert={props.alert} />
				{p.dataset ? (
					<>
						<Panels props={props} dataset={p.dataset} now={now} />
						{props.log && <LogExcerpt dataset={p.dataset} now={now} />}
					</>
				) : (
					<p className="st-muted st-small">This drill's data is missing.</p>
				)}
			</div>
			<div className="st-drill-layout">
				<div>
					{view.debrief ? (
						<Debrief
							ref={stepRef}
							props={props}
							verdict={verdict}
							local={local !== null && !("invalid" in local) ? local : null}
							server={server}
							saving={saving}
							error={error}
							retry={() => void send()}
							cards={p.cards}
							actions={
								session ? (
									<span className="st-slot">
										<button
											type="button"
											className="st-btn primary"
											disabled={!done}
											onClick={continueOn}
										>
											Continue <kbd className="st-kbd">⏎</kbd>
										</button>
									</span>
								) : (
									<>
										{p.backHref && (
											<a className="st-btn primary" href={p.backHref}>
												Back to the topic
											</a>
										)}
										<button
											type="button"
											className="st-btn"
											onClick={() => p.onAgain?.()}
										>
											Run it again
										</button>
									</>
								)
							}
						/>
					) : step ? (
						<Step
							key={`${view.at}:${step.key}`}
							ref={stepRef}
							step={step}
							number={view.at + 1}
							chosen={view.chosen}
							last={view.last}
							onChoose={choose}
							onNext={next}
						/>
					) : null}
				</div>
				<Timeline
					props={props}
					steps={view.steps}
					choices={progress.choices}
					shown={view.debrief ? view.steps.length : view.at + 1}
				/>
			</div>
		</Root>
	);
}

function Step({
	step,
	number,
	chosen,
	last,
	onChoose,
	onNext,
	ref,
}: {
	step: DrillStep;
	number: number;
	chosen: number | undefined;
	last: boolean;
	onChoose: (index: number) => void;
	onNext: () => void;
	ref?: Ref<HTMLElement>;
}) {
	const answered = chosen !== undefined;
	return (
		<section
			ref={ref}
			className={answered ? "st-drill-step answered" : "st-drill-step"}
			aria-label={`Decision ${number}`}
		>
			<div className="st-eyebrow">
				Decision {number} <span className="st-faint">·</span>{" "}
				<span className="st-num">{step.at}</span>
			</div>
			<h3 className="st-drill-q">{step.prompt}</h3>
			{step.context && <p className="st-drill-context">{step.context}</p>}
			<div className="st-choices">
				{step.options.map((option, i) => (
					<button
						// biome-ignore lint/suspicious/noArrayIndexKey: options are in a fixed order
						key={i}
						type="button"
						className={
							i === chosen
								? `st-choice ${GRADE[option.grade].choice}`
								: "st-choice"
						}
						aria-disabled={answered}
						aria-pressed={i === chosen}
						onClick={() => onChoose(i)}
					>
						<span className="st-k">{LETTERS[i]}</span>
						<span>{option.text}</span>
						<span className="st-mark" aria-hidden="true" />
					</button>
				))}
			</div>
			{/* Every consequence shares one cell, so the step is as tall before the answer as after it. */}
			<div className="st-consequences" aria-live="polite">
				{step.options.map((option, i) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: options are in a fixed order
						key={i}
						className={i === chosen ? "st-consequence shown" : "st-consequence"}
						data-grade={option.grade}
					>
						<span className="st-grade" data-grade={option.grade}>
							{GRADE[option.grade].label}
						</span>{" "}
						{option.consequence}
					</div>
				))}
			</div>
			<div className="st-actions st-drill-dock">
				<span className="st-keyhint">
					<kbd className="st-kbd">A</kbd>–
					<kbd className="st-kbd">{LETTERS[step.options.length - 1]}</kbd> to
					choose
				</span>
				<span className="st-spacer" />
				<span className="st-slot">
					<button
						type="button"
						className="st-btn primary"
						hidden={!answered}
						onClick={onNext}
					>
						{last ? "See the debrief" : "Next decision"}{" "}
						<kbd className="st-kbd">⏎</kbd>
					</button>
				</span>
			</div>
		</section>
	);
}

/** The steps visited so far and the one on screen: a side column on a wide container, a strip above the decision otherwise. */
function Timeline({
	props,
	steps,
	choices,
	shown,
}: {
	props: DrillProps;
	steps: readonly DrillStep[];
	choices: readonly number[];
	shown: number;
}) {
	const visible = steps.slice(0, shown);
	return (
		<aside className="st-drill-aside" aria-label="Your timeline">
			<div className="st-eyebrow">Your timeline</div>
			<ol
				className="st-timeline"
				style={
					{
						"--cols": Math.min(Math.max(visible.length, 1), 4),
					} as CSSProperties
				}
			>
				{visible.map((step, i) => {
					const option = step.options[choices[i] ?? -1];
					return (
						<li
							key={step.key}
							className={option ? "st-tl done" : "st-tl now"}
							data-grade={option?.grade}
						>
							<div className="st-t">{step.at}</div>
							<div className={option ? "st-v" : "st-v st-muted"}>
								{option ? option.short : `decision ${i + 1}`}
							</div>
						</li>
					);
				})}
			</ol>
			<span className="st-sr">
				{props.steps.length} steps in this drill; {choices.length} chosen.
			</span>
		</aside>
	);
}

function Debrief({
	props,
	verdict,
	local,
	server,
	saving,
	error,
	retry,
	cards,
	actions,
	ref,
}: {
	props: DrillProps;
	verdict: DrillVerdict | null;
	local: DrillVerdict | null;
	server: DrillVerdict | null;
	saving: boolean;
	error: string | null;
	retry: () => void;
	cards: readonly DrillCard[];
	actions: ReactNode;
	ref?: Ref<HTMLElement>;
}) {
	const best = bestPath(props);
	const bestSteps = walkDrill(props, best).steps;
	const mismatch =
		server !== null && local !== null && server.score !== local.score;
	return (
		<section ref={ref} className="st-debrief" aria-label="Debrief">
			<div className="st-eyebrow">Debrief</div>
			<div className="st-row st-debrief-score">
				<div className="st-score st-num">
					{verdict?.score ?? 0}
					<small className="st-score-max">
						{" "}
						of {verdict?.max ?? props.rubric.length}
					</small>
				</div>
				<p className="st-muted">
					{saving ? "Saving the run…" : "scored against the drill's rubric"}
				</p>
			</div>
			{mismatch && (
				<p className="st-mismatch shown">
					The page scored this differently; this is the score the server
					recorded.
				</p>
			)}
			{error && (
				<p className="st-error" role="alert">
					{error}{" "}
					<button type="button" className="st-btn small" onClick={retry}>
						Try again
					</button>
				</p>
			)}
			<ul className="st-rubric">
				{props.rubric.map((rule) => {
					const met =
						verdict?.rubric.find((r) => r.key === rule.key)?.met ?? false;
					return (
						<li key={rule.key} className={met ? "st-rule hit" : "st-rule miss"}>
							<span>
								<b className="st-rule-label">{rule.label}</b>
								<span className="st-sr">{met ? " (met)" : " (missed)"}</span>
								<br />
								<span className="st-small st-muted">
									{met ? rule.yes : rule.no}
								</span>
							</span>
						</li>
					);
				})}
			</ul>
			{bestSteps.length > 0 && (
				<details className="st-best">
					<summary>What a strong answer looks like</summary>
					<ol>
						{bestSteps.map((step, i) => (
							<li key={step.key}>
								<span className="st-t st-num">{step.at}</span>
								<span>{step.options[best[i] ?? 0]?.text}</span>
							</li>
						))}
					</ol>
				</details>
			)}
			{cards.length > 0 && (
				<div className="st-drill-cards">
					<h3>Added to your deck</h3>
					<ul className="st-sources">
						{cards.map((card) => (
							<li key={card.id} className="st-source">
								<span>{card.front}</span>
								<span>{card.inDeck ? "already in your deck" : ""}</span>
							</li>
						))}
					</ul>
				</div>
			)}
			<div className="st-actions st-debrief-actions">{actions}</div>
		</section>
	);
}

// The topic page's block -----------------------------------------------------

/** The compact drill on a topic page: its alert, its size, the last score and "Start the drill". */
export function DrillLauncher({
	props,
	href,
	last,
}: {
	props: DrillProps;
	href: string;
	last: { score: number; max: number; at: string } | null;
}) {
	return (
		<div className="st-drill-launcher">
			<AlertStrip alert={props.alert} compact />
			<p className="st-small st-muted st-launcher-meta">
				{decisionsText(props)} · rubric of {props.rubric.length} · about{" "}
				{drillMinutes(props)} minutes
			</p>
			<div className="st-row st-launcher-row">
				<span className="st-launcher-last">
					{last === null ? (
						<span className="st-muted">Not run yet.</span>
					) : (
						<>
							Last run{" "}
							<b className="st-num">
								{last.score} of {last.max}
							</b>
							<span className="st-muted">
								,{" "}
								{new Date(last.at).toLocaleDateString(undefined, {
									day: "numeric",
									month: "short",
								})}
							</span>
						</>
					)}
				</span>
				<span className="st-spacer" />
				<a className="st-btn primary" href={href}>
					{last === null ? "Start the drill" : "Run it again"}
				</a>
			</div>
		</div>
	);
}
