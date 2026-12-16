// Playlists of FOSDEM clips (ST4, L36), on a topic page and as a session
// part: `stops` (one clip that pauses at marked seconds and asks), `per-clip`
// (a list where each clip's questions unlock the next) and `plain` (a list
// to watch in a row, with a tick per clip). What is done, current and locked
// comes from `playlistState`, the function the server's session uses.

import {
	type Answer,
	attemptKey,
	type PartResult,
	type PlaylistProps,
	playlistState,
	STOPS_CLIP,
	type Verdict,
} from "@exporter/blocks";
import type { Chip, ClipVideo, SessionItem } from "@exporter/contract";
import {
	type MouseEvent,
	type KeyboardEvent as ReactKeyboardEvent,
	type Ref,
	useImperativeHandle,
	useRef,
	useState,
} from "react";
import { describeError } from "../../client.ts";
import {
	CheckItem,
	CheckSequence,
	ClipItem,
	FlagButton,
	type ItemHandle,
	type Mode,
	WhyChips,
} from "./items.tsx";
import { clock, type Phase } from "./session.ts";
import { FosdemVideo, type VideoController } from "./video.tsx";

type Stops = Extract<PlaylistProps, { mode: "stops" }>;
type PerClip = Extract<PlaylistProps, { mode: "per-clip" }>;
type Plain = Extract<PlaylistProps, { mode: "plain" }>;

/** A check's answer, or a plain item's tick. */
export type PartAnswer = Answer | { kind: "clip"; watched: boolean };

/** Sends the answer to one part of a playlist or reading: a stop, a check or an item, by key. */
export type PartSubmit = (
	item: string,
	answer: PartAnswer,
) => Promise<Verdict | null>;

/** A playlist on a topic page, with its videos and its parts' latest answers by item key. */
type BlockProps<P> = {
	topic: string;
	blockKey: string;
	props: P;
	videos: Record<string, ClipVideo | null>;
	latest: Record<string, PartResult>;
	submit: PartSubmit;
};

/** How far a pause may come before a stop (timeupdate comes every 15 to 250 ms). */
const STOP_SLACK = 0.25;
/** A tap picks the nearest open stop within this distance (half a 44 px target). */
const PICK_PX = 22;

function minutes(seconds: number): string {
	const m = Math.max(1, Math.round(seconds / 60));
	return m === 1 ? "1 minute" : `${m} minutes`;
}

function length(clip: { start: number; end: number }): number {
	return clip.end - clip.start;
}

/** A playlist on a topic page: the view of its mode. */
export function PlaylistBlock(p: BlockProps<PlaylistProps>) {
	const props = p.props;
	if (props.mode === "stops") {
		const results: Record<string, boolean | null> = {};
		for (const stop of props.stops) {
			const latest = p.latest[stop.key];
			if (latest !== undefined) results[stop.key] = latest.correct;
		}
		return (
			<StopsPlayer
				topic={p.topic}
				blockKey={p.blockKey}
				props={props}
				video={p.videos[attemptKey(p.blockKey, STOPS_CLIP)] ?? null}
				results={results}
				mode="page"
				submit={p.submit}
			/>
		);
	}
	if (props.mode === "per-clip") return <PerClipList {...p} props={props} />;
	return <PlainList {...p} props={props} />;
}

// Stops --------------------------------------------------------------------

/**
 * One clip with questions at marked seconds. The video pauses at the first
 * unanswered stop and opens its question; Continue plays on. The strip under
 * the frame has a dot per stop (44 px targets); dots after the first
 * unanswered one are disabled, so the stops are answered in order.
 */
export function StopsPlayer({
	topic,
	blockKey,
	props,
	video,
	results: before,
	mode,
	submit,
	why = [],
	onPart,
	onFinish,
	onPhase,
	ref,
}: {
	topic: string;
	blockKey: string;
	props: Stops;
	video: ClipVideo | null;
	/** The stops answered before, by key: right, wrong, or not known (null). */
	results: Record<string, boolean | null>;
	mode: Mode;
	submit: PartSubmit;
	why?: readonly Chip[];
	/** The session's: a stop's answer was recorded, right or not. */
	onPart?: (item: string, correct: boolean) => void;
	/** The session's: every stop is answered and the user goes on. */
	onFinish?: (tally: { answered: number; right: number }) => void;
	onPhase?: (phase: Phase) => void;
	ref?: Ref<ItemHandle>;
}) {
	const { clip, stops } = props;
	const [results, setResults] = useState(before);
	const firstOpen = stops.findIndex((s) => !(s.key in results));
	const front = firstOpen < 0 ? stops.length : firstOpen;
	const [shown, setShown] = useState(front);
	const [answered, setAnswered] = useState<string | null>(null);
	const [time, setTime] = useState(clip.start);
	const player = useRef<VideoController>(null);
	const question = useRef<HTMLDivElement>(null);
	const inner = useRef<ItemHandle>(null);
	// The session's tally: the stops answered in this session, before a
	// reload too (their result is known, true or false); a stop answered in
	// an earlier session is null.
	const tally = useRef({
		answered: stops.filter((s) => typeof before[s.key] === "boolean").length,
		right: stops.filter((s) => before[s.key] === true).length,
	});
	const session = mode === "session";
	const span = length(clip);
	const at = (second: number) =>
		`${Math.min(100, Math.max(0, ((second - clip.start) / span) * 100))}%`;

	function open(index: number) {
		setShown(index);
		setAnswered(null);
		onPhase?.("ask");
		// Without scrolling: the video and the strip stay where they are.
		requestAnimationFrame(() =>
			question.current?.focus({ preventScroll: true }),
		);
	}

	/**
	 * At or past the first unanswered stop (also after a jump past several,
	 * or past the clip's end): pause, go back to that stop, and open it.
	 * True while a stop holds the video, so the player does not end the clip.
	 */
	function onTime(t: number): boolean {
		setTime(t);
		const next = stops[front];
		const c = player.current;
		if (next === undefined || c === null || t < next.at - STOP_SLACK)
			return false;
		const playing = !c.paused();
		if (playing) c.pause();
		// Seeked past it: pause at the stop itself.
		if (t > next.at + 1) c.seek(next.at);
		if (playing || shown !== front) open(front);
		return true;
	}

	function proceed() {
		const after = stops.findIndex((s) => !(s.key in results));
		if (after < 0) {
			setShown(stops.length);
			onFinish?.(tally.current);
			return;
		}
		setShown(after);
		setAnswered(null);
		onPhase?.("ask");
		void player.current?.play();
	}

	useImperativeHandle(ref, () => ({
		act: (action) => {
			if (action.type === "play") {
				const c = player.current;
				if (c) void (c.paused() ? c.play() : c.pause());
				return;
			}
			if (stops[shown] === undefined) {
				if (action.type === "continue" || action.type === "check")
					onFinish?.(tally.current);
				return;
			}
			inner.current?.act(action);
		},
	}));

	function pick(event: MouseEvent<HTMLDivElement>) {
		const dots = [
			...event.currentTarget.querySelectorAll<HTMLButtonElement>(
				"button.st-stop",
			),
		];
		let index = -1;
		if (event.detail === 0) {
			// The keyboard: the focused dot itself.
			const dot = (event.target as Element).closest("button.st-stop");
			index = dots.indexOf(dot as HTMLButtonElement);
		} else {
			let best = PICK_PX;
			dots.forEach((dot, i) => {
				if (dot.disabled) return;
				const box = dot.getBoundingClientRect();
				const d = Math.abs(box.left + box.width / 2 - event.clientX);
				if (d <= best) {
					best = d;
					index = i;
				}
			});
		}
		if (index >= 0 && index <= front) open(index);
	}

	function arrows(event: ReactKeyboardEvent<HTMLDivElement>) {
		if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
		const dots = [
			...event.currentTarget.querySelectorAll<HTMLButtonElement>(
				"button.st-stop",
			),
		];
		const from = dots.indexOf(document.activeElement as HTMLButtonElement);
		if (from < 0) return;
		event.preventDefault();
		const to = Math.min(
			Math.min(front, dots.length - 1),
			Math.max(0, from + (event.key === "ArrowLeft" ? -1 : 1)),
		);
		dots[to]?.focus();
	}

	const stop = stops[shown];
	const right = stops.filter((s) => results[s.key] === true).length;
	const label = (index: number) =>
		`Stop ${index + 1} of ${stops.length} · ${clock(stops[index]?.at ?? 0)}`;

	const body = (
		<>
			<FosdemVideo
				video={video}
				clip={clip}
				controller={player}
				onTime={onTime}
			/>
			<div className="st-stops">
				<span className="st-num">{clock(clip.start)}</span>
				{/* biome-ignore lint/a11y/noStaticElementInteractions: the dots are the buttons; the strip widens their targets and moves focus between them */}
				<div className="st-stops-track" onClick={pick} onKeyDown={arrows}>
					<i className="st-stops-head" style={{ left: at(time) }} />
					{stops.map((s, i) => {
						const done = s.key in results;
						const cls = [
							"st-stop",
							done ? "done" : "",
							i === front ? "now" : "",
						]
							.filter(Boolean)
							.join(" ");
						return (
							<button
								key={s.key}
								type="button"
								className={cls}
								style={{ left: at(s.at) }}
								disabled={i > front}
								aria-current={i === shown}
								aria-label={`Stop ${i + 1} at ${clock(s.at)}${done ? ", answered" : ""}`}
							>
								<b className="st-stop-time">{clock(s.at)}</b>
							</button>
						);
					})}
				</div>
				<span className="st-num">{clock(clip.end)}</span>
			</div>
			<p className="st-small st-muted st-stops-note">
				The video pauses at the {stops.length === 1 ? "dot" : "dots"} and asks a
				question. Pick a dot to open its question.
			</p>
			{/* biome-ignore lint/a11y/useSemanticElements: a fieldset would frame a whole check; this group is where focus goes when a stop opens */}
			<div
				ref={question}
				className="st-stops-q"
				tabIndex={-1}
				role="group"
				aria-label={stop ? label(shown) : "Result"}
			>
				{stop ? (
					<>
						<CheckItem
							key={stop.key}
							ref={inner}
							blockKey={blockKey}
							itemKey={stop.key}
							topic={topic}
							props={stop}
							why={[]}
							mode={mode}
							label={label(shown)}
							continueLabel={
								stops.some((s, i) => i !== shown && !(s.key in results))
									? "Continue the video"
									: "Continue"
							}
							submit={(answer) => submit(stop.key, answer)}
							onAnswered={() => onPhase?.("answered")}
							onSaved={(verdict) => {
								setResults((r) => ({ ...r, [stop.key]: verdict.correct }));
								setAnswered(stop.key);
								tally.current = {
									answered: tally.current.answered + 1,
									right: tally.current.right + (verdict.correct ? 1 : 0),
								};
								onPart?.(stop.key, verdict.correct);
							}}
							onContinue={proceed}
						/>
						{!session && (
							<div className="st-actions st-stops-go">
								<button
									type="button"
									className={
										answered === stop.key
											? "st-btn primary"
											: "st-btn primary st-invisible"
									}
									aria-hidden={answered !== stop.key}
									tabIndex={answered === stop.key ? 0 : -1}
									onClick={proceed}
								>
									{front < stops.length
										? "Continue the video"
										: "See the result"}
								</button>
							</div>
						)}
					</>
				) : session ? (
					<div className="st-actions st-dock">
						<span className="st-keyhint">All stops answered.</span>
						<span className="st-spacer" />
						<button
							type="button"
							className="st-btn primary"
							onClick={() => onFinish?.(tally.current)}
						>
							Continue
						</button>
					</div>
				) : (
					<div className="st-result pass">
						<b className="st-num">{right}</b> of {stops.length} right
					</div>
				)}
			</div>
		</>
	);

	if (!session) return body;
	return (
		<section className="st-item st-part">
			<div className="st-item-kind">
				<span className="st-kind-label">
					Playlist <span className="st-faint">·</span> stops{" "}
					<span className="st-faint">·</span>{" "}
					<span className="st-num">{clock(span)}</span>
				</span>
				<FlagButton target={{ topic, block: blockKey }} label="playlist" />
			</div>
			<h2>{props.title}</h2>
			<WhyChips chips={why} />
			{body}
		</section>
	);
}

// Per-clip -----------------------------------------------------------------

/** A list of clips, each with questions; answering a clip's questions unlocks the next. */
export function PerClipList(p: BlockProps<PerClip>) {
	const { props } = p;
	const [local, setLocal] = useState<Record<string, PartResult>>({});
	const state = playlistState(props, (k) => local[k] ?? p.latest[k]);
	const [open, setOpen] = useState<string | null>(state.current);
	const done = state.done.length;
	const left = props.items
		.filter((item) => !state.done.includes(item.key))
		.reduce((sum, item) => sum + length(item.clip), 0);

	return (
		<>
			<div className="st-pl-progress">
				<div className="st-bar">
					<i
						className="st-fill"
						style={{ width: `${(done / props.items.length) * 100}%` }}
					/>
				</div>
				<span className="st-small st-muted st-num">
					{done} of {props.items.length} done
					{left > 0 ? `, ${minutes(left)} left` : ""}
				</span>
			</div>
			<ol className="st-pl">
				{props.items.map((item, i) => {
					const isDone = state.done.includes(item.key);
					const locked = state.locked.includes(item.key);
					const next = locked && state.locked[0] === item.key;
					const current = state.current === item.key;
					const isOpen = open === item.key && !locked;
					const cls = isDone
						? "done"
						: current
							? "now"
							: next
								? "next"
								: locked
									? "locked"
									: "";
					const tally = state.right[item.key];
					return (
						<li key={item.key} className={`st-pl-item ${cls}`}>
							<span className="st-pl-n">{i + 1}</span>
							<div className="st-pl-main">
								{locked ? (
									<span className="st-pl-t">{item.clip.title}</span>
								) : (
									<button
										type="button"
										className="st-pl-t st-pl-open"
										aria-expanded={isOpen}
										onClick={() => setOpen(isOpen ? null : item.key)}
									>
										{item.clip.title}
									</button>
								)}
								<div className="st-pl-meta">
									<span>{item.clip.speakers}</span>
									<span className="st-num">{clock(length(item.clip))}</span>
								</div>
							</div>
							<span className="st-pl-state">
								{isDone && tally ? (
									<span className="st-badge pass">
										{tally.right} of {tally.of}
									</span>
								) : current ? (
									isOpen ? (
										<span className="st-badge now">Watching now</span>
									) : (
										<button
											type="button"
											className="st-badge now st-badge-btn"
											onClick={() => setOpen(item.key)}
										>
											Ready to play
										</button>
									)
								) : next ? (
									<span className="st-badge next">Up next</span>
								) : locked ? (
									`Locked until clip ${i} is answered`
								) : null}
							</span>
							{isOpen && (
								<div className="st-pl-body">
									<FosdemVideo
										video={p.videos[attemptKey(p.blockKey, item.key)] ?? null}
										clip={item.clip}
									/>
									<p className="st-clip-note">{item.clip.takeaway}</p>
									{item.checks.map((check, j) => (
										<CheckItem
											key={check.key}
											blockKey={p.blockKey}
											itemKey={check.key}
											topic={p.topic}
											props={check}
											why={[]}
											mode="page"
											label={`Question ${j + 1} of ${item.checks.length}`}
											submit={(answer) => p.submit(check.key, answer)}
											onSaved={(verdict) =>
												setLocal((l) => ({
													...l,
													[check.key]: { correct: verdict.correct },
												}))
											}
										/>
									))}
								</div>
							)}
						</li>
					);
				})}
			</ol>
		</>
	);
}

// Plain --------------------------------------------------------------------

/**
 * Clips to watch in a row, no questions: a tick per clip (44 px target)
 * records it watched, and "Play all" plays the first unwatched clip above
 * the list, ticking each one as it ends and moving on to the next.
 */
export function PlainList(p: BlockProps<Plain>) {
	const { props } = p;
	const items = props.items;
	const [local, setLocal] = useState<Record<string, boolean>>({});
	const [error, setError] = useState<string | null>(null);
	const [playing, setPlaying] = useState<string | null>(null);
	const [refused, setRefused] = useState(false);
	const player = useRef<VideoController>(null);
	const watched = (key: string) =>
		local[key] ?? p.latest[key]?.watched === true;
	const total = items.reduce((sum, item) => sum + length(item.clip), 0);

	async function tick(key: string, on: boolean) {
		setLocal((l) => ({ ...l, [key]: on }));
		setError(null);
		try {
			await p.submit(key, { kind: "clip", watched: on });
		} catch (e) {
			setLocal((l) => ({ ...l, [key]: !on }));
			setError(`The tick was not recorded: ${describeError(e)}`);
		}
	}

	function playAll() {
		if (playing !== null && refused) {
			setRefused(false);
			void player.current?.play().then((ok) => {
				if (!ok) setRefused(true);
			});
			return;
		}
		setRefused(false);
		setPlaying(
			items.find((i) => !watched(i.key))?.key ?? items[0]?.key ?? null,
		);
	}

	function ended(key: string) {
		if (!watched(key)) void tick(key, true);
		const from = items.findIndex((i) => i.key === key);
		const next = items.slice(from + 1).find((i) => !watched(i.key));
		if (next) setPlaying(next.key);
	}

	const now = items.find((i) => i.key === playing);
	return (
		<>
			<div className="st-pl-bar">
				<button type="button" className="st-btn primary" onClick={playAll}>
					{refused ? "Next clip" : `Play all, ${minutes(total)}`}
				</button>
				<span className="st-small st-muted">
					Tick a clip when you have watched it.
				</span>
			</div>
			{now && (
				<div className="st-pl-now">
					<FosdemVideo
						key={now.key}
						video={p.videos[attemptKey(p.blockKey, now.key)] ?? null}
						clip={now.clip}
						controller={player}
						autoStart
						onRefused={() => setRefused(true)}
						onEnded={() => ended(now.key)}
					/>
				</div>
			)}
			<ol className="st-pl">
				{items.map((item, i) => {
					const on = watched(item.key);
					return (
						<li
							key={item.key}
							className={`st-pl-item plain${on ? " watched" : ""}${playing === item.key ? " playing" : ""}`}
						>
							<span className="st-pl-n">{i + 1}</span>
							<div className="st-pl-main">
								<button
									type="button"
									className="st-pl-t st-pl-open"
									aria-label={`Play ${item.clip.title}`}
									onClick={() => {
										setRefused(false);
										setPlaying(item.key);
									}}
								>
									{item.clip.title}
								</button>
								<div className="st-pl-meta">
									<span>{item.clip.speakers}</span>
								</div>
							</div>
							<span className="st-pl-len st-num">
								{clock(length(item.clip))}
							</span>
							<button
								type="button"
								className="st-tick"
								aria-pressed={on}
								aria-label={`Watched: ${item.clip.title}`}
								onClick={() => void tick(item.key, !on)}
							/>
						</li>
					);
				})}
			</ol>
			<p className="st-small st-muted st-num st-pl-total">
				Total {clock(total)}
			</p>
			{error && (
				<p className="st-error" role="alert">
					{error}
				</p>
			)}
		</>
	);
}

// The session's part --------------------------------------------------------

type PlaylistItem = Extract<SessionItem, { kind: "playlist" }>;

/**
 * A playlist part in the session player: the whole stops clip, one per-clip
 * item with its questions, or one plain clip with "I watched it".
 */
export function PlaylistPart({
	item,
	done,
	kept = { parts: [], right: [] },
	submit,
	onPart,
	onFinish,
	onWatched,
	onPhase,
	busy,
	error,
	ref,
}: {
	item: PlaylistItem;
	/** Stop or check keys already answered (the server's, and this session's before a reload). */
	done: readonly string[];
	/** The parts answered in this session (kept through a reload), and those answered right. */
	kept?: { parts: readonly string[]; right: readonly string[] };
	submit: PartSubmit;
	onPart: (key: string, correct: boolean) => void;
	onFinish: (tally: { answered: number; right: number }) => void;
	/** A plain clip: "I watched it" or Skip. */
	onWatched: (watched: boolean) => void;
	onPhase: (phase: Phase) => void;
	busy: boolean;
	error: string | null;
	ref?: Ref<ItemHandle>;
}) {
	const props = item.props as PlaylistProps;
	const part = item.part;
	if (props.mode === "stops") {
		return (
			<StopsPlayer
				ref={ref}
				topic={item.topic}
				blockKey={item.block}
				props={props}
				video={item.videos[attemptKey(item.block, STOPS_CLIP)] ?? null}
				results={Object.fromEntries(
					done.map((k) => [
						k,
						kept.parts.includes(k) ? kept.right.includes(k) : null,
					]),
				)}
				mode="session"
				submit={submit}
				why={item.why}
				onPart={onPart}
				onFinish={onFinish}
				onPhase={onPhase}
			/>
		);
	}
	const key = part.mode === "stops" ? "" : part.item;
	const index = props.items.findIndex((i) => i.key === key);
	const entry = props.items[index];
	if (entry === undefined) {
		return (
			<section className="st-item">
				<h2>This part of the playlist is no longer on the page.</h2>
				<div className="st-actions st-dock">
					<button
						type="button"
						className="st-btn primary"
						onClick={() => onFinish({ answered: 0, right: 0 })}
					>
						Continue
					</button>
				</div>
			</section>
		);
	}
	const video = item.videos[attemptKey(item.block, key)] ?? null;
	const label = `Playlist · ${props.mode} · clip ${index + 1} of ${props.items.length}`;
	if (props.mode === "plain") {
		return (
			<ClipItem
				ref={ref}
				props={entry.clip}
				video={video}
				source={item.sources.find((s) => s.id === entry.clip.source) ?? null}
				why={item.why}
				mode="session"
				label={label}
				busy={busy}
				error={error}
				onDone={onWatched}
			/>
		);
	}
	const checks = "checks" in entry ? entry.checks : [];
	return (
		<PerClipPart
			ref={ref}
			item={item}
			clip={entry.clip}
			checks={checks}
			video={video}
			label={label}
			done={done}
			kept={kept}
			submit={submit}
			onPart={onPart}
			onFinish={onFinish}
			onPhase={onPhase}
		/>
	);
}

function PerClipPart({
	item,
	clip,
	checks,
	video,
	label,
	done,
	kept,
	submit,
	onPart,
	onFinish,
	onPhase,
	ref,
}: {
	item: PlaylistItem;
	clip: PerClip["items"][number]["clip"];
	checks: PerClip["items"][number]["checks"];
	video: ClipVideo | null;
	label: string;
	done: readonly string[];
	kept: { parts: readonly string[]; right: readonly string[] };
	submit: PartSubmit;
	onPart: (key: string, correct: boolean) => void;
	onFinish: (tally: { answered: number; right: number }) => void;
	onPhase: (phase: Phase) => void;
	ref?: Ref<ItemHandle>;
}) {
	const player = useRef<VideoController>(null);
	const sequence = useRef<ItemHandle>(null);
	useImperativeHandle(ref, () => ({
		act: (action) => {
			if (action.type === "play") {
				const c = player.current;
				if (c) void (c.paused() ? c.play() : c.pause());
				return;
			}
			sequence.current?.act(action);
		},
	}));
	const source = item.sources.find((s) => s.id === clip.source);
	return (
		<section className="st-item st-part">
			<div className="st-item-kind">
				<span className="st-kind-label">{label}</span>
				<FlagButton
					target={{ topic: item.topic, block: item.block }}
					label="playlist"
				/>
			</div>
			<h2>{clip.title}</h2>
			<WhyChips chips={item.why} />
			<FosdemVideo video={video} clip={clip} controller={player} />
			<p className="st-lead">{clip.takeaway}</p>
			{source && <p className="st-source-line">{source.title}</p>}
			<CheckSequence
				ref={sequence}
				topic={item.topic}
				blockKey={item.block}
				checks={checks}
				skip={done}
				kept={kept}
				label="Question"
				submit={submit}
				onPart={onPart}
				onFinish={onFinish}
				onPhase={onPhase}
			/>
		</section>
	);
}
