// The interview of an application (ST6): the round kinds as words, and the
// "Next interview" form (date and time, kind, what they said it covers)
// that calls `study.setInterview`. Used by the war room and the submission
// page, each with its own styles around the same fields.

import {
	type InterviewView,
	ROUND_KINDS,
	type RoundKind,
} from "@exporter/contract";
import { type FormEvent, useState } from "react";
import { client, describeError } from "../../client.ts";

export const ROUND_LABEL: Record<RoundKind, string> = {
	recruiter_screen: "Recruiter screen",
	technical: "Technical",
	system_design: "System design",
	coding: "Coding",
	behavioural: "Behavioural",
	hiring_manager: "Hiring manager",
	other: "Other",
};

/** "technical round", "recruiter screen", "round" (no kind word for other or none). */
export function roundWords(kind: RoundKind | null): string {
	if (kind === null || kind === "other") return "round";
	if (kind === "recruiter_screen") return "recruiter screen";
	return `${ROUND_LABEL[kind].toLowerCase()} round`;
}

/** `YYYY-MM-DDTHH:MM` in this browser's time zone, for a datetime-local field. */
export function localInput(iso: string): string {
	const d = new Date(iso);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "Sat 5 Dec, 14:00". */
export function whenText(iso: string): string {
	return new Date(iso).toLocaleString("en-GB", {
		weekday: "short",
		day: "numeric",
		month: "short",
		hour: "2-digit",
		minute: "2-digit",
	});
}

/** "in 3 days", "tomorrow", "today", "3 days ago". */
export function relDays(iso: string, now = new Date()): string {
	const day = (d: Date) =>
		Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
	const n = day(new Date(iso)) - day(now);
	if (n === 0) return "today";
	if (n === 1) return "tomorrow";
	if (n === -1) return "yesterday";
	return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

type Interview = Pick<InterviewView, "at" | "kind" | "covers">;

/**
 * Sets, changes or clears an application's next interview. The kind and
 * "covers" are optional; an empty "covers" clears it.
 */
export function InterviewForm({
	submissionId,
	interview,
	onSaved,
	className = "st-ivform",
	submitLabel,
}: {
	submissionId: number;
	interview: Interview | null;
	onSaved: (interview: InterviewView | null) => void;
	className?: string;
	submitLabel?: string;
}) {
	const [at, setAt] = useState(
		interview === null ? "" : localInput(interview.at),
	);
	const [kind, setKind] = useState<RoundKind | "">(interview?.kind ?? "");
	const [covers, setCovers] = useState(interview?.covers ?? "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function save(event: FormEvent) {
		event.preventDefault();
		if (at === "") {
			setError("Pick the date and time of the interview.");
			return;
		}
		const when = new Date(at);
		if (Number.isNaN(when.getTime())) {
			setError("That date and time is not valid.");
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const result = await client.study.setInterview({
				submissionId,
				at: when.toISOString(),
				kind: kind === "" ? null : kind,
				covers: covers.trim() === "" ? null : covers.trim(),
			});
			onSaved(result.interview);
		} catch (e) {
			setError(describeError(e));
		}
		setBusy(false);
	}

	async function clear() {
		setBusy(true);
		setError(null);
		try {
			await client.study.setInterview({ submissionId, at: null });
			setAt("");
			setKind("");
			setCovers("");
			onSaved(null);
		} catch (e) {
			setError(describeError(e));
		}
		setBusy(false);
	}

	return (
		<form className={className} onSubmit={save} noValidate>
			<div className="st-ivform-row">
				<label>
					<span>Date and time</span>
					<input
						type="datetime-local"
						value={at}
						onChange={(e) => setAt(e.target.value)}
						required
					/>
				</label>
				<label>
					<span>Kind of round</span>
					<select
						value={kind}
						onChange={(e) => setKind(e.target.value as RoundKind | "")}
					>
						<option value="">Not known</option>
						{ROUND_KINDS.map((k) => (
							<option key={k} value={k}>
								{ROUND_LABEL[k]}
							</option>
						))}
					</select>
				</label>
			</div>
			<label>
				<span>What they said it covers (optional)</span>
				<textarea
					rows={2}
					maxLength={500}
					value={covers}
					onChange={(e) => setCovers(e.target.value)}
					placeholder="As the recruiter or the invitation put it"
				/>
			</label>
			{error !== null && (
				<p className="st-error" role="alert">
					{error}
				</p>
			)}
			<div className="st-ivform-actions">
				<button type="submit" className="st-btn primary" disabled={busy}>
					{busy
						? "Saving…"
						: (submitLabel ??
							(interview === null
								? "Set the interview"
								: "Save the interview"))}
				</button>
				{interview !== null && (
					<button
						type="button"
						className="st-btn ghost"
						disabled={busy}
						onClick={() => void clear()}
					>
						Clear it
					</button>
				)}
			</div>
		</form>
	);
}
