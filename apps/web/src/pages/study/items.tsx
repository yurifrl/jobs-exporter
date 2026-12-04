// The study items, shared by the topic page and the session player: a flash
// card, the three kinds of check, a run of checks (a playlist item's or a
// reading's), a clip, the why chips and the flag button.
// A check grades itself at once with the shared checker from
// `@exporter/blocks` and sends the answer; the server's verdict, from the
// same function, is the one recorded and the one shown if they ever differ.

import {
	type Answer,
	attemptKey,
	type CheckContent,
	gradeLightCheck,
	type PlaylistClip,
	shuffledOrder,
	type Verdict,
} from "@exporter/blocks";
import type { CardView, Chip, ClipVideo, SourceView } from "@exporter/contract";
import {
	type KeyboardEvent,
	type ReactNode,
	type PointerEvent as ReactPointerEvent,
	type Ref,
	useEffect,
	useImperativeHandle,
	useRef,
	useState,
} from "react";
import { client, describeError } from "../../client.ts";
import {
	clipSpan,
	formatInterval,
	type KeyAction,
	type Phase,
	RATINGS,
	type Rating,
} from "./session.ts";
import { FosdemVideo, type VideoController } from "./video.tsx";

/** What the player can make an item do from the keyboard. */
export type ItemHandle = { act: (action: KeyAction) => void };

/** Sends an answer; resolves to the verdict the server recorded. */
export type Submit = (answer: Answer) => Promise<Verdict | null>;

/** Where an item is drawn: one at a time in the player, or in a topic page. */
export type Mode = "session" | "page";

const CHIP_CLASS: Record<Chip["kind"], string> = {
	demand: "st-why",
	source: "st-why source",
	weakness: "st-why weak",
	interview: "st-why interview",
	// ST6's web task gives the debrief chip a style of its own.
	debrief: "st-why interview",
};

/** The why chips, with the text the API wrote. */
/** The longest hyphenated token kept on one line ("dc-2", "us-east-1."). */
const KEEP_MAX = 12;

/**
 * A prompt's text with each short hyphenated token in a no-wrap span, so a
 * heading never breaks "dc-2" into "dc-" and "2" (browsers may break after
 * any hyphen). Longer tokens still break at their hyphens, and CSS
 * (`overflow-wrap: break-word`) breaks a long string that has none.
 */
export function keepTokens(text: string): ReactNode[] {
	return text.split(/(\s+)/).map((part, i) =>
		part.length <= KEEP_MAX && /\w-\w/.test(part) ? (
			// biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed text, in order
			<span key={i} className="st-nobr">
				{part}
			</span>
		) : (
			part
		),
	);
}

export function WhyChips({ chips }: { chips: readonly Chip[] }) {
	if (chips.length === 0) return null;
	return (
		<div className="st-whyrow">
			{chips.map((chip) => (
				<span
					key={`${chip.kind}:${chip.text}`}
					className={CHIP_CLASS[chip.kind]}
				>
					{chip.text}
				</span>
			))}
		</div>
	);
}

function Kbd({ children }: { children: ReactNode }) {
	return <kbd className="st-kbd">{children}</kbd>;
}

// Flag -------------------------------------------------------------------

export type FlagTarget = { cardId: number } | { topic: string; block: string };

/**
 * "Flag": a small note field that reports a bad card or exercise with
 * `study.flag`. The note box floats, so opening it moves nothing.
 */
export function FlagButton({
	target,
	label,
	ref,
}: {
	target: FlagTarget;
	label: string;
	ref?: Ref<{ open: () => void }>;
}) {
	const [open, setOpen] = useState(false);
	const [note, setNote] = useState("");
	const [state, setState] = useState<"idle" | "sending" | "sent" | string>(
		"idle",
	);
	const input = useRef<HTMLInputElement>(null);
	useImperativeHandle(ref, () => ({ open: () => setOpen(true) }), []);
	useEffect(() => {
		if (open) input.current?.focus();
	}, [open]);

	async function send() {
		setState("sending");
		try {
			const trimmed = note.trim();
			await client.study.flag({
				...target,
				...(trimmed === "" ? {} : { note: trimmed }),
			});
			setState("sent");
			setOpen(false);
		} catch (error) {
			setState(describeError(error));
		}
	}

	if (state === "sent") {
		return <span className="st-flag-done">Flagged</span>;
	}
	return (
		<span className="st-flag">
			<button
				type="button"
				className="st-btn ghost small"
				aria-expanded={open}
				onClick={() => setOpen((v) => !v)}
			>
				Flag <Kbd>F</Kbd>
			</button>
			{open && (
				<form
					className="st-flag-box"
					onSubmit={(event) => {
						event.preventDefault();
						void send();
					}}
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							event.stopPropagation();
							setOpen(false);
						}
					}}
				>
					<label>
						<span>What is wrong with this {label}?</span>
						<input
							ref={input}
							value={note}
							maxLength={500}
							placeholder="Optional note"
							onChange={(event) => setNote(event.target.value)}
						/>
					</label>
					<div className="st-flag-actions">
						<button
							type="submit"
							className="st-btn primary small"
							disabled={state === "sending"}
						>
							Flag {label}
						</button>
						<button
							type="button"
							className="st-btn ghost small"
							onClick={() => setOpen(false)}
						>
							Cancel
						</button>
					</div>
					{state !== "idle" && state !== "sending" && (
						<p className="st-error" role="alert">
							{state}
						</p>
					)}
				</form>
			)}
		</span>
	);
}

// Card -------------------------------------------------------------------

/** How far a touch swipe must travel to grade. */
const SWIPE_PX = 70;

/**
 * A flash card in the player: tap or Space flips it, then four grades with
 * the next due date under each, or a swipe (touch only): left for Again,
 * right for Good. The answer's space is held before the flip.
 */
export function CardItem({
	card,
	why,
	next,
	topicTitle,
	now,
	onFlip,
	onGrade,
	busy,
	error,
	ref,
}: {
	card: CardView;
	why: readonly Chip[];
	next: Record<Rating, string> | null;
	topicTitle: string;
	now: Date;
	onFlip: () => void;
	onGrade: (rating: Rating) => void;
	busy: boolean;
	error: string | null;
	ref?: Ref<ItemHandle>;
}) {
	const [flipped, setFlipped] = useState(false);
	const flag = useRef<{ open: () => void }>(null);
	const face = useRef<HTMLDivElement>(null);
	const drag = useRef<{ x0: number; dx: number } | null>(null);
	const [swipe, setSwipe] = useState<"" | "again" | "good">("");

	function flip() {
		if (flipped) return;
		setFlipped(true);
		onFlip();
	}
	function grade(rating: Rating) {
		if (flipped && !busy) onGrade(rating);
	}
	useImperativeHandle(ref, () => ({
		act: (action) => {
			if (action.type === "flip") flip();
			if (action.type === "grade") grade(action.rating);
			if (action.type === "flag") flag.current?.open();
		},
	}));

	function down(event: ReactPointerEvent<HTMLDivElement>) {
		if (event.pointerType === "mouse" || !flipped) return;
		drag.current = { x0: event.clientX, dx: 0 };
		face.current?.classList.add("dragging");
	}
	function move(event: ReactPointerEvent<HTMLDivElement>) {
		const d = drag.current;
		if (d === null || face.current === null) return;
		d.dx = event.clientX - d.x0;
		face.current.style.transform = `translateX(${d.dx}px) rotate(${d.dx / 40}deg)`;
		setSwipe(d.dx < -40 ? "again" : d.dx > 40 ? "good" : "");
	}
	function up() {
		const d = drag.current;
		if (d === null) return;
		drag.current = null;
		face.current?.classList.remove("dragging");
		if (face.current) face.current.style.transform = "";
		setSwipe("");
		if (d.dx < -SWIPE_PX) grade("again");
		else if (d.dx > SWIPE_PX) grade("good");
	}

	return (
		<section className={flipped ? "st-item flipped" : "st-item"}>
			<div className="st-item-kind">
				<span className="st-kind-label">
					Card <span className="st-faint">·</span> {topicTitle}
				</span>
				<FlagButton ref={flag} target={{ cardId: card.id }} label="card" />
			</div>
			{/* biome-ignore lint/a11y/useSemanticElements: a card face holds block text; a button cannot */}
			<div
				ref={face}
				className="st-card-face"
				role="button"
				tabIndex={0}
				aria-label={flipped ? undefined : "Show the answer"}
				data-swipe={swipe || undefined}
				onClick={flip}
				onKeyDown={(event) => {
					if (event.key === "Enter") flip();
				}}
				onPointerDown={down}
				onPointerMove={move}
				onPointerUp={up}
				onPointerCancel={up}
			>
				<div className="st-q">{keepTokens(card.front)}</div>
				<div className="st-a" aria-hidden={!flipped}>
					{card.back}
				</div>
			</div>
			<WhyChips chips={why} />
			<div className="st-card-dock">
				<div className="st-actions center st-flip-hint">
					<span className="st-keyhint">
						<Kbd>space</Kbd> show answer
					</span>
					<button
						type="button"
						className="st-btn primary st-flip-btn"
						onClick={flip}
					>
						Show answer
					</button>
				</div>
				<div className="st-grades" aria-hidden={!flipped}>
					{RATINGS.map((rating, i) => (
						<button
							key={rating}
							type="button"
							className={rating === "again" ? "again" : undefined}
							disabled={!flipped || busy}
							tabIndex={flipped ? 0 : -1}
							onClick={() => grade(rating)}
						>
							<b>
								<Kbd>{i + 1}</Kbd> {RATING_LABEL[rating]}
							</b>
							<span className="st-next">
								{next ? formatInterval(now, next[rating]) : " "}
							</span>
						</button>
					))}
					<p className="st-swipe-hint">
						or swipe the card: left for Again, right for Good
					</p>
				</div>
			</div>
			{error !== null && (
				<p className="st-error" role="alert">
					{error}
				</p>
			)}
		</section>
	);
}

const RATING_LABEL: Record<Rating, string> = {
	again: "Again",
	hard: "Hard",
	good: "Good",
	easy: "Easy",
};

/** A small card on a topic page: click to flip, nothing recorded. */
export function MiniCard({ card, now }: { card: CardView; now: Date }) {
	const [flipped, setFlipped] = useState(false);
	const due = Date.parse(card.due);
	const when =
		card.state === "new"
			? "new"
			: due <= now.getTime()
				? "due today"
				: `in ${formatInterval(now, card.due)}`;
	return (
		<button
			type="button"
			className={flipped ? "st-mini flipped" : "st-mini"}
			aria-pressed={flipped}
			onClick={() => setFlipped((v) => !v)}
		>
			<span className="st-mini-q">{card.front}</span>
			<span className="st-mini-a">{card.back}</span>
			<span className="st-mini-foot">{when} · click to flip</span>
		</button>
	);
}

// Checks -----------------------------------------------------------------

const INVALID_TEXT: Record<string, string> = {
	not_a_number: "Type a number, such as 14.4.",
	bad_choice: "Pick one of the options.",
	not_a_permutation: "Every item must be in the list once.",
	wrong_kind: "This answer does not fit this check.",
};

type Checked = {
	verdict: Verdict;
	/** True while the answer is on its way. */
	saving: boolean;
	error: string | null;
	/** The server's verdict differed from the page's; it is the one shown. */
	mismatch: boolean;
};

/**
 * Grades an answer at once, then sends it. `onSaved` gets the verdict the
 * server recorded (or the page's own when nothing is sent).
 */
function useCheck(
	props: CheckContent,
	submit: Submit | undefined,
	onSaved: ((verdict: Verdict) => void) | undefined,
) {
	const [checked, setChecked] = useState<Checked | null>(null);
	const [invalid, setInvalid] = useState<string | null>(null);
	const last = useRef<Answer | null>(null);

	async function send(answer: Answer, local: Verdict) {
		if (submit === undefined) {
			onSaved?.(local);
			return;
		}
		setChecked({ verdict: local, saving: true, error: null, mismatch: false });
		try {
			const server = (await submit(answer)) ?? local;
			const mismatch = server.correct !== local.correct;
			setChecked({ verdict: server, saving: false, error: null, mismatch });
			onSaved?.(server);
		} catch (error) {
			setChecked({
				verdict: local,
				saving: false,
				error: `The answer was not recorded: ${describeError(error)}`,
				mismatch: false,
			});
		}
	}

	function answer(given: Answer) {
		if (checked !== null) return;
		const local = gradeLightCheck(props, given);
		if ("invalid" in local) {
			setInvalid(INVALID_TEXT[local.invalid] ?? local.invalid);
			return;
		}
		setInvalid(null);
		last.current = given;
		setChecked({ verdict: local, saving: false, error: null, mismatch: false });
		void send(given, local);
	}

	function retry() {
		if (checked === null || last.current === null) return;
		const local = gradeLightCheck(props, last.current);
		if (!("invalid" in local)) void send(last.current, local);
	}

	return { checked, invalid, answer, retry };
}

const LETTERS = "ABCDEF";

function Explain({
	props,
	checked,
	placeholder,
}: {
	props: CheckContent;
	checked: Checked | null;
	placeholder: string;
}) {
	const right = rightText(props);
	const wrong = wrongText(props);
	const correct = checked?.verdict.correct;
	return (
		<div
			className={checked === null ? "st-explain" : "st-explain shown"}
			data-placeholder={placeholder}
			aria-live="polite"
		>
			{/* Both texts share one cell, so the box is as tall before the answer as after it. */}
			<p className={correct === true ? "shown" : undefined}>
				<b className="st-good-text">{right}</b> {props.explain}
			</p>
			<p className={correct === false ? "shown" : undefined}>
				<b className="st-bad-text">{wrong}</b> {props.explain}
			</p>
			{checked?.mismatch && (
				<p className="st-mismatch shown">
					The page graded this differently; this is the result the server
					recorded.
				</p>
			)}
		</div>
	);
}

function unitText(props: Extract<CheckContent, { kind: "numeric" }>): string {
	return props.answer.unit ? ` ${props.answer.unit}` : "";
}

function rightText(props: CheckContent): string {
	if (props.kind === "numeric")
		return `Correct: ${props.answer.value}${unitText(props)}.`;
	return "Correct.";
}

function wrongText(props: CheckContent): string {
	switch (props.kind) {
		case "choice":
			return `Not quite: the answer is ${LETTERS[props.correct]}.`;
		case "numeric": {
			const tolerance =
				props.answer.tolerance > 0 ? ` (± ${props.answer.tolerance})` : "";
			return `Not quite: the answer is ${props.answer.value}${unitText(props)}${tolerance}.`;
		}
		case "order":
			return "Not quite: the marked steps are out of place.";
	}
}

/** The check's own actions in the player: the hint, then Check and Continue in one slot. */
function CheckActions({
	hint,
	canCheck,
	checked,
	onCheck,
	onContinue,
	continueLabel,
	retry,
}: {
	hint: ReactNode;
	canCheck: boolean;
	checked: Checked | null;
	onCheck: (() => void) | null;
	onContinue: () => void;
	continueLabel: string;
	retry: () => void;
}) {
	const done = checked !== null && !checked.saving && checked.error === null;
	return (
		<div className="st-actions st-dock">
			<span className="st-keyhint">{hint}</span>
			<span className="st-spacer" />
			{checked?.error ? (
				<button type="button" className="st-btn primary" onClick={retry}>
					Try again
				</button>
			) : (
				<span className="st-slot">
					{onCheck !== null && (
						<button
							type="button"
							className="st-btn primary"
							hidden={checked !== null}
							disabled={!canCheck}
							onClick={onCheck}
						>
							Check <Kbd>⏎</Kbd>
						</button>
					)}
					<button
						type="button"
						className="st-btn primary"
						hidden={checked === null}
						disabled={!done}
						onClick={onContinue}
					>
						{continueLabel} <Kbd>⏎</Kbd>
					</button>
				</span>
			)}
		</div>
	);
}

export type CheckItemProps = {
	blockKey: string;
	/** A check inside a block (a stop, a playlist's or a reading's check): its key, which seeds an order check's shuffle. */
	itemKey?: string;
	topic: string;
	props: CheckContent;
	why: readonly Chip[];
	mode: Mode;
	/** Replaces "Check · choice" in the player, or goes before the chips on a page: "Stop 1 of 2 · 10:00". */
	label?: ReactNode;
	/** The player's Continue button text. */
	continueLabel?: string;
	submit?: Submit;
	/** The player's: the server recorded this verdict. */
	onSaved?: (verdict: Verdict) => void;
	/** The player's: the item was answered (instant, before the server). */
	onAnswered?: () => void;
	onContinue?: () => void;
	ref?: Ref<ItemHandle>;
};

/** One check of any kind, in the player (`session`) or on a topic page. */
export function CheckItem(p: CheckItemProps) {
	const { checked, invalid, answer, retry } = useCheck(
		p.props,
		p.submit,
		p.onSaved,
	);
	const flag = useRef<{ open: () => void }>(null);
	const body = useRef<{ check: () => void }>(null);
	const answered = checked !== null;
	useEffect(() => {
		if (answered) p.onAnswered?.();
	}, [answered, p.onAnswered]);

	const done = checked !== null && !checked.saving && checked.error === null;
	useImperativeHandle(p.ref, () => ({
		act: (action) => {
			if (action.type === "flag") flag.current?.open();
			if (action.type === "check") body.current?.check();
			if (action.type === "choose" && p.props.kind === "choice")
				answer({ kind: "choice", choice: action.index });
			if (action.type === "continue" && done) p.onContinue?.();
		},
	}));

	const kindLabel = p.props.kind;
	const session = p.mode === "session";
	const Prompt = session ? "h2" : "p";
	const placeholder =
		p.props.kind === "choice"
			? "Pick an answer to see why"
			: "Check to see the working";

	return (
		<section
			className={`${session ? "st-item" : "st-check"}${answered ? " answered" : ""}`}
		>
			<div className="st-item-kind">
				{session ? (
					<span className="st-kind-label">
						{p.label ?? (
							<>
								Check <span className="st-faint">·</span> {kindLabel}
							</>
						)}
					</span>
				) : (
					// On a topic page the block label names the kind; its chips sit here.
					<span className="st-kind-label">
						{p.label}
						<WhyChips chips={p.why} />
					</span>
				)}
				<FlagButton
					ref={flag}
					target={{ topic: p.topic, block: p.blockKey }}
					label="exercise"
				/>
			</div>
			<Prompt className={session ? undefined : "st-check-q"}>
				{keepTokens(p.props.prompt)}
			</Prompt>
			{session && <WhyChips chips={p.why} />}
			{p.props.kind === "choice" && (
				<Choices
					props={p.props}
					verdict={checked?.verdict ?? null}
					onPick={(choice) => answer({ kind: "choice", choice })}
				/>
			)}
			{p.props.kind === "numeric" && (
				<NumericInput
					ref={body}
					props={p.props}
					verdict={checked?.verdict ?? null}
					onCheck={(text) => answer({ kind: "numeric", text })}
					mode={p.mode}
				/>
			)}
			{p.props.kind === "order" && (
				<OrderList
					ref={body}
					blockKey={attemptKey(p.blockKey, p.itemKey)}
					props={p.props}
					verdict={checked?.verdict ?? null}
					onCheck={(order) => answer({ kind: "order", order })}
					mode={p.mode}
				/>
			)}
			<p className="st-invalid" role={invalid ? "alert" : undefined}>
				{invalid ?? " "}
			</p>
			<Explain props={p.props} checked={checked} placeholder={placeholder} />
			{!session && checked?.error && (
				<p className="st-error" role="alert">
					{checked.error}{" "}
					<button type="button" className="st-btn small" onClick={retry}>
						Try again
					</button>
				</p>
			)}
			{session && (
				<CheckActions
					hint={
						p.props.kind === "choice" ? (
							<>
								<Kbd>A</Kbd>–<Kbd>{LETTERS[p.props.options.length - 1]}</Kbd> to
								answer
							</>
						) : p.props.kind === "order" ? (
							<>
								<Kbd>space</Kbd> pick up, <Kbd>↑</Kbd>
								<Kbd>↓</Kbd> move
							</>
						) : null
					}
					canCheck
					checked={checked}
					onCheck={
						p.props.kind === "choice" ? null : () => body.current?.check()
					}
					onContinue={() => p.onContinue?.()}
					continueLabel={p.continueLabel ?? "Continue"}
					retry={retry}
				/>
			)}
		</section>
	);
}

function Choices({
	props,
	verdict,
	onPick,
}: {
	props: Extract<CheckContent, { kind: "choice" }>;
	verdict: Verdict | null;
	onPick: (choice: number) => void;
}) {
	const v = verdict?.kind === "choice" ? verdict : null;
	return (
		<div className="st-choices">
			{props.options.map((option, i) => {
				const state =
					v === null
						? ""
						: i === v.right
							? " right"
							: i === v.chosen
								? " wrong"
								: "";
				return (
					<button
						// biome-ignore lint/suspicious/noArrayIndexKey: options are texts in a fixed order
						key={i}
						type="button"
						className={`st-choice${state}`}
						aria-disabled={v !== null}
						onClick={() => onPick(i)}
					>
						<span className="st-k">{LETTERS[i]}</span>
						<span>{option}</span>
						<span className="st-mark" aria-hidden="true" />
					</button>
				);
			})}
		</div>
	);
}

function NumericInput({
	props,
	verdict,
	onCheck,
	mode,
	ref,
}: {
	props: Extract<CheckContent, { kind: "numeric" }>;
	verdict: Verdict | null;
	onCheck: (text: string) => void;
	mode: Mode;
	ref?: Ref<{ check: () => void }>;
}) {
	const [text, setText] = useState("");
	const input = useRef<HTMLInputElement>(null);
	useImperativeHandle(ref, () => ({ check: () => onCheck(text) }));
	// Checked: leave the field, so Enter reaches the player and continues.
	useEffect(() => {
		if (verdict !== null && document.activeElement === input.current)
			input.current?.blur();
	}, [verdict]);
	const state = verdict === null ? "" : verdict.correct ? " right" : " wrong";
	return (
		<div className="st-numeric">
			<input
				ref={input}
				className={`st-val${state}`}
				inputMode="decimal"
				autoComplete="off"
				spellCheck={false}
				aria-label="Your answer"
				readOnly={verdict !== null}
				// biome-ignore lint/a11y/noAutofocus: the player shows one item; its field is the only thing to do
				autoFocus={mode === "session"}
				value={text}
				onChange={(event) => setText(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Enter" && verdict === null) {
						event.preventDefault();
						onCheck(text);
					}
				}}
			/>
			{props.answer.unit && (
				<span className="st-muted">{props.answer.unit}</span>
			)}
			{mode === "page" && (
				<button
					type="button"
					className="st-btn"
					hidden={verdict !== null}
					onClick={() => onCheck(text)}
				>
					Check
				</button>
			)}
		</div>
	);
}

/**
 * The order check: the items shuffled by `shuffledOrder(blockKey)`, as the
 * API does. Drag a row by its grip, or Tab to it, Space to pick it up, the
 * arrows to move it and Space to drop it.
 */
function OrderList({
	blockKey,
	props,
	verdict,
	onCheck,
	mode,
	ref,
}: {
	blockKey: string;
	props: Extract<CheckContent, { kind: "order" }>;
	verdict: Verdict | null;
	onCheck: (order: number[]) => void;
	mode: Mode;
	ref?: Ref<{ check: () => void }>;
}) {
	const [order, setOrder] = useState(() =>
		shuffledOrder(blockKey, props.items.length),
	);
	const [picked, setPicked] = useState<number | null>(null);
	const list = useRef<HTMLOListElement>(null);
	const dragging = useRef<number | null>(null);
	const [dragItem, setDragItem] = useState<number | null>(null);
	useImperativeHandle(ref, () => ({ check: () => onCheck(order) }));
	const v = verdict?.kind === "order" ? verdict : null;
	const misplaced = new Map(
		(v?.misplaced ?? []).map((m) => [m.position, m.belongsAt]),
	);

	function move(from: number, to: number) {
		if (to < 0 || to >= order.length || from === to) return;
		const next = order.slice();
		const [item] = next.splice(from, 1);
		next.splice(to, 0, item as number);
		setOrder(next);
	}
	function focusRow(position: number) {
		requestAnimationFrame(() => {
			const row = list.current?.children[position] as HTMLElement | undefined;
			row?.focus();
		});
	}
	function key(event: KeyboardEvent<HTMLLIElement>, position: number) {
		if (v !== null) return;
		if (event.key === " ") {
			event.preventDefault();
			event.stopPropagation();
			setPicked(picked === null ? position : null);
		} else if (
			picked !== null &&
			(event.key === "ArrowUp" || event.key === "ArrowDown")
		) {
			event.preventDefault();
			event.stopPropagation();
			const to = position + (event.key === "ArrowUp" ? -1 : 1);
			if (to >= 0 && to < order.length) {
				move(position, to);
				setPicked(to);
				focusRow(to);
			}
		}
	}
	function gripDown(
		event: ReactPointerEvent<HTMLSpanElement>,
		position: number,
	) {
		if (v !== null) return;
		event.preventDefault();
		(event.target as HTMLElement).setPointerCapture?.(event.pointerId);
		dragging.current = position;
		setDragItem(order[position] ?? null);
	}
	function gripMove(event: ReactPointerEvent<HTMLSpanElement>) {
		const from = dragging.current;
		if (from === null || list.current === null) return;
		const rows = [...list.current.children] as HTMLElement[];
		let to = from;
		rows.forEach((row, i) => {
			const box = row.getBoundingClientRect();
			if (event.clientY > box.top && event.clientY < box.bottom) to = i;
		});
		if (to !== from) {
			move(from, to);
			dragging.current = to;
		}
	}
	function gripUp() {
		dragging.current = null;
		setDragItem(null);
	}

	return (
		<div className="st-order-wrap">
			<ol ref={list} className="st-order" aria-label="Your order">
				{order.map((item, position) => {
					const belongs = misplaced.get(position);
					const cls = [
						belongs !== undefined ? "misplaced" : "",
						v?.correct || (v !== null && belongs === undefined)
							? "inplace"
							: "",
						picked === position || dragItem === item ? "dragging" : "",
					]
						.filter(Boolean)
						.join(" ");
					return (
						<li
							key={item}
							className={cls || undefined}
							tabIndex={v === null ? 0 : -1}
							aria-grabbed={picked === position}
							onKeyDown={(event) => key(event, position)}
						>
							<span
								className="st-grip"
								aria-hidden="true"
								onPointerDown={(event) => gripDown(event, position)}
								onPointerMove={gripMove}
								onPointerUp={gripUp}
								onPointerCancel={gripUp}
							/>
							<span className="st-n">{position + 1}</span>
							<span>{props.items[item]}</span>
							<span className="st-pos" aria-hidden={belongs === undefined}>
								{belongs === undefined
									? "belongs at 0"
									: `belongs at ${belongs + 1}`}
							</span>
						</li>
					);
				})}
			</ol>
			{mode === "page" && (
				<button
					type="button"
					className="st-btn"
					hidden={v !== null}
					onClick={() => onCheck(order)}
				>
					Check the order
				</button>
			)}
		</div>
	);
}

// A run of checks ----------------------------------------------------------

/** A check inside a block, with its key: a per-clip item's or a reading's. */
export type KeyedCheck = CheckContent & { key: string };

/**
 * A block's checks one after another in the player (a per-clip item's, a
 * reading's): each answer is sent with its key, Continue goes to the next
 * check, and after the last one `onFinish` gets the tally. Checks in `skip`
 * were answered before (a reload) and are not asked again.
 */
export function CheckSequence({
	topic,
	blockKey,
	checks,
	skip,
	kept = { parts: [], right: [] },
	label,
	submit,
	onPart,
	onFinish,
	onPhase,
	ref,
}: {
	topic: string;
	blockKey: string;
	checks: readonly KeyedCheck[];
	skip: readonly string[];
	/** The checks answered in this session before a reload, and those right: the tally starts from them. */
	kept?: { parts: readonly string[]; right: readonly string[] };
	/** "Question", "Check": the label reads "Question 1 of 2". */
	label: string;
	submit: (item: string, answer: Answer) => Promise<Verdict | null>;
	/** The server recorded this check's answer. */
	onPart?: (item: string, correct: boolean) => void;
	onFinish: (tally: { answered: number; right: number }) => void;
	onPhase?: (phase: Phase) => void;
	ref?: Ref<ItemHandle>;
}) {
	// Fixed when the item opens: a check answered here joins `skip` (kept for
	// a reload) and must stay on screen with its explanation.
	const [todo] = useState(() => checks.filter((c) => !skip.includes(c.key)));
	const [index, setIndex] = useState(0);
	const keys = checks.map((c) => c.key);
	const tally = useRef({
		answered: kept.parts.filter((k) => keys.includes(k)).length,
		right: kept.right.filter((k) => keys.includes(k)).length,
	});
	const inner = useRef<ItemHandle>(null);
	const current = todo[index];
	useImperativeHandle(ref, () => ({
		act: (action) => {
			if (current === undefined) {
				if (action.type === "continue" || action.type === "check")
					onFinish(tally.current);
				return;
			}
			inner.current?.act(action);
		},
	}));
	if (current === undefined) {
		return (
			<div className="st-actions st-dock">
				<span className="st-keyhint">Every question here is answered.</span>
				<span className="st-spacer" />
				<button
					type="button"
					className="st-btn primary"
					onClick={() => onFinish(tally.current)}
				>
					Continue <Kbd>⏎</Kbd>
				</button>
			</div>
		);
	}
	const last = index === todo.length - 1;
	return (
		<CheckItem
			key={current.key}
			ref={inner}
			blockKey={blockKey}
			itemKey={current.key}
			topic={topic}
			props={current}
			why={[]}
			mode="session"
			label={`${label} ${checks.indexOf(current) + 1} of ${checks.length}`}
			continueLabel={last ? "Continue" : "Next question"}
			submit={(answer) => submit(current.key, answer)}
			onAnswered={() => onPhase?.("answered")}
			onSaved={(verdict) => {
				tally.current = {
					answered: tally.current.answered + 1,
					right: tally.current.right + (verdict.correct ? 1 : 0),
				};
				onPart?.(current.key, verdict.correct);
			}}
			onContinue={() => {
				if (last) {
					onFinish(tally.current);
					return;
				}
				setIndex(index + 1);
				onPhase?.("ask");
			}}
		/>
	);
}

// Clip -------------------------------------------------------------------

/**
 * A clip: a span of one FOSDEM talk, played in `FosdemVideo`. In the player,
 * "I watched it" records `watched: true` (Yuri's word) and Skip `watched:
 * false`; Space plays or pauses. On a topic page it plays and records
 * nothing. A plain playlist item is drawn the same way.
 */
export function ClipItem({
	props,
	video,
	source,
	why,
	mode,
	label,
	busy,
	error,
	onDone,
	ref,
}: {
	props: PlaylistClip;
	video: ClipVideo | null;
	source: SourceView | null;
	why: readonly Chip[];
	mode: Mode;
	/** The player's kind label; "Clip" by default. */
	label?: ReactNode;
	busy?: boolean;
	error?: string | null;
	onDone?: (watched: boolean) => void;
	ref?: Ref<ItemHandle>;
}) {
	const player = useRef<VideoController>(null);
	const done = useRef<HTMLButtonElement>(null);
	useImperativeHandle(ref, () => ({
		act: (action) => {
			if (action.type === "play") {
				const c = player.current;
				if (c) void (c.paused() ? c.play() : c.pause());
				return;
			}
			if (busy) return;
			if (action.type === "watched") onDone?.(true);
			if (action.type === "skip") onDone?.(false);
		},
	}));
	const span = clipSpan(props.start, props.end);
	if (mode === "page") {
		return (
			<>
				<FosdemVideo video={video} clip={props} controller={player} />
				<p className="st-clip-note">{props.takeaway}</p>
			</>
		);
	}
	return (
		<section className="st-item">
			<div className="st-item-kind">
				<span className="st-kind-label">
					{label ?? "Clip"} <span className="st-faint">·</span>{" "}
					<span className="st-num">{span}</span>
				</span>
			</div>
			<h2>{props.title}</h2>
			<WhyChips chips={why} />
			<FosdemVideo
				video={video}
				clip={props}
				controller={player}
				onEnded={() => done.current?.focus()}
			/>
			<p className="st-lead">{props.takeaway}</p>
			{source && <p className="st-source-line">{source.title}</p>}
			<div className="st-actions st-dock">
				<span className="st-keyhint">
					<Kbd>space</Kbd> play or pause
				</span>
				<span className="st-spacer" />
				<button
					ref={done}
					type="button"
					className="st-btn primary"
					disabled={busy}
					onClick={() => onDone?.(true)}
				>
					I watched it <Kbd>⏎</Kbd>
				</button>
				<button
					type="button"
					className="st-btn ghost"
					disabled={busy}
					onClick={() => onDone?.(false)}
				>
					Skip <Kbd>S</Kbd>
				</button>
			</div>
			{error && (
				<p className="st-error" role="alert">
					{error}
				</p>
			)}
		</section>
	);
}
