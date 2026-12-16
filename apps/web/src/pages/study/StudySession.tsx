// The session player (`#study/session?minutes=12`): full screen, one item at
// a time, with progress segments, the keyboard and touch of the design, and
// the end screen. Progress lives in localStorage (session.ts): every grade
// and answer is sent at once with the session ID, and a reload resumes at
// the same item.

import type {
	CheckContent,
	ClipProps,
	DrillProps,
	DrillVerdict,
	SeriesDataset,
	Verdict,
} from "@exporter/blocks";
import type { Outcome, StudyHome } from "@exporter/contract";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { client, describeError } from "../../client.ts";
import { ErrorNote, useLoad } from "../../components/ui.tsx";
import { navigate } from "../../route.ts";
import { DrillRun } from "./drill.tsx";
import { ExerciseItem, type HandsOn } from "./exercise.tsx";
import { CardItem, CheckItem, ClipItem, type ItemHandle } from "./items.tsx";
import { type PartAnswer, PlaylistPart } from "./playlist.tsx";
import { ProbeItem, StoryItem } from "./practice.tsx";
import { ReadingItem } from "./reading.tsx";
import {
	advance,
	appendDue,
	clearSession,
	type ItemResult,
	isDone,
	isHandsOn,
	keyAction,
	keyItem,
	loadSession,
	type Phase,
	passOf,
	pct,
	type Rating,
	record,
	type SessionScope,
	type StoredSession,
	saveSession,
	scopeQuery,
	sessionMinutes,
	setDraft,
	setDrill,
	setParts,
	startSession,
} from "./session.ts";
import "./study.css";

const MAX_DURATION_MS = 300_000;
/** The longest an answer or a video item may say it took (the API's cap). */
const MAX_ITEM_MS = 1_800_000;

/** Where the session returns: the war room it was started from, else the study home. */
export function backOf(scope: string | undefined): string {
	const companyId = new URLSearchParams(scope ?? "").get("companyId");
	return companyId !== null && /^\d+$/.test(companyId)
		? `#study/company/${companyId}`
		: "#study";
}

function newId(): string {
	return crypto.randomUUID();
}

/**
 * Loads the stored session, or asks the API for a new one. A scope (ST6:
 * a company, an application, the mock preset and its round) is part of the
 * request; a stored session of another scope is not resumed.
 */
export function StudySession({
	minutes,
	scope = {},
}: {
	minutes: number;
	scope?: SessionScope;
}) {
	const query = scopeQuery(scope);
	const [state, setState] = useState<StoredSession | null>(() => {
		const stored = loadSession(localStorage, new Date());
		return stored !== null && (stored.scope ?? "") === query ? stored : null;
	});
	const [failure, setFailure] = useState<string | null>(null);
	const scopeRef = useRef(scope);

	useEffect(() => {
		if (state !== null) return;
		let cancelled = false;
		client.study.nextSession({ minutes, ...scopeRef.current }).then(
			(session) => {
				if (cancelled) return;
				const fresh = startSession(session, newId(), new Date(), query);
				if (fresh.items.length > 0) saveSession(localStorage, fresh);
				setState(fresh);
			},
			(error: unknown) => {
				if (!cancelled) setFailure(describeError(error));
			},
		);
		return () => {
			cancelled = true;
		};
	}, [state, minutes, query]);

	const update = useCallback((next: StoredSession) => {
		if (isDone(next)) clearSession(localStorage);
		else saveSession(localStorage, next);
		setState(next);
	}, []);

	return (
		<div className="st-root st-player">
			{failure !== null ? (
				<PlayerShell index={0} total={0} minutes={minutes} meta="">
					<section className="st-item">
						<h2>The session could not be loaded.</h2>
						<p className="st-error">{failure}</p>
						<div className="st-actions">
							<a className="st-btn primary" href="#study">
								Back to Study
							</a>
						</div>
					</section>
				</PlayerShell>
			) : state === null ? (
				<PlayerShell index={0} total={0} minutes={minutes} meta="">
					<p className="st-muted">Putting the session together…</p>
				</PlayerShell>
			) : (
				<Player state={state} update={update} />
			)}
		</div>
	);
}

function PlayerShell({
	index,
	total,
	minutes,
	meta,
	topic,
	back = "#study",
	children,
}: {
	back?: string;
	index: number;
	total: number;
	minutes: number;
	meta: string;
	topic?: string;
	children: ReactNode;
}) {
	return (
		<>
			<div className="st-player-top">
				<a
					className="st-btn ghost"
					href={back}
					title="End session (progress is kept)"
				>
					<span aria-hidden="true">✕</span>
					<span className="st-sr">End session</span>{" "}
					<kbd className="st-kbd">esc</kbd>
				</a>
				<div className="st-segments" aria-hidden="true">
					{Array.from({ length: total }, (_, k) => (
						<i
							// biome-ignore lint/suspicious/noArrayIndexKey: one segment per position
							key={k}
							className={
								k < index
									? "st-segment done"
									: k === index
										? "st-segment now"
										: "st-segment"
							}
						/>
					))}
				</div>
				<span className="st-small st-muted st-num">{minutes} min</span>
			</div>
			<div className="st-player-meta">
				<span>{meta}</span>
				<span>{topic ?? ""}</span>
			</div>
			<main className="st-stage">{children}</main>
		</>
	);
}

function Player({
	state,
	update,
}: {
	state: StoredSession;
	update: (next: StoredSession) => void;
}) {
	const item = state.items[state.index];
	const [phase, setPhase] = useState<Phase>("ask");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const shownAt = useRef(Date.now());
	/** When the last part of a playlist or reading was answered (or the item shown). */
	const partAt = useRef(Date.now());
	const handle = useRef<ItemHandle>(null);
	const latest = useRef(state);
	latest.current = state;
	const back = backOf(state.scope);

	// A new item: back to asking, and its clock starts. A drill reports its
	// own phase (it may resume at an answered step), from its own effect,
	// which runs before this one.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs per item
	useEffect(() => {
		if (latest.current.items[latest.current.index]?.kind !== "drill")
			setPhase("ask");
		setBusy(false);
		setError(null);
		shownAt.current = Date.now();
		partAt.current = Date.now();
		window.scrollTo({ top: 0 });
	}, [state.index, state.items.length]);

	const duration = () =>
		Math.min(MAX_DURATION_MS, Date.now() - shownAt.current);
	const titleOf = (slug: string) =>
		state.topics.find((t) => t.slug === slug)?.title ?? slug;

	const finish = useCallback(
		(result: ItemResult, card?: Parameters<typeof record>[2]) => {
			const recorded = record(latest.current, result, card);
			update(advance(recorded, new Date()));
		},
		[update],
	);

	async function grade(rating: Rating) {
		if (item?.kind !== "card" || busy) return;
		setBusy(true);
		setError(null);
		const durationMs = duration();
		try {
			const result = await client.study.grade({
				id: item.card.id,
				rating,
				durationMs,
				session: state.id,
				pass: passOf(item),
			});
			finish({ kind: "grade", rating, durationMs }, result);
		} catch (e) {
			setBusy(false);
			setError(`The grade was not recorded: ${describeError(e)}`);
		}
	}

	/** A clip's or plain playlist item's tick: sent, then the player moves on. */
	async function watch(watched: boolean) {
		if (busy || item === undefined) return;
		if (item.kind !== "clip" && item.kind !== "playlist") return;
		setBusy(true);
		setError(null);
		const durationMs = Math.min(MAX_ITEM_MS, Date.now() - shownAt.current);
		try {
			await client.study.answer({
				topic: item.topic,
				block: item.block,
				...(item.kind === "playlist" && item.part.mode !== "stops"
					? { item: item.part.item }
					: {}),
				answer: { kind: "clip", watched },
				version: item.pageVersion,
				session: state.id,
				durationMs,
			});
			finish({ kind: "clip", watched, durationMs });
		} catch (e) {
			setBusy(false);
			setError(`The clip was not recorded: ${describeError(e)}`);
		}
	}

	/** Sends the answer to one part of a playlist or reading. */
	async function answerPart(
		part: string,
		answer: PartAnswer,
	): Promise<Verdict | null> {
		if (item?.kind !== "playlist" && item?.kind !== "reading") return null;
		const durationMs = Math.min(MAX_ITEM_MS, Date.now() - partAt.current);
		const result = await client.study.answer({
			topic: item.topic,
			block: item.block,
			item: part,
			answer,
			version: item.pageVersion,
			session: state.id,
			durationMs,
		});
		partAt.current = Date.now();
		return result.verdict as Verdict | null;
	}

	const keepPart = useCallback(
		(part: string, correct: boolean) => {
			const parts = latest.current.parts ?? [];
			const right = latest.current.partsRight ?? [];
			if (!parts.includes(part))
				update(
					setParts(
						latest.current,
						[...parts, part],
						correct ? [...right, part] : right,
					),
				);
		},
		[update],
	);
	const finishParts = useCallback(
		(
			kind: "playlist" | "reading",
			tally: { answered: number; right: number },
		) =>
			finish({
				kind,
				...tally,
				durationMs: Math.min(MAX_ITEM_MS, Date.now() - shownAt.current),
			}),
		[finish],
	);

	const checkDuration = useRef(0);
	const onAnswered = useCallback(() => {
		checkDuration.current = Math.min(
			MAX_DURATION_MS,
			Date.now() - shownAt.current,
		);
		setPhase("answered");
	}, []);
	const saved = useRef<Verdict | null>(null);
	/** An exercise may take long: its answer says up to 30 minutes. */
	const onExerciseAnswered = useCallback(() => {
		checkDuration.current = Math.min(MAX_ITEM_MS, Date.now() - shownAt.current);
		setPhase("answered");
	}, []);

	// The keyboard: one handler on the player.
	useEffect(() => {
		function onKey(event: KeyboardEvent) {
			if (event.metaKey || event.ctrlKey || event.altKey) return;
			const target = event.target as HTMLElement | null;
			if (
				target &&
				(target.isContentEditable ||
					/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
			) {
				if (event.key === "Escape") target.blur();
				return;
			}
			// Enter and Space on a focused button, link or video press it themselves.
			if (
				target &&
				/^(BUTTON|A|VIDEO)$/.test(target.tagName) &&
				(event.key === "Enter" || event.key === " ")
			)
				return;
			if (event.key === "Escape") {
				event.preventDefault();
				navigate(back);
				return;
			}
			if (item === undefined) {
				if (event.key === "Enter") navigate(back);
				return;
			}
			const action = keyAction(keyItem(item), phase, event.key);
			if (action === null) return;
			event.preventDefault();
			if (action.type === "end") navigate(back);
			else handle.current?.act(action);
		}
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [item, phase, back]);

	/** Records a story or probe practice with the session's ID (ST6). */
	async function practise(
		target: { storyId: number } | { probeId: number },
		practised: { outcome: Outcome; covered: number[]; durationMs: number },
	) {
		await client.study.practice({
			...target,
			outcome: practised.outcome,
			covered: practised.covered,
			durationMs: practised.durationMs,
			session: state.id,
		});
	}

	const total = state.items.length;
	if (total === 0) {
		return (
			<PlayerShell
				index={0}
				total={0}
				minutes={state.minutes}
				meta=""
				back={back}
			>
				<section className="st-item end">
					<h2 className="st-end-title">Nothing to study right now.</h2>
					<p className="st-lead">
						{state.scope
							? "Nothing in this scope is due or waiting: no topic, story or probe for these roles needs practice now."
							: "No card is due and every check, clip, playlist and reading is done for now."}
					</p>
					<div className="st-actions center">
						<a className="st-btn primary big" href={back}>
							{back === "#study" ? "Back to Study" : "Back to the war room"}
						</a>
					</div>
				</section>
			</PlayerShell>
		);
	}
	if (item === undefined) {
		return (
			<PlayerShell
				index={total}
				total={total}
				minutes={state.minutes}
				meta="Done"
				back={back}
			>
				<EndScreen state={state} update={update} back={back} />
			</PlayerShell>
		);
	}

	const meta = `Item ${state.index + 1} of ${total}`;
	const topic =
		item.kind === "card"
			? titleOf(item.card.topic)
			: item.kind === "story"
				? "Story"
				: item.kind === "probe"
					? (item.cvItem.title ?? "Your CV")
					: titleOf(item.topic);
	const key = `${state.index}:${total}`;

	return (
		<PlayerShell
			index={state.index}
			total={total}
			minutes={state.minutes}
			meta={"again" in item ? `${meta} · again` : meta}
			topic={topic}
			back={back}
		>
			{item.kind === "card" && (
				<CardItem
					key={key}
					ref={handle}
					card={item.card}
					why={item.why}
					next={item.next}
					topicTitle={topic}
					now={new Date()}
					busy={busy}
					error={error}
					onFlip={() => setPhase("answered")}
					onGrade={(rating) => void grade(rating)}
				/>
			)}
			{item.kind === "check" && isHandsOn(item) && (
				<ExerciseItem
					key={key}
					ref={handle}
					blockKey={item.block}
					topic={item.topic}
					props={item.props as HandsOn}
					dataset={item.dataset?.data ?? null}
					why={item.why}
					mode="session"
					draft={state.draft ?? null}
					onDraft={(draft) => update(setDraft(latest.current, draft))}
					submit={async (answer) => {
						const result = await client.study.answer({
							topic: item.topic,
							block: item.block,
							answer,
							version: item.pageVersion,
							session: state.id,
							durationMs: Math.min(MAX_ITEM_MS, Date.now() - shownAt.current),
						});
						return result.verdict as Verdict | null;
					}}
					run={(query) =>
						client.study.runExercise({
							topic: item.topic,
							block: item.block,
							query,
							version: item.pageVersion,
						})
					}
					onAnswered={onExerciseAnswered}
					onSaved={(verdict) => {
						saved.current = verdict;
					}}
					onContinue={() =>
						finish({
							kind: "check",
							correct: saved.current?.correct ?? false,
							durationMs: checkDuration.current,
						})
					}
				/>
			)}
			{item.kind === "check" && !isHandsOn(item) && (
				<CheckItem
					key={key}
					ref={handle}
					blockKey={item.block}
					topic={item.topic}
					props={item.props as CheckContent}
					why={item.why}
					mode="session"
					submit={async (answer) => {
						const result = await client.study.answer({
							topic: item.topic,
							block: item.block,
							answer,
							version: item.pageVersion,
							session: state.id,
							durationMs: checkDuration.current,
						});
						return result.verdict as Verdict | null;
					}}
					onAnswered={onAnswered}
					onSaved={(verdict) => {
						saved.current = verdict;
					}}
					onContinue={() =>
						finish({
							kind: "check",
							correct: saved.current?.correct ?? false,
							durationMs: checkDuration.current,
						})
					}
				/>
			)}
			{item.kind === "clip" && (
				<ClipItem
					key={key}
					ref={handle}
					props={item.props as ClipProps}
					video={item.video}
					source={item.source}
					why={item.why}
					mode="session"
					busy={busy}
					error={error}
					onDone={(watched) => void watch(watched)}
				/>
			)}
			{item.kind === "playlist" && (
				<PlaylistPart
					key={key}
					ref={handle}
					item={item}
					done={[...item.done, ...(state.parts ?? [])]}
					kept={{ parts: state.parts ?? [], right: state.partsRight ?? [] }}
					submit={answerPart}
					onPart={keepPart}
					onFinish={(tally) => finishParts("playlist", tally)}
					onWatched={(watched) => void watch(watched)}
					onPhase={setPhase}
					busy={busy}
					error={error}
				/>
			)}
			{item.kind === "reading" && (
				<ReadingItem
					key={key}
					ref={handle}
					item={item}
					done={[...item.done, ...(state.parts ?? [])]}
					kept={{ parts: state.parts ?? [], right: state.partsRight ?? [] }}
					submit={answerPart}
					onPart={keepPart}
					onFinish={(tally) => finishParts("reading", tally)}
					onPhase={setPhase}
				/>
			)}
			{item.kind === "story" && (
				<StoryItem
					key={key}
					ref={handle}
					mode="session"
					story={item.story}
					picked={item.picked}
					last={item.last}
					why={item.why}
					onPhase={setPhase}
					submit={(p) => practise({ storyId: item.story.id }, p)}
					onDone={(p) => finish({ kind: "practice", ...p })}
				/>
			)}
			{item.kind === "probe" && (
				<ProbeItem
					key={key}
					ref={handle}
					mode="session"
					probe={item.probe}
					cvItem={item.cvItem}
					last={item.last}
					why={item.why}
					onPhase={setPhase}
					submit={(p) => practise({ probeId: item.probe.id }, p)}
					onDone={(p) => finish({ kind: "practice", ...p })}
				/>
			)}
			{item.kind === "drill" && (
				<DrillRun
					key={key}
					ref={handle}
					topic={item.topic}
					blockKey={item.block}
					props={item.props as DrillProps}
					dataset={item.dataset as SeriesDataset}
					cards={item.cards}
					why={item.why}
					mode="session"
					progress={state.drill ?? { choices: [], step: 0 }}
					onProgress={(progress) => update(setDrill(latest.current, progress))}
					onPhase={setPhase}
					submit={async (choices, durationMs) => {
						const result = await client.study.answer({
							topic: item.topic,
							block: item.block,
							answer: { kind: "drill", choices },
							version: item.pageVersion,
							session: state.id,
							durationMs,
						});
						return result.verdict as DrillVerdict | null;
					}}
					onDone={(verdict) =>
						finish({
							kind: "drill",
							score: verdict.score,
							max: verdict.max,
							choices: latest.current.drill?.choices ?? [],
							durationMs: Math.min(
								1_800_000,
								Date.now() -
									(latest.current.drill?.startedAt ?? shownAt.current),
							),
						})
					}
				/>
			)}
		</PlayerShell>
	);
}

/**
 * "12 minutes, 14 items, 2 topics moved.", each topic's mastery before and
 * after, how many cards are still due, and the cards graded Again that come
 * back if the user stays.
 */
function EndScreen({
	state,
	update,
	back,
}: {
	state: StoredSession;
	update: (next: StoredSession) => void;
	back: string;
}) {
	const load = useCallback(() => client.study.home({}), []);
	const home = useLoad(load);
	const [now, setNow] = useState(() => new Date());
	useEffect(() => {
		if (state.pending.length === 0) return;
		const timer = setInterval(() => setNow(new Date()), 15_000);
		return () => clearInterval(timer);
	}, [state.pending.length]);

	const done = state.results.filter((r) => r !== null).length;
	const drills = state.results.filter(
		(r): r is Extract<ItemResult, { kind: "drill" }> => r?.kind === "drill",
	);
	const doneOf = (kind: "playlist" | "reading") =>
		state.items.filter((it, i) => it.kind === kind && state.results[i] !== null)
			.length;
	const parts = doneOf("playlist");
	const readings = doneOf("reading");
	const handsOn = state.items.filter(
		(it, i) => isHandsOn(it) && state.results[i] !== null,
	).length;
	const minutes = sessionMinutes(state);
	const scope = new URLSearchParams(state.scope ?? "");
	const mock = scope.get("preset") === "mock";
	const practice = practiceTally(state);
	const after = (slug: string) =>
		home.data?.topics.find((t) => t.slug === slug)?.mastery ?? null;
	const moved = home.data
		? state.topics.filter(
				(t) =>
					Math.round((t.mastery ?? -1) * 100) !==
					Math.round((after(t.slug) ?? -1) * 100),
			).length
		: null;
	const dueAgain = state.pending.filter(
		(p) => Date.parse(p.card.due) <= now.getTime(),
	).length;
	const firstBack = state.pending
		.map((p) => Date.parse(p.card.due))
		.sort((a, b) => a - b)[0];

	return (
		<section className="st-item end">
			<div className="st-item-kind center">
				{mock ? "Mock interview done" : "Session done"}
			</div>
			<h2 className="st-end-title">
				{minutes} {minutes === 1 ? "minute" : "minutes"}, {done}{" "}
				{done === 1 ? "item" : "items"}
				{moved === null
					? "."
					: `, ${moved} ${moved === 1 ? "topic" : "topics"} moved.`}
			</h2>
			{drills.length > 0 && (
				<p className="st-lead st-end-drills">
					{drills.length === 1 ? "1 drill" : `${drills.length} drills`}, scored{" "}
					{drills.map((d) => `${d.score} of ${d.max}`).join(", ")}.
				</p>
			)}
			{parts + readings + handsOn > 0 && (
				<p className="st-lead st-end-drills">
					{[
						handsOn > 0
							? `${handsOn} hands-on ${handsOn === 1 ? "exercise" : "exercises"}`
							: null,
						parts > 0
							? `${parts} ${parts === 1 ? "playlist part" : "playlist parts"}`
							: null,
						readings > 0
							? `${readings} ${readings === 1 ? "reading" : "readings"}`
							: null,
					]
						.filter(Boolean)
						.join(", ")
						.replace(/, ([^,]*)$/, " and $1")}
					.
				</p>
			)}
			{practice !== null && <p className="st-lead st-end-drills">{practice}</p>}
			{mock && scope.get("round") === "coding" && (
				<p className="st-lead st-end-drills">
					Coding practice is not in the app yet.
				</p>
			)}
			{mock && (
				<p className="st-small st-muted st-end-drills">
					Every answer was graded by you; nothing was scored by a model.
				</p>
			)}
			<div className="st-end-topics">
				{home.failure && (
					<ErrorNote
						failure={home.failure}
						what="Could not load the new mastery"
					/>
				)}
				{state.topics.map((t) => {
					const value = after(t.slug);
					return (
						<div key={t.slug}>
							<div className="st-row st-small">
								<span>{t.title}</span>
								<span className="st-spacer" />
								<span className="st-muted st-num">
									{pct(t.mastery)} → {home.data ? pct(value) : "…"}
								</span>
							</div>
							<div className="st-bar">
								<i
									className="st-fill"
									style={{
										width: `${Math.round((value ?? t.mastery ?? 0) * 100)}%`,
									}}
								/>
							</div>
						</div>
					);
				})}
				<p className="st-small st-muted st-end-note">
					<DueLine home={home.data} moreDue={state.moreDue} />
					{state.pending.length > 0 && firstBack !== undefined && (
						<>
							{" "}
							{state.pending.length === 1
								? "1 card you marked Again comes back"
								: `${state.pending.length} cards you marked Again come back`}{" "}
							{firstBack <= now.getTime()
								? "now."
								: `in about ${Math.max(1, Math.ceil((firstBack - now.getTime()) / 60_000))} min if you stay.`}
						</>
					)}
				</p>
			</div>
			<div className="st-actions center st-dock">
				{dueAgain > 0 && (
					<button
						type="button"
						className="st-btn big"
						onClick={() => update(appendDue(state, new Date()))}
					>
						Show them again
					</button>
				)}
				<a className="st-btn primary big" href={back}>
					Done <kbd className="st-kbd">⏎</kbd>
				</a>
			</div>
		</section>
	);
}

/** "2 stories told and 3 probes answered: 2 nailed, 2 shaky, 1 blanked." (ST6) */
export function practiceTally(state: StoredSession): string | null {
	const done = state.items.flatMap((item, i) => {
		const result = state.results[i];
		return result?.kind === "practice" ? [{ item, result }] : [];
	});
	if (done.length === 0) return null;
	const stories = done.filter((d) => d.item.kind === "story").length;
	const probes = done.length - stories;
	const parts = [
		stories > 0
			? `${stories} ${stories === 1 ? "story" : "stories"} told`
			: null,
		probes > 0
			? `${probes} ${probes === 1 ? "probe" : "probes"} answered`
			: null,
	].filter(Boolean);
	const counts = (["nailed", "shaky", "blanked"] as const)
		.map((o) => [o, done.filter((d) => d.result.outcome === o).length] as const)
		.filter(([, n]) => n > 0)
		.map(([o, n]) => `${n} ${o}`);
	return `${parts.join(" and ")}: ${counts.join(", ")}.`;
}

function DueLine({
	home,
	moreDue,
}: {
	home: StudyHome | null;
	moreDue: number;
}) {
	if (home === null) {
		return moreDue > 0 ? <>{moreDue} more cards were due.</> : null;
	}
	const due = home.counts.due;
	return (
		<>
			{due === 0
				? "No cards are still due today."
				: due === 1
					? "1 card is still due today."
					: `${due} cards are still due today.`}
		</>
	);
}
