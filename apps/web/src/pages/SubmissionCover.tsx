import { COVER_LETTER_LIMIT, type Submission } from "@exporter/contract";
import { useCallback, useEffect, useState } from "react";
import { client, failureOf } from "../client.ts";
import { download, printPdf } from "../components/download.ts";
import { ScaledPage } from "../components/page.tsx";
import { CopyButton, ErrorNote, formatNumber } from "../components/ui.tsx";

/** The A4 page width at 96 dpi: what the preview frame is laid out at. */
const PAGE_WIDTH = 794;

const LEAVE_MESSAGE = "The cover letter has text that is not saved. Leave it?";

const PDF_HINT_KEY = "cover:pdfhint";

/**
 * The cover letter tab (`#submission/<id>/cover`): the editor on the left, the
 * page it prints on the right. Save is explicit; the preview follows the
 * editor after a pause and comes from `coverLetterHtml`, the same function the
 * apply driver prints, so what Yuri reviews is what the employer gets.
 */
export function SubmissionCover({
	submission,
	onSaved,
}: {
	submission: Submission;
	onSaved: () => void;
}) {
	// The editor holds the visit's text: the draft survives the ask-and-restore
	// below, which walks off the tab and back, and a reload of the page.
	const [text, setText] = useState(() => {
		try {
			return (
				sessionStorage.getItem(`cover:draft:${submission.id}`) ??
				submission.coverLetter ??
				""
			);
		} catch {
			return submission.coverLetter ?? "";
		}
	});
	const [saved, setSaved] = useState(submission.coverLetter ?? "");
	const [html, setHtml] = useState<string | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const [failure, setFailure] = useState<{
		error: unknown;
		what: string;
	} | null>(null);
	const [busy, setBusy] = useState(false);
	// The hint is for the first use: it stays on this visit, and is gone the next.
	const [pdfHint] = useState(() => {
		try {
			return localStorage.getItem(PDF_HINT_KEY) === null;
		} catch {
			return false;
		}
	});

	const unsaved = text !== saved;
	const over = text.length > COVER_LETTER_LIMIT;
	const slug = submission.title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	const file = `cover-letter-${slug === "" ? String(submission.id) : slug}`;

	// Leaving the tab with unsaved text asks first: the tabs' own links are not
	// the only way out (the nav, the back button and a link in the page all
	// change the hash), so the guard watches the hash, and puts the letter's
	// address back when Yuri keeps editing.
	useEffect(() => {
		if (!unsaved) {
			return;
		}
		const here = `#submission/${submission.id}/cover`;
		const ask = () => {
			if (location.hash === here) {
				return;
			}
			if (!window.confirm(LEAVE_MESSAGE)) {
				location.hash = here;
			}
		};
		window.addEventListener("hashchange", ask);
		return () => window.removeEventListener("hashchange", ask);
	}, [submission.id, unsaved]);

	// Closing the page with unsaved text asks first too.
	useEffect(() => {
		if (!unsaved) {
			return;
		}
		const ask = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = "";
		};
		window.addEventListener("beforeunload", ask);
		return () => window.removeEventListener("beforeunload", ask);
	}, [unsaved]);

	// The draft is the text the API does not have: kept while it differs from
	// the saved letter, and dropped once they match.
	useEffect(() => {
		const key = `cover:draft:${submission.id}`;
		try {
			if (text === saved) {
				sessionStorage.removeItem(key);
			} else {
				sessionStorage.setItem(key, text);
			}
		} catch {
			// The editor just does not keep the draft.
		}
	}, [saved, submission.id, text]);

	// The preview: the editor's text, 400 ms after the last keystroke. Text over
	// the limit is not asked for: the API refuses it, and the counter says what
	// to remove, so the page below stays the last one that fit.
	useEffect(() => {
		if (over) {
			setProblem("The preview pauses while the text is over the limit.");
			return;
		}
		let live = true;
		const timer = window.setTimeout(() => {
			client.submissions.coverLetterHtml({ id: submission.id, text }).then(
				(done) => {
					if (live) {
						setHtml(done.html);
						setProblem(null);
					}
				},
				(error: unknown) => {
					if (live) {
						setProblem(failureOf(error).message);
					}
				},
			);
		}, 400);
		return () => {
			live = false;
			window.clearTimeout(timer);
		};
	}, [over, submission.id, text]);

	const save = useCallback(async () => {
		if (busy || text.trim() === "" || over || text === saved) {
			return;
		}
		setBusy(true);
		setFailure(null);
		try {
			const next = await client.submissions.setCoverLetter({
				id: submission.id,
				text,
			});
			setSaved(next.coverLetter ?? text);
			setText(next.coverLetter ?? text);
			onSaved();
		} catch (error) {
			setFailure({ error, what: "Could not save the cover letter" });
		}
		setBusy(false);
	}, [busy, onSaved, over, saved, submission.id, text]);

	// Cmd-S saves: the shortcut the editor promises.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if ((event.metaKey || event.ctrlKey) && event.key === "s") {
				event.preventDefault();
				void save();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [save]);

	async function remove() {
		if (
			!window.confirm(
				"Delete the cover letter? The submission keeps everything else. This cannot be undone.",
			)
		) {
			return;
		}
		setBusy(true);
		setFailure(null);
		try {
			const next = await client.submissions.deleteCoverLetter({
				id: submission.id,
			});
			setSaved(next.coverLetter ?? "");
			setText(next.coverLetter ?? "");
			onSaved();
		} catch (error) {
			setFailure({ error, what: "Could not delete the cover letter" });
		}
		setBusy(false);
	}

	// The PDF is printed from the text in the editor, rendered now: a click
	// inside the preview's pause must not print the letter before the last edit.
	async function toPdf() {
		setFailure(null);
		try {
			const done = await client.submissions.coverLetterHtml({
				id: submission.id,
				text,
			});
			printPdf(done.html, file);
			try {
				localStorage.setItem(PDF_HINT_KEY, "used");
			} catch {
				// The hint just shows again.
			}
		} catch (error) {
			setFailure({ error, what: "Could not render the cover letter" });
		}
	}

	return (
		<div className="cover-split">
			<section className="panel">
				<div className="cover-tools">
					<button
						type="button"
						disabled={busy || over || !unsaved || text.trim() === ""}
						onClick={() => void save()}
					>
						{busy ? "Saving…" : "Save"}
					</button>
					<CopyButton text={text} disabled={text === ""} />
					<button
						type="button"
						disabled={text === ""}
						onClick={() => download(`${file}.txt`, text, "text/plain")}
					>
						Download text
					</button>
					<button
						type="button"
						disabled={busy || over || text.trim() === ""}
						onClick={() => void toPdf()}
					>
						Download PDF
					</button>
					<button
						type="button"
						disabled={busy || saved === ""}
						onClick={() => void remove()}
					>
						Delete
					</button>
					<span className="cover-grow" />
					{unsaved && <span className="cover-unsaved">not saved</span>}
				</div>
				<textarea
					className="cover-editor"
					aria-label="The cover letter"
					placeholder="Dear …"
					spellCheck
					value={text}
					onChange={(e) => setText(e.target.value)}
				/>
				<p className="muted small">
					{formatNumber(text.length)} of {formatNumber(COVER_LETTER_LIMIT)}{" "}
					characters. A blank line starts a new paragraph. Cmd-S saves.
				</p>
				{over && (
					<p className="cover-error">
						{formatNumber(text.length - COVER_LETTER_LIMIT)} characters over the
						limit: remove them to save.
					</p>
				)}
				{failure !== null && (
					<ErrorNote failure={failureOf(failure.error)} what={failure.what} />
				)}
				{pdfHint && (
					<p className="muted small">
						Choose “Save as PDF” in the print dialog.
					</p>
				)}
			</section>
			<section className="panel">
				<div className="panel-head">
					<h2>Preview</h2>
					<span className="muted small">A4, as printed</span>
				</div>
				{problem !== null && <p className="cover-error">{problem}</p>}
				{html === null ? (
					<p className="muted">Rendering the letter…</p>
				) : (
					<ScaledPage
						className="cover-stage"
						html={html}
						width={PAGE_WIDTH}
						title="The cover letter"
					/>
				)}
			</section>
		</div>
	);
}
