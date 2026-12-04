// The debrief form (`#study/debrief/<submissionId>`, ST6 section 4): what
// they asked in a round, each question with a topic (the app's suggestion
// preselected, changeable, or none) and how it went (no default: each must
// be set before Save). "Also mark the application as …" is ticked by
// default (L45). After saving, "Is there a next round?" sets the interview.

import {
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

/** Today in this browser's time zone, `YYYY-MM-DD`. */
function today(): string {
	return new Date().toLocaleDateString("en-CA");
}

type Row = {
	key: number;
	text: string;
	/** The slug picked, "" for untagged; null while the suggestion is still Yuri's to take. */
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
};

export function StudyDebrief({ submissionId }: { submissionId: number }) {
	const load = useCallback(async () => {
		const [submission, topics] = await Promise.all([
			client.submissions.get({ id: submissionId }),
			client.study.listTopics({}),
		]);
		const room =
			submission.companyId === null
				? null
				: await client.study.company({ companyId: submission.companyId });
		const interview =
			room?.applications.find((a) => a.submissionId === submissionId)
				?.interview ?? null;
		return { submission, topics: topics.topics, interview };
	}, [submissionId]);
	const loaded = useLoad(load);
	return (
		<div className="st-root">
			<div className="st-page narrow st-df-page">
				<LoadGate loaded={loaded} what="the application">
					{({ submission, topics, interview }) => (
						<DebriefForm
							subject={{
								id: submission.id,
								title: submission.title,
								companyName: submission.companyName,
								companyId: submission.companyId,
								currentStage: submission.currentStage,
							}}
							interview={interview}
							topics={topics.map((t) => ({ slug: t.slug, title: t.title }))}
							save={(input) => client.study.debrief(input)}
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
	interview,
	topics,
	save,
	suggest,
}: {
	subject: Subject;
	interview: Pick<InterviewView, "at" | "kind"> | null;
	topics: { slug: string; title: string }[];
	save: (input: StudyDebriefInput) => Promise<unknown>;
	suggest: (text: string) => Promise<Suggested>;
}) {
	const day = today();
	const interviewDay =
		interview === null
			? null
			: new Date(interview.at).toLocaleDateString("en-CA");
	const [kind, setKind] = useState<RoundKind | "">(interview?.kind ?? "");
	const [heldOn, setHeldOn] = useState(
		interviewDay !== null && interviewDay <= day ? interviewDay : day,
	);
	const nextKey = useRef(1);
	const blank = (text = ""): Row => ({
		key: nextKey.current++,
		text,
		topic: null,
		suggestion: null,
		outcome: null,
	});
	const [rows, setRows] = useState<Row[]>(() => [blank()]);
	const [paste, setPaste] = useState("");
	const [note, setNote] = useState("");
	const [advance, setAdvance] = useState(true);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [saved, setSaved] = useState(false);

	const canAdvance = kind !== "" && stageBefore(subject.currentStage, kind);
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

	if (saved) {
		return (
			<section className="st-df st-df-done">
				<div className="st-eyebrow">Debrief saved</div>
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
				<div className="st-eyebrow">What did they ask?</div>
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
