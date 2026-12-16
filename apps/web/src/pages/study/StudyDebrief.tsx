// The debrief form (`#study/debrief/<submissionId>`, ST6 section 4): what
// they asked in a round, each question with a topic (the app's suggestion
// preselected, changeable, or none) and how it went (no default: each must
// be set before Save). "Also mark the application as …" is ticked by
// default (L45). After saving, "Is there a next round?" sets the interview.
// The same form edits a debrief (`#study/debrief/<submissionId>?edit=<id>`)
// and deletes it. "Today" is the app's day from the server, and what is
// typed is kept in localStorage until it is saved.

import {
	type DebriefView,
	type InterviewView,
	type Outcome,
	ROUND_KINDS,
	type RoundKind,
	type Stage,
	type StudyDebriefInput,
} from "@exporter/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { client, describeError } from "../../client.ts";
import { LoadGate, useLoad } from "../../components/ui.tsx";
import { InterviewForm, ROUND_LABEL } from "./interview.tsx";
import { OUTCOME_LABEL } from "./practice.tsx";
import { dayText } from "./StudyCompany.tsx";
import "./study.css";

/** What `study.suggestTopics` answers: up to 3 topics, each with the words it matched. */
type Suggested = {
	topics: { slug: string; title: string; matched: string[] }[];
};

const OUTCOMES: readonly Outcome[] = ["nailed", "shaky", "blanked"];
const ORDER: readonly Stage[] = [
	"saved",
	"applied",
	"screening",
	"interviewing",
	"offer",
];

/** The stage a round implies: screening for a recruiter screen, else interviewing. */
export function impliedStage(kind: RoundKind): Stage {
	return kind === "recruiter_screen" ? "screening" : "interviewing";
}

/** Whether the application's stage comes before the one the round implies. */
export function stageBefore(current: Stage, kind: RoundKind): boolean {
	const at = ORDER.indexOf(current);
	return at >= 0 && at < ORDER.indexOf(impliedStage(kind));
}

/**
 * Whether a stage row dated `heldOn` would land before the application's
 * newest row, so it would never become current: the tracker dates a past day
 * at 12:00 UTC and today at the moment it is added.
 */
function beforeNewestRow(
	heldOn: string,
	today: string,
	latestStageAt: string | null,
): boolean {
	if (heldOn === "" || heldOn >= today || latestStageAt === null) return false;
	return (
		new Date(`${heldOn}T12:00:00.000Z`).getTime() <
		new Date(latestStageAt).getTime()
	);
}

/** What the form keeps in localStorage until it is saved. */
type Draft = {
	kind: RoundKind | "";
	heldOn: string;
	note: string;
	advance: boolean;
	rows: { text: string; topic: string | null; outcome: Outcome | null }[];
};

function readDraft(key: string): Draft | null {
	try {
		const text = localStorage.getItem(key);
		return text === null ? null : (JSON.parse(text) as Draft);
	} catch {
		return null;
	}
}

type Row = {
	key: number;
	text: string;
	/** The slug picked, "" for untagged; null while the suggestion is still the user's to take. */
	topic: string | null;
	suggestion: Suggested["topics"] | null;
	outcome: Outcome | null;
};

type Subject = {
	id: number;
	title: string;
	companyName: string;
	companyId: number | null;
	currentStage: Stage;
	/** When the newest stage row was entered; null when there is none. */
	latestStageAt: string | null;
};

export function StudyDebrief({
	submissionId,
	debriefId = null,
}: {
	submissionId: number;
	/** The debrief to edit; null writes a new one. */
	debriefId?: number | null;
}) {
	const load = useCallback(async () => {
		const [submission, topics, home, debriefs] = await Promise.all([
			client.submissions.get({ id: submissionId }),
			client.study.listTopics({}),
			client.study.home({}),
			debriefId === null ? null : client.study.listDebriefs({ submissionId }),
		]);
		const debrief =
			debriefs === null
				? null
				: (debriefs.debriefs.find((d) => d.id === debriefId) ?? null);
		if (debriefId !== null && debrief === null)
			throw new Error(`There is no debrief ${debriefId} on this application.`);
		const room =
			submission.companyId === null
				? null
				: await client.study.company({ companyId: submission.companyId });
		const interview =
			room?.applications.find((a) => a.submissionId === submissionId)
				?.interview ?? null;
		return {
			submission,
			topics: topics.topics,
			interview,
			today: home.today,
			debrief,
		};
	}, [submissionId, debriefId]);
	const loaded = useLoad(load);
	return (
		<div className="st-root">
			<div className="st-page narrow st-df-page">
				<LoadGate loaded={loaded} what="the application">
					{({ submission, topics, interview, today, debrief }) => (
						<DebriefForm
							subject={{
								id: submission.id,
								title: submission.title,
								companyName: submission.companyName,
								companyId: submission.companyId,
								currentStage: submission.currentStage,
								latestStageAt:
									submission.stages
										.map((s) => s.enteredAt)
										.sort()
										.at(-1) ?? null,
							}}
							today={today}
							interview={interview}
							topics={topics.map((t) => ({ slug: t.slug, title: t.title }))}
							debrief={debrief}
							save={(input) =>
								// The ID is the one the form was opened with.
								debrief === null
									? client.study.debrief(input)
									: client.study.updateDebrief({ id: debrief.id, ...input })
							}
							remove={
								debrief === null
									? undefined
									: () => client.study.deleteDebrief({ id: debrief.id })
							}
							suggest={(text) => client.study.suggestTopics({ text })}
						/>
					)}
				</LoadGate>
			</div>
		</div>
	);
}

/** The form itself, with its calls injected; exported for the tests. */
export function DebriefForm({
	subject,
	today: day,
	interview,
	topics,
	debrief = null,
	save,
	remove,
	suggest,
}: {
	subject: Subject;
	/** Today in the app's time zone (`study.home`), `YYYY-MM-DD`. */
	today: string;
	interview: Pick<InterviewView, "at" | "kind"> | null;
	topics: { slug: string; title: string }[];
	/** The debrief being edited, filling the form; null for a new one. */
	debrief?: DebriefView | null;
	save: (input: StudyDebriefInput) => Promise<unknown>;
	/** Deletes the debrief being edited. */
	remove?: () => Promise<unknown>;
	suggest: (text: string) => Promise<Suggested>;
}) {
	const draftKey = `st-debrief-draft:${subject.id}${debrief === null ? "" : `:${debrief.id}`}`;
	// Read once: the draft, else the debrief being edited, else a blank form.
	const [start] = useState((): Draft => {
		const draft = readDraft(draftKey);
		if (draft !== null) return draft;
		if (debrief !== null)
			return {
				kind: debrief.kind,
				heldOn: debrief.heldOn,
				note: debrief.note ?? "",
				advance: false,
				rows: debrief.questions.map((q) => ({
					text: q.text,
					topic: q.topic ?? "",
					outcome: q.outcome,
				})),
			};
		const interviewDay =
			interview === null
				? null
				: new Date(interview.at).toLocaleDateString("en-CA");
		return {
			kind: interview?.kind ?? "",
			heldOn: interviewDay !== null && interviewDay <= day ? interviewDay : day,
			note: "",
			advance: true,
			rows: [{ text: "", topic: null, outcome: null }],
		};
	});
	const [kind, setKind] = useState<RoundKind | "">(start.kind);
	const [heldOn, setHeldOn] = useState(start.heldOn);
	const nextKey = useRef(1);
	const blank = (text = ""): Row => ({
		key: nextKey.current++,
		text,
		topic: null,
		suggestion: null,
		outcome: null,
	});
	const [rows, setRows] = useState<Row[]>(() =>
		start.rows.map((r) => ({
			...blank(r.text),
			topic: r.topic,
			outcome: r.outcome,
		})),
	);
	const [paste, setPaste] = useState("");
	const [note, setNote] = useState(start.note);
	const [advance, setAdvance] = useState(start.advance);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [saved, setSaved] = useState(false);

	// What is typed survives a reload until it is saved.
	useEffect(() => {
		if (saved) return;
		const draft: Draft = {
			kind,
			heldOn,
			note,
			advance,
			rows: rows.map((r) => ({
				text: r.text,
				topic: r.topic,
				outcome: r.outcome,
			})),
		};
		try {
			localStorage.setItem(draftKey, JSON.stringify(draft));
		} catch {
			// Storage full or off: the form still works, it is just not kept.
		}
	}, [draftKey, saved, kind, heldOn, note, advance, rows]);

	const laterStage = beforeNewestRow(heldOn, day, subject.latestStageAt);
	const canAdvance =
		kind !== "" && stageBefore(subject.currentStage, kind) && !laterStage;
	const filled = rows.filter((r) => r.text.trim() !== "");
	const missing: string[] = [];
	if (kind === "") missing.push("the kind of round");
	if (heldOn === "" || heldOn > day) missing.push("a date not after today");
	if (filled.length === 0) missing.push("at least one question");
	const unrated = filled.filter((r) => r.outcome === null).length;
	if (unrated > 0)
		missing.push(
			unrated === 1 ? "how 1 question went" : `how ${unrated} questions went`,
		);
	const ready = missing.length === 0;

	function change(key: number, patch: Partial<Row>) {
		setRows((list) =>
			list.map((r) => (r.key === key ? { ...r, ...patch } : r)),
		);
	}
	function split() {
		const lines = paste
			.split("\n")
			.map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
			.filter((l) => l !== "")
			.slice(0, 20);
		if (lines.length === 0) return;
		setRows((list) =>
			[
				...list.filter((r) => r.text.trim() !== ""),
				...lines.map((l) => blank(l.slice(0, 500))),
			].slice(0, 20),
		);
		setPaste("");
	}

	async function submit() {
		if (!ready || kind === "") return;
		setBusy(true);
		setError(null);
		try {
			await save({
				submissionId: subject.id,
				heldOn,
				kind,
				advanceStage: canAdvance && advance,
				...(note.trim() === "" ? {} : { note: note.trim() }),
				questions: filled.map((r) => {
					const topic = r.topic ?? r.suggestion?.[0]?.slug ?? "";
					return {
						text: r.text.trim(),
						...(topic === "" ? {} : { topic }),
						outcome: r.outcome as Outcome,
					};
				}),
			});
			localStorage.removeItem(draftKey);
			setSaved(true);
		} catch (e) {
			setError(describeError(e));
		}
		setBusy(false);
	}

	const back =
		subject.companyId === null
			? `#submission/${subject.id}`
			: `#study/company/${subject.companyId}`;

	async function deleteIt() {
		if (!remove) return;
		if (!window.confirm("Delete this debrief and its questions?")) return;
		setBusy(true);
		setError(null);
		try {
			await remove();
			localStorage.removeItem(draftKey);
			window.location.hash = back;
		} catch (e) {
			setError(describeError(e));
		}
		setBusy(false);
	}

	if (saved) {
		return (
			<section className="st-df st-df-done">
				<div className="st-eyebrow">
					{debrief === null ? "Debrief saved" : "Debrief updated"}
				</div>
				<h1>
					{subject.companyName} · {kind === "" ? "round" : ROUND_LABEL[kind]}
				</h1>
				<p className="st-muted">
					{filled.length} {filled.length === 1 ? "question" : "questions"} from{" "}
					{dayText(heldOn)}. The topics you tagged move up in your sessions.
				</p>
				<div className="st-df-next">
					<h2>Is there a next round?</h2>
					<InterviewForm
						submissionId={subject.id}
						interview={null}
						onSaved={() => {
							window.location.hash = back;
						}}
						submitLabel="Set the next round"
					/>
				</div>
				<p className="st-df-links">
					<a className="st-btn" href={back}>
						{subject.companyId === null
							? "Back to the application"
							: "Back to the war room"}
					</a>
					<a className="st-btn ghost" href="#study">
						Study home
					</a>
				</p>
			</section>
		);
	}

	return (
		<form
			className="st-df"
			noValidate
			onSubmit={(e) => {
				e.preventDefault();
				void submit();
			}}
		>
			<p className="st-back">
				<a href={back}>
					← {subject.companyId === null ? "Application" : "War room"}
				</a>
			</p>
			<header className="st-df-head">
				<div className="st-eyebrow">
					{debrief === null ? "What did they ask?" : "Edit the debrief"}
				</div>
				<h1>{subject.companyName}</h1>
				<p className="st-muted st-df-title">{subject.title}</p>
			</header>

			<fieldset className="st-df-round">
				<legend>The round</legend>
				<label>
					<span>Kind</span>
					<select
						value={kind}
						onChange={(e) => setKind(e.target.value as RoundKind | "")}
					>
						<option value="">Pick one</option>
						{ROUND_KINDS.map((k) => (
							<option key={k} value={k}>
								{ROUND_LABEL[k]}
							</option>
						))}
					</select>
				</label>
				<label>
					<span>Held on</span>
					<input
						type="date"
						max={day}
						value={heldOn}
						onChange={(e) => setHeldOn(e.target.value)}
					/>
				</label>
			</fieldset>

			<fieldset className="st-df-questions">
				<legend>Questions</legend>
				<label className="st-df-paste">
					<span>Paste or type them, one per line</span>
					<textarea
						rows={3}
						value={paste}
						onChange={(e) => setPaste(e.target.value)}
						placeholder={
							"How would you debug a pod that cannot reach a Service?\nTell me about an incident you led."
						}
					/>
				</label>
				<p>
					<button
						type="button"
						className="st-btn"
						disabled={paste.trim() === ""}
						onClick={split}
					>
						Add these as questions
					</button>
				</p>
				<ol className="st-df-rows">
					{rows.map((row, i) => (
						<QuestionRow
							key={row.key}
							index={i}
							row={row}
							topics={topics}
							suggest={suggest}
							onChange={(patch) => change(row.key, patch)}
							onRemove={
								rows.length > 1
									? () =>
											setRows((list) => list.filter((r) => r.key !== row.key))
									: undefined
							}
						/>
					))}
				</ol>
				<p>
					<button
						type="button"
						className="st-btn ghost"
						disabled={rows.length >= 20}
						onClick={() => setRows((list) => [...list, blank()])}
					>
						+ Add question
					</button>
				</p>
			</fieldset>

			<label className="st-df-note">
				<span>Anything else (optional)</span>
				<textarea
					rows={3}
					maxLength={2000}
					value={note}
					onChange={(e) => setNote(e.target.value)}
				/>
			</label>

			<label className={canAdvance ? "st-df-check" : "st-df-check off"}>
				<input
					type="checkbox"
					checked={canAdvance && advance}
					disabled={!canAdvance}
					onChange={(e) => setAdvance(e.target.checked)}
				/>
				<span>
					{kind === ""
						? "Also mark the application's stage (pick the kind first)"
						: laterStage
							? `Not marking the stage: the application already has a later stage than ${dayText(heldOn)}`
							: canAdvance
								? `Also mark the application as ${impliedStage(kind)} on ${dayText(heldOn || day)}`
								: `The application is already at ${subject.currentStage}`}
				</span>
			</label>

			{error !== null && (
				<p className="st-error" role="alert">
					{error}
				</p>
			)}
			<div className="st-actions st-dock st-df-dock">
				{remove && (
					<button
						type="button"
						className="st-btn ghost"
						disabled={busy}
						onClick={() => void deleteIt()}
					>
						Delete this debrief
					</button>
				)}
				<span className="st-df-missing st-small" aria-live="polite">
					{ready ? "Ready to save." : `Still needed: ${missing.join(", ")}.`}
				</span>
				<button
					type="submit"
					className="st-btn primary"
					disabled={!ready || busy}
				>
					{busy ? "Saving…" : "Save debrief"}
				</button>
			</div>
		</form>
	);
}

function QuestionRow({
	index,
	row,
	topics,
	suggest,
	onChange,
	onRemove,
}: {
	index: number;
	row: Row;
	topics: { slug: string; title: string }[];
	suggest: (text: string) => Promise<Suggested>;
	onChange: (patch: Partial<Row>) => void;
	onRemove?: () => void;
}) {
	const text = row.text.trim();
	const change = useRef(onChange);
	change.current = onChange;
	// The suggestion follows the text, half a second after typing stops.
	useEffect(() => {
		if (text.length < 8) return;
		let live = true;
		const timer = setTimeout(() => {
			suggest(text).then(
				(result) => {
					if (live) change.current({ suggestion: result.topics });
				},
				() => {
					if (live) change.current({ suggestion: [] });
				},
			);
		}, 500);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [text, suggest]);

	const best = row.suggestion?.[0];
	const value = row.topic ?? best?.slug ?? "";
	const id = `st-df-q${row.key}`;
	return (
		<li className="st-df-row">
			<div className="st-df-row-head">
				<label htmlFor={id}>Question {index + 1}</label>
				{onRemove && (
					<button type="button" className="st-linkish" onClick={onRemove}>
						Remove
					</button>
				)}
			</div>
			<textarea
				id={id}
				rows={2}
				maxLength={500}
				value={row.text}
				onChange={(e) => onChange({ text: e.target.value })}
			/>
			<div className="st-df-topic">
				<label>
					<span>Topic</span>
					<select
						value={value}
						onChange={(e) => onChange({ topic: e.target.value })}
					>
						<option value="">Untagged</option>
						{topics.map((t) => (
							<option key={t.slug} value={t.slug}>
								{t.title}
							</option>
						))}
					</select>
				</label>
				<p className="st-df-suggest st-small">
					{best === undefined
						? row.suggestion === null
							? " "
							: "No suggestion: no topic shares its words."
						: row.topic === null || row.topic === best.slug
							? `Suggested: matched “${best.matched.join("”, “")}”`
							: `Suggested ${best.title}`}
				</p>
			</div>
			<fieldset className="st-df-outcome">
				<legend className="st-sr">How did question {index + 1} go?</legend>
				{OUTCOMES.map((o) => (
					<button
						key={o}
						type="button"
						className={o}
						aria-pressed={row.outcome === o}
						onClick={() => onChange({ outcome: o })}
					>
						{OUTCOME_LABEL[o]}
					</button>
				))}
			</fieldset>
		</li>
	);
}
