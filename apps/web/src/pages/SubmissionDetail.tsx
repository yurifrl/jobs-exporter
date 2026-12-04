import {
	FIELD_TYPES,
	type Field,
	type FieldInput,
	type FieldValue,
	type InterviewView,
	isCoverLetterLabel,
	MONEY_PERIODS,
	STAGES,
	type Stage,
	type Submission,
	type Suggestion,
} from "@exporter/contract";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { type FocusEvent, type FormEvent, useCallback, useState } from "react";
import { client, type Failure, failureOf } from "../client.ts";
import { CoverLetterValue } from "../components/CoverLetterValue.tsx";
import {
	CopyButton,
	ErrorNote,
	ExternalLink,
	formatDate,
	LoadGate,
	useLoad,
} from "../components/ui.tsx";
import { navigate } from "../route.ts";
import { SubmissionAgents } from "./SubmissionAgents.tsx";
import { SubmissionApply } from "./SubmissionApply.tsx";
import { SubmissionCover } from "./SubmissionCover.tsx";
import { ReadForm } from "./SubmissionForm.tsx";
import { SubmissionMail } from "./SubmissionMail.tsx";
import { lastSubmissionsHash } from "./Submissions.tsx";
import { InterviewForm, ROUND_LABEL, whenText } from "./study/interview.tsx";

/**
 * Runs one call at a time for one control: clears the last failure, shows
 * `busy`, keeps the failure when the call fails, calls `onDone` when it works.
 * Gives the call's answer, or `ok: false` when it failed.
 */
function useAction(onDone: () => void) {
	const [failure, setFailure] = useState<Failure | null>(null);
	const [busy, setBusy] = useState(false);
	async function run<T>(
		call: () => Promise<T>,
	): Promise<{ ok: true; value: T } | { ok: false }> {
		setFailure(null);
		setBusy(true);
		try {
			const value = await call();
			onDone();
			setBusy(false);
			return { ok: true, value };
		} catch (error) {
			setFailure(failureOf(error));
			setBusy(false);
			return { ok: false };
		}
	}
	return { failure, busy, run, clear: () => setFailure(null) };
}

export function SubmissionDetail({
	id,
	sub,
}: {
	id: number | null;
	/** `apply` in `#submission/<id>/apply`: the approval screen. */
	sub: string | null;
}) {
	const load = useCallback(() => {
		if (id === null) {
			return Promise.reject(new Error("No submission ID in the address."));
		}
		return client.submissions.get({ id });
	}, [id]);
	const loaded = useLoad(load);
	const { reload } = loaded;
	const refresh = useCallback(() => reload({ quiet: true }), [reload]);

	return (
		<section className="panel">
			<div className="panel-head">
				<a href={lastSubmissionsHash}>← Back to submissions</a>
				<button
					type="button"
					disabled={loaded.loading}
					onClick={() => reload()}
				>
					Refresh
				</button>
			</div>
			<LoadGate loaded={loaded} what="the submission">
				{(submission) => (
					<Body
						key={submission.id}
						submission={submission}
						onSaved={refresh}
						sub={sub}
					/>
				)}
			</LoadGate>
		</section>
	);
}

function Body({
	submission,
	onSaved,
	sub,
}: {
	submission: Submission;
	onSaved: () => void;
	sub: string | null;
}) {
	// The approval screen: at the top when an AI asked for it, or when the
	// address names it; otherwise under the fields.
	const onTop =
		submission.applyAction === "awaiting_approval" || sub === "apply";
	const apply = (
		<SubmissionApply
			submission={submission}
			onSaved={onSaved}
			focus={sub === "apply"}
		/>
	);
	const tabs = <Tabs submission={submission} on={sub} />;

	if (sub === "cover") {
		return (
			<article className="sm-edit">
				<Header submission={submission} onSaved={onSaved} />
				{tabs}
				<SubmissionCover submission={submission} onSaved={onSaved} />
			</article>
		);
	}

	return (
		<article className="sm-edit">
			<Header submission={submission} onSaved={onSaved} />
			{tabs}
			{onTop && apply}
			<PostingPanel postingId={submission.postingId} />

			<Suggestions submission={submission} onSaved={onSaved} />

			<div className="sm-section">
				<div className="panel-head">
					<h3>Fields</h3>
					<CopyButton
						label="Copy all"
						text={async () =>
							(await client.submissions.text({ id: submission.id })).text
						}
					/>
				</div>
				{submission.fields.length === 0 ? (
					<p className="empty">
						No fields yet. An AI fills them from the employer's form, or add one
						below.
					</p>
				) : (
					<ul className="sm-fields">
						{submission.fields.map((field) => (
							<FieldRow
								key={field.id}
								submissionId={submission.id}
								field={field}
								coverLetter={submission.coverLetter}
								onSaved={onSaved}
							/>
						))}
					</ul>
				)}
				<AddField submission={submission} onSaved={onSaved} />
			</div>

			<CvAttach submission={submission} onSaved={onSaved} />
			{!onTop && apply}
			<div className="sm-section">
				<NoteText
					label="Note"
					value={submission.note}
					rows={8}
					save={(value) =>
						client.submissions.update({ id: submission.id, note: value })
					}
					onSaved={onSaved}
				/>
			</div>

			<SubmissionMail submissionId={submission.id} />

			<SubmissionAgents submissionId={submission.id} />

			<Stages submission={submission} onSaved={onSaved} />
		</article>
	);
}

/**
 * The submission page's tabs (SM9): the submission itself, and its cover
 * letter with a dot when one is written. Leaving the letter with unsaved text
 * is asked about by the letter's own tab, which holds those edits.
 */
function Tabs({
	submission,
	on,
}: {
	submission: Submission;
	on: string | null;
}) {
	const base = `#submission/${submission.id}`;
	const letter = on === "cover";

	return (
		<nav className="sm-tabs" aria-label="This submission and its cover letter">
			<a
				href={base}
				className={letter ? "sm-tab" : "sm-tab active"}
				aria-current={letter ? undefined : "page"}
			>
				Submission
			</a>
			<a
				href={`${base}/cover`}
				className={letter ? "sm-tab active" : "sm-tab"}
				aria-current={letter ? "page" : undefined}
			>
				Cover letter
				{submission.coverLetter !== null && (
					<span className="sm-tabs-dot" title="The letter is written" />
				)}
			</a>
		</nav>
	);
}

// CV ----------------------------------------------------------------------

/** A name not taken by another CV: `base`, then `base 2`, `base 3`. */
function freeName(base: string, taken: ReadonlySet<string>): string {
	if (!taken.has(base)) return base;
	let n = 2;
	while (taken.has(`${base} ${n}`)) n++;
	return `${base} ${n}`;
}

/**
 * The CV attached to the submission (a snapshot of it): pick any CV, open it,
 * attach it or take a new snapshot, or fork it for this job and attach the fork.
 */
function CvAttach({
	submission,
	onSaved,
}: {
	submission: Submission;
	onSaved: () => void;
}) {
	/** The CV chosen in the list; null means the default (attached, else first for this job). */
	const [picked, setPicked] = useState<number | null>(null);
	/** The open "Fork which CV?" form: the CV to fork (null: none, an empty CV) and the name. */
	const [form, setForm] = useState<{
		sourceId: number | null;
		name: string;
		edited: boolean;
	} | null>(null);
	const [forkedId, setForkedId] = useState<number | null>(null);
	const versions = useLoad(useCallback(() => client.cv.listVersions({}), []));
	const attach = useAction(onSaved);
	const fork = useAction(() => {});

	const all = versions.data?.versions ?? [];
	const forThisJob = all.filter((v) => v.submissionId === submission.id);
	const others = all.filter((v) => v.submissionId !== submission.id);
	const attachedId = submission.cvVersionId;
	const selectedId =
		picked ??
		(attachedId !== null && all.some((v) => v.id === attachedId)
			? attachedId
			: (forThisJob[0]?.id ?? null));
	const selected = all.find((v) => v.id === selectedId);
	const isAttached = selected !== undefined && selected.id === attachedId;
	const busy = attach.busy || fork.busy;

	function option(version: (typeof all)[number]) {
		return (
			<option key={version.id} value={version.id}>
				{version.name}
				{version.needsApproval ? " (needs approval)" : ""}
			</option>
		);
	}

	const takenNames = new Set(all.map((v) => v.name));

	function suggestedName(sourceId: number | null): string {
		const source = all.find((v) => v.id === sourceId);
		return freeName(
			source === undefined
				? submission.companyName
				: `${source.name} · ${submission.companyName}`,
			takenNames,
		);
	}

	function startFork(sourceId: number | null) {
		setForm({ sourceId, name: suggestedName(sourceId), edited: false });
	}

	/** Fork `sourceId` for this job (an empty CV when null) and attach the fork. */
	async function forkAndAttach(event: FormEvent) {
		event.preventDefault();
		if (form === null) return;
		const { sourceId, name } = form;
		const created = await fork.run(() =>
			client.cv.createVersion({
				name: name.trim(),
				...(sourceId === null ? {} : { fromVersionId: sourceId }),
				submissionId: submission.id,
			}),
		);
		if (!created.ok) return;
		const forkId = created.value.id;
		// A refused attach keeps the fork: it is already linked to this job.
		// An empty CV is not attached: there is nothing to snapshot yet.
		if (sourceId !== null) {
			await attach.run(() =>
				client.submissions.attachCv({ id: submission.id, versionId: forkId }),
			);
		}
		setForm(null);
		setForkedId(forkId);
		setPicked(forkId);
		versions.reload({ quiet: true });
	}

	return (
		<div className="sm-section">
			<h3>CV</h3>
			<p>
				{submission.cvRevisionId === null ? (
					<span className="muted">No CV attached.</span>
				) : (
					<>
						Attached:{" "}
						{attachedId === null ? (
							<strong>
								{submission.cvVersionName ?? "a CV that was deleted"}
							</strong>
						) : (
							<a href={`#cv/${attachedId}`}>
								{submission.cvVersionName ?? `CV ${attachedId}`}
							</a>
						)}{" "}
						(a snapshot).{" "}
						<button
							type="button"
							className="sm-small-button"
							disabled={busy}
							onClick={() =>
								void attach.run(() =>
									client.submissions.attachCv({
										id: submission.id,
										versionId: null,
									}),
								)
							}
						>
							Detach
						</button>
					</>
				)}
			</p>
			<p className="muted small">
				Cover letter:{" "}
				<a href={`#submission/${submission.id}/cover`}>
					{submission.coverLetter === null ? "not written" : "written"}
				</a>
			</p>
			<div className="sm-form-row sm-edit">
				<label>
					CV
					<select
						value={selectedId ?? ""}
						onChange={(e) => {
							setPicked(e.target.value === "" ? null : Number(e.target.value));
						}}
					>
						<option value="">Choose a CV</option>
						{forThisJob.length > 0 && (
							<optgroup label="For this job">{forThisJob.map(option)}</optgroup>
						)}
						{others.length > 0 && (
							<optgroup label="Other CVs">{others.map(option)}</optgroup>
						)}
					</select>
				</label>
				{selected !== undefined && (
					<>
						<a href={`#cv/${selected.id}`}>Open</a>
						<button
							type="button"
							disabled={busy}
							onClick={() =>
								void attach.run(() =>
									client.submissions.attachCv({
										id: submission.id,
										versionId: selected.id,
									}),
								)
							}
						>
							{attach.busy
								? "Attaching…"
								: isAttached
									? "Update snapshot"
									: "Attach"}
						</button>
						<button
							type="button"
							disabled={busy}
							onClick={() => startFork(selected.id)}
						>
							Fork for this job
						</button>
					</>
				)}
				<button
					type="button"
					disabled={busy}
					onClick={() => startFork(selectedId)}
				>
					New CV
				</button>
			</div>
			{form !== null && (
				<form
					className="sm-form-row sm-edit"
					onSubmit={(event) => void forkAndAttach(event)}
				>
					{all.length > 0 && (
						<label>
							Fork which CV?
							<select
								value={form.sourceId ?? ""}
								onChange={(e) => {
									const sourceId =
										e.target.value === "" ? null : Number(e.target.value);
									setForm({
										sourceId,
										name: form.edited ? form.name : suggestedName(sourceId),
										edited: form.edited,
									});
								}}
							>
								<option value="">None (an empty CV)</option>
								{forThisJob.length > 0 && (
									<optgroup label="For this job">
										{forThisJob.map(option)}
									</optgroup>
								)}
								{others.length > 0 && (
									<optgroup label="Other CVs">{others.map(option)}</optgroup>
								)}
							</select>
						</label>
					)}
					<label>
						Name
						<input
							type="text"
							value={form.name}
							spellCheck={false}
							// biome-ignore lint/a11y/noAutofocus: the New CV click asked for this box
							autoFocus
							onChange={(e) =>
								setForm({ ...form, name: e.target.value, edited: true })
							}
							onKeyDown={(e) => e.key === "Escape" && setForm(null)}
						/>
					</label>
					<button
						type="submit"
						className="primary"
						disabled={busy || form.name.trim() === ""}
					>
						{fork.busy
							? "Creating…"
							: form.sourceId === null
								? "Create"
								: "Create and attach"}
					</button>
					<button type="button" onClick={() => setForm(null)}>
						Cancel
					</button>
				</form>
			)}
			{forkedId !== null && (
				<p className="small">
					Created for this job. <a href={`#cv/${forkedId}`}>Edit the fork</a>
				</p>
			)}
			<p className="muted small">
				Attaching keeps a snapshot of the CV. Edits to the CV after attaching do
				not reach the submission until you press Update snapshot. A CV Claude
				changed can be attached, but the submission is not sent until you
				approve the CV.
			</p>
			{fork.failure !== null && (
				<ErrorNote failure={fork.failure} what="Could not fork the CV" />
			)}
			{attach.failure !== null && (
				<ErrorNote failure={attach.failure} what="Could not attach the CV" />
			)}
		</div>
	);
}

// Header ------------------------------------------------------------------

function Header({
	submission,
	onSaved,
}: {
	submission: Submission;
	onSaved: () => void;
}) {
	const [picking, setPicking] = useState(false);
	const link = useAction(onSaved);
	const remove = useAction(() => navigate(lastSubmissionsHash));
	const { company } = submission;

	function setCompany(companyId: number | null) {
		void link
			.run(() => client.submissions.update({ id: submission.id, companyId }))
			.then((outcome) => outcome.ok && setPicking(false));
	}

	return (
		<div className="sm-header">
			<h2>{submission.title}</h2>
			<div className="sm-company">
				<span>{submission.companyName}</span>
				{company !== null && (
					<>
						<span className="muted">· company record</span>
						<a href={`#company/${company.id}`}>{company.name}</a>
						<a href={`#study/company/${company.id}`}>War room</a>
						<button
							type="button"
							className="sm-small-button"
							onClick={() => setPicking((open) => !open)}
						>
							change
						</button>
						<button
							type="button"
							className="sm-small-button"
							disabled={link.busy}
							onClick={() => setCompany(null)}
						>
							unlink
						</button>
					</>
				)}
				{company === null && (
					<button
						type="button"
						className="sm-small-button"
						onClick={() => setPicking((open) => !open)}
					>
						Link a company
					</button>
				)}
			</div>
			{picking && (
				<CompanyPicker
					currentId={company?.id ?? null}
					busy={link.busy}
					onPick={setCompany}
					onClose={() => setPicking(false)}
				/>
			)}
			{link.failure !== null && (
				<ErrorNote failure={link.failure} what="Could not change the company" />
			)}
			<div className="sm-line">
				<span className={`badge stage-${submission.currentStage}`}>
					{submission.currentStage}
				</span>
				{submission.formUrl !== null && (
					<>
						<ExternalLink href={submission.formUrl}>Open the form</ExternalLink>
						<ReadForm submissionId={submission.id} onSaved={onSaved} />
					</>
				)}
				{submission.postingId !== null && (
					<a href={`#posting/${submission.postingId}`}>The posting</a>
				)}
				<button
					type="button"
					disabled={remove.busy}
					onClick={() => {
						if (
							window.confirm(
								`Delete the submission "${submission.title}" with its fields and stage history? This cannot be undone.`,
							)
						) {
							void remove.run(() =>
								client.submissions.delete({ id: submission.id }),
							);
						}
					}}
				>
					Delete submission
				</button>
			</div>
			{remove.failure !== null && (
				<ErrorNote
					failure={remove.failure}
					what="Could not delete the submission"
				/>
			)}
		</div>
	);
}

function CompanyPicker({
	currentId,
	busy,
	onPick,
	onClose,
}: {
	currentId: number | null;
	busy: boolean;
	onPick: (companyId: number) => void;
	onClose: () => void;
}) {
	const load = useCallback(() => client.companies.list({ limit: 500 }), []);
	const loaded = useLoad(load);
	return (
		<div className="sm-picker">
			<div className="panel-head">
				<strong>Pick a company</strong>
				<button type="button" className="sm-small-button" onClick={onClose}>
					Close
				</button>
			</div>
			<LoadGate loaded={loaded} what="companies">
				{(data) =>
					data.companies.length === 0 ? (
						<p className="empty">
							No companies yet. Create one on the{" "}
							<a href="#companies">Companies</a> tab.
						</p>
					) : (
						<ul>
							{data.companies.map((company) => (
								<li key={company.id}>
									{company.id === currentId ? (
										<span>
											{company.name} <span className="muted">(linked)</span>
										</span>
									) : (
										<button
											type="button"
											className="sm-small-button"
											disabled={busy}
											onClick={() => onPick(company.id)}
										>
											{company.name}
										</button>
									)}
								</li>
							))}
						</ul>
					)
				}
			</LoadGate>
		</div>
	);
}

/** The stored posting beside the submission: title, company, links, description. */
function PostingPanel({ postingId }: { postingId: number | null }) {
	const load = useCallback(
		async () =>
			postingId === null ? null : await client.postings.get({ id: postingId }),
		[postingId],
	);
	const loaded = useLoad(load);
	if (postingId === null) {
		return null;
	}
	return (
		<div className="sm-section sm-posting-panel">
			{loaded.failure !== null && (
				<ErrorNote failure={loaded.failure} what="Could not load the posting" />
			)}
			{loaded.data !== null && (
				<>
					<h3>
						<a href={`#posting/${loaded.data.posting.id}`}>
							{loaded.data.posting.title}
						</a>{" "}
						<span className="muted">at {loaded.data.posting.company}</span>
					</h3>
					<p className="links">
						<ExternalLink href={loaded.data.posting.url}>
							Open the posting
						</ExternalLink>
						{loaded.data.posting.applyUrl !== null && (
							<ExternalLink href={loaded.data.posting.applyUrl}>
								Apply link
							</ExternalLink>
						)}
					</p>
					<p className="muted small">Third-party text, shown as plain text.</p>
					{loaded.data.posting.description.trim() === "" ? (
						<p className="empty">The source gave no description.</p>
					) : (
						<div className="description">{loaded.data.posting.description}</div>
					)}
				</>
			)}
		</div>
	);
}

// Suggestions from the profile -----------------------------------------------

/**
 * The reviewed profile entries that fit fields with no value, each with "Use";
 * "Use all" takes every one. A use is `setFields` with `fromProfile`.
 */
function Suggestions({
	submission,
	onSaved,
}: {
	submission: Submission;
	onSaved: () => void;
}) {
	// Read again whenever the submission changes, so a used suggestion goes.
	// biome-ignore lint/correctness/useExhaustiveDependencies: updatedAt only says "read again".
	const load = useCallback(
		() => client.submissions.suggestions({ id: submission.id }),
		[submission.id, submission.updatedAt],
	);
	const loaded = useLoad(load);
	const [skipped, setSkipped] = useState<string | null>(null);
	const action = useAction(onSaved);

	async function use(suggestions: Suggestion[]) {
		setSkipped(null);
		const outcome = await action.run(() =>
			client.submissions.setFields({
				id: submission.id,
				fields: suggestions.map((s) => ({
					id: s.fieldId,
					fromProfile: s.entryKey,
				})),
			}),
		);
		if (outcome.ok && outcome.value.skipped.length > 0) {
			setSkipped(
				outcome.value.skipped.map((s) => `${s.label}: ${s.reason}`).join("; "),
			);
		}
	}

	if (loaded.failure !== null) {
		return (
			<div className="sm-section">
				<ErrorNote
					failure={loaded.failure}
					what="Could not load the profile suggestions"
				/>
			</div>
		);
	}
	const suggestions = loaded.data?.suggestions ?? [];
	if (suggestions.length === 0) {
		return null;
	}
	return (
		<div className="sm-section">
			<div className="panel-head">
				<h3>From your profile</h3>
				<button
					type="button"
					disabled={action.busy}
					onClick={() => void use(suggestions)}
				>
					Use all
				</button>
			</div>
			<ul className="sm-suggestions">
				{suggestions.map((suggestion) => (
					<li key={suggestion.fieldId}>
						<span className="sm-suggestion-field">{suggestion.fieldLabel}</span>
						<span className="sm-suggestion-value">{suggestion.valueText}</span>
						<span className="muted small">
							<code>{suggestion.entryKey}</code> · matched by{" "}
							{suggestion.matchedBy}
						</span>
						<button
							type="button"
							className="sm-small-button"
							disabled={action.busy}
							onClick={() => void use([suggestion])}
						>
							Use
						</button>
					</li>
				))}
			</ul>
			{skipped !== null && <p className="field-error">Skipped: {skipped}</p>}
			{action.failure !== null && (
				<ErrorNote failure={action.failure} what="Could not use the entry" />
			)}
		</div>
	);
}

// Fields ------------------------------------------------------------------

/** What every input of one field holds while Yuri edits it. */
type Draft = {
	text: string;
	date: string;
	amount: string;
	currency: string;
	period: string;
	fileName: string;
	fileLocation: string;
	yesNo: string;
	choices: string[];
	choicesText: string;
};

function draftOf(field: Field): Draft {
	const value = field.value;
	return {
		text: value?.text ?? "",
		date: value?.date ?? "",
		amount: value?.amount === undefined ? "" : String(value.amount),
		currency: value?.currency ?? "",
		period: value?.period ?? "",
		fileName: value?.fileName ?? "",
		fileLocation: value?.fileLocation ?? "",
		yesNo: value?.yesNo === undefined ? "" : value.yesNo ? "yes" : "no",
		choices: value?.choices ?? [],
		choicesText: (value?.choices ?? []).join("\n"),
	};
}

/** The draft parts the field's type uses, to tell whether Yuri changed them. */
function partsOf(field: Field, draft: Draft): string[] {
	switch (field.type) {
		case "multi_choice":
			return field.options.length > 0 ? draft.choices : [draft.choicesText];
		case "yes_no":
			return [draft.yesNo];
		case "date":
			return [draft.date];
		case "money":
			return [draft.amount, draft.currency, draft.period];
		case "file":
			return [draft.fileName, draft.fileLocation];
		default:
			return [draft.text];
	}
}

type Parsed =
	| { ok: true; value: FieldValue | null }
	| { ok: false; message: string };

/**
 * The value the draft stands for: `null` when every part is empty, a message
 * when a money or file value is only partly filled.
 */
function parseDraft(field: Field, draft: Draft): Parsed {
	switch (field.type) {
		case "multi_choice": {
			const choices =
				field.options.length > 0
					? draft.choices
					: draft.choicesText
							.split("\n")
							.map((line) => line.trim())
							.filter((line) => line !== "");
			return { ok: true, value: choices.length === 0 ? null : { choices } };
		}
		case "yes_no":
			return {
				ok: true,
				value: draft.yesNo === "" ? null : { yesNo: draft.yesNo === "yes" },
			};
		case "date":
			return {
				ok: true,
				value: draft.date === "" ? null : { date: draft.date },
			};
		case "money": {
			const amount = draft.amount.trim();
			const currency = draft.currency.trim();
			const period = MONEY_PERIODS.find((p) => p === draft.period);
			if (amount === "" && currency === "" && period === undefined) {
				return { ok: true, value: null };
			}
			if (amount === "" || currency === "" || period === undefined) {
				return {
					ok: false,
					message:
						"Fill the amount, the currency and the period, or empty all three.",
				};
			}
			const number = Number(amount);
			if (!Number.isFinite(number)) {
				return { ok: false, message: "The amount must be a number." };
			}
			return { ok: true, value: { amount: number, currency, period } };
		}
		case "file": {
			const fileName = draft.fileName.trim();
			const fileLocation = draft.fileLocation.trim();
			if (fileName === "" && fileLocation === "") {
				return { ok: true, value: null };
			}
			if (fileName === "") {
				return { ok: false, message: "A file needs a name." };
			}
			return {
				ok: true,
				value: {
					fileName,
					...(fileLocation === "" ? {} : { fileLocation }),
				},
			};
		}
		case "long_text":
			return {
				ok: true,
				value: draft.text.trim() === "" ? null : { text: draft.text },
			};
		default:
			return {
				ok: true,
				value: draft.text.trim() === "" ? null : { text: draft.text.trim() },
			};
	}
}

/** A value as the text form prints it, for the copy button. */
function valueText(value: FieldValue): string {
	if (value.choices !== undefined) {
		return value.choices.join("\n");
	}
	if (value.yesNo !== undefined) {
		return value.yesNo ? "Yes" : "No";
	}
	if (value.amount !== undefined) {
		return `${value.amount} ${(value.currency ?? "").toUpperCase()} per ${value.period ?? ""}`;
	}
	if (value.fileName !== undefined) {
		return value.fileLocation === undefined
			? value.fileName
			: `${value.fileName} (${value.fileLocation})`;
	}
	return value.date ?? value.text ?? "";
}

function FieldRow({
	submissionId,
	field,
	coverLetter,
	onSaved,
}: {
	submissionId: number;
	field: Field;
	/** The letter the page shows for a field that asks for one; null when none. */
	coverLetter: string | null;
	onSaved: () => void;
}) {
	const [draft, setDraft] = useState<Draft>(() => draftOf(field));
	// When the stored value changes (a save, a refresh), the inputs show it.
	const stored = JSON.stringify(field.value);
	const [seen, setSeen] = useState(stored);
	if (seen !== stored) {
		setSeen(stored);
		setDraft(draftOf(field));
	}
	const [message, setMessage] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	// A field that asks for a letter, before the letter is its value: `own`
	// swaps the letter for the field's own editor (S64).
	const [own, setOwn] = useState(false);
	const action = useAction(onSaved);

	function change(patch: Partial<Draft>, save: boolean) {
		const next = { ...draft, ...patch };
		setDraft(next);
		if (save) {
			void commit(next);
		}
	}

	async function commit(next: Draft) {
		const same =
			JSON.stringify(partsOf(field, next)) ===
			JSON.stringify(partsOf(field, draftOf(field)));
		if (same) {
			setMessage(null);
			action.clear();
			return;
		}
		const parsed = parseDraft(field, next);
		if (!parsed.ok) {
			setMessage(parsed.message);
			return;
		}
		setMessage(null);
		if (JSON.stringify(parsed.value) === JSON.stringify(field.value)) {
			return;
		}
		const item: FieldInput = { id: field.id, value: parsed.value };
		await action.run(() =>
			client.submissions.setFields({ id: submissionId, fields: [item] }),
		);
	}

	const parsedNow = parseDraft(field, draft);
	// The letter is written once, in its tab; a field that asks for one shows
	// it rather than an empty box.
	const cover = field.value === null && isCoverLetterLabel(field.label);
	const showsLetter = cover && !own;
	const letter = showsLetter ? coverLetter : null;
	const copyText =
		letter ??
		(parsedNow.ok && parsedNow.value !== null
			? valueText(parsedNow.value)
			: "");
	const inputId = `field-${field.id}`;
	const blur = () => void commit(draft);
	// A group of inputs saves when focus leaves the whole group.
	const groupBlur = (event: FocusEvent<HTMLElement>) => {
		if (!event.currentTarget.contains(event.relatedTarget)) {
			void commit(draft);
		}
	};

	return (
		<li className="sm-field">
			<div className="sm-field-label">
				<label htmlFor={showsLetter ? undefined : inputId}>{field.label}</label>{" "}
				{field.required && (
					<span className="required" title="The form requires this field">
						required
					</span>
				)}
				<span className="muted small"> · {field.type}</span>
				{field.hint !== null && (
					<span className="sm-field-hint">{field.hint}</span>
				)}
				{field.profileKey !== null && (
					<span className="sm-field-hint">
						from profile: <code>{field.profileKey}</code>
					</span>
				)}
				{cover && <span className="sm-field-hint">from the cover letter</span>}
			</div>
			<div className="sm-field-control">
				{showsLetter ? (
					<CoverLetterValue
						submissionId={submissionId}
						letter={coverLetter}
						onOwn={() => setOwn(true)}
					/>
				) : (
					<>
						{(field.type === "text" || field.type === "link") && (
							<input
								id={inputId}
								value={draft.text}
								onChange={(e) => change({ text: e.target.value }, false)}
								onBlur={blur}
							/>
						)}
						{field.type === "long_text" && (
							<textarea
								id={inputId}
								rows={4}
								value={draft.text}
								onChange={(e) => change({ text: e.target.value }, false)}
								onBlur={blur}
							/>
						)}
						{field.type === "choice" &&
							(field.options.length > 0 ? (
								<select
									id={inputId}
									value={draft.text}
									onChange={(e) => change({ text: e.target.value }, true)}
								>
									<option value="" />
									{draft.text !== "" && !field.options.includes(draft.text) && (
										<option value={draft.text}>
											{draft.text} (not in the list)
										</option>
									)}
									{field.options.map((option) => (
										<option key={option} value={option}>
											{option}
										</option>
									))}
								</select>
							) : (
								<input
									id={inputId}
									value={draft.text}
									onChange={(e) => change({ text: e.target.value }, false)}
									onBlur={blur}
								/>
							))}
						{field.type === "multi_choice" &&
							(field.options.length > 0 ? (
								<fieldset className="sm-checks" id={inputId}>
									{[
										...field.options,
										...draft.choices.filter((c) => !field.options.includes(c)),
									].map((option) => (
										<label key={option} className="check">
											<input
												type="checkbox"
												checked={draft.choices.includes(option)}
												onChange={(e) =>
													change(
														{
															choices: e.target.checked
																? [...draft.choices, option]
																: draft.choices.filter((c) => c !== option),
														},
														true,
													)
												}
											/>
											{option}
											{!field.options.includes(option) && (
												<span className="muted"> (not in the list)</span>
											)}
										</label>
									))}
								</fieldset>
							) : (
								<textarea
									id={inputId}
									rows={3}
									placeholder="One entry per line"
									value={draft.choicesText}
									onChange={(e) =>
										change({ choicesText: e.target.value }, false)
									}
									onBlur={blur}
								/>
							))}
						{field.type === "yes_no" && (
							<select
								id={inputId}
								value={draft.yesNo}
								onChange={(e) => change({ yesNo: e.target.value }, true)}
							>
								<option value="" />
								<option value="yes">Yes</option>
								<option value="no">No</option>
							</select>
						)}
						{field.type === "date" && (
							<input
								id={inputId}
								type="date"
								value={draft.date}
								onChange={(e) => change({ date: e.target.value }, false)}
								onBlur={blur}
							/>
						)}
						{field.type === "money" && (
							<fieldset className="sm-field-parts" onBlur={groupBlur}>
								<input
									id={inputId}
									inputMode="decimal"
									placeholder="Amount"
									aria-label={`${field.label}: amount`}
									value={draft.amount}
									onChange={(e) => change({ amount: e.target.value }, false)}
								/>
								<input
									className="narrow"
									placeholder="USD"
									maxLength={3}
									aria-label={`${field.label}: currency`}
									value={draft.currency}
									onChange={(e) => change({ currency: e.target.value }, false)}
								/>
								<select
									aria-label={`${field.label}: period`}
									value={draft.period}
									onChange={(e) => change({ period: e.target.value }, true)}
								>
									<option value="" />
									{MONEY_PERIODS.map((period) => (
										<option key={period} value={period}>
											per {period}
										</option>
									))}
								</select>
							</fieldset>
						)}
						{field.type === "file" && (
							<fieldset className="sm-field-parts" onBlur={groupBlur}>
								<input
									id={inputId}
									placeholder="File name"
									aria-label={`${field.label}: file name`}
									value={draft.fileName}
									onChange={(e) => change({ fileName: e.target.value }, false)}
								/>
								<input
									placeholder="Location"
									aria-label={`${field.label}: file location`}
									value={draft.fileLocation}
									onChange={(e) =>
										change({ fileLocation: e.target.value }, false)
									}
								/>
							</fieldset>
						)}
						{field.type === "link" && <LinkAfter value={field.value?.text} />}
						{cover && (
							<button
								type="button"
								className="sm-small-button"
								onClick={() => setOwn(false)}
							>
								Use the cover letter instead
							</button>
						)}
					</>
				)}
			</div>
			<div className="sm-field-actions">
				{field.value !== null && field.valueOrigin !== null && (
					<span
						className={`origin origin-${field.valueOrigin}`}
						title={
							field.originNote ??
							(field.valueOrigin === "ai"
								? "Written by an AI"
								: "Typed by Yuri")
						}
					>
						{field.valueOrigin === "ai" ? "AI" : "Yuri"}
					</span>
				)}
				<CopyButton text={copyText} disabled={copyText === ""} />
				{field.value !== null && (
					<button
						type="button"
						className="sm-small-button"
						onClick={() => setSaving((open) => !open)}
					>
						Save to profile
					</button>
				)}
				<button
					type="button"
					className="sm-small-button"
					disabled={action.busy}
					onClick={() => {
						if (
							window.confirm(
								`Remove the field "${field.label}"? This cannot be undone.`,
							)
						) {
							void action.run(() =>
								client.submissions.deleteField({
									id: submissionId,
									fieldId: field.id,
								}),
							);
						}
					}}
				>
					Remove
				</button>
			</div>
			{saving && field.value !== null && (
				<div className="sm-field-error">
					<SaveToProfile
						submissionId={submissionId}
						field={field}
						onClose={() => setSaving(false)}
					/>
				</div>
			)}
			{(message !== null || action.failure !== null || action.busy) && (
				<div className="sm-field-error">
					{action.busy && <span className="muted small">Saving…</span>}
					{message !== null && <p className="field-error">{message}</p>}
					{action.failure !== null && (
						<ErrorNote failure={action.failure} what="Could not save" />
					)}
				</div>
			)}
		</li>
	);
}

/** The key to propose for a field: `answers.` and the label as a slug. */
function proposedKey(label: string): string {
	const slug = label
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 40)
		.replace(/_+$/g, "");
	return `answers.${slug === "" ? "answer" : slug}`;
}

/** Asks for a key and saves the field's label, type and value as a profile entry. */
function SaveToProfile({
	submissionId,
	field,
	onClose,
}: {
	submissionId: number;
	field: Field;
	onClose: () => void;
}) {
	const [key, setKey] = useState(() => proposedKey(field.label));
	const [message, setMessage] = useState<string | null>(null);
	const [saved, setSaved] = useState<string | null>(null);
	const action = useAction(() => undefined);

	async function save() {
		setSaved(null);
		const name = key.trim();
		if (!/^[a-z0-9_]+(\.[a-z0-9_]+)+$/.test(name)) {
			setMessage(
				"A key looks like section.name: lower-case letters, digits and underscores.",
			);
			return;
		}
		setMessage(null);
		const outcome = await action.run(() =>
			client.profile.set({
				entries: [
					{
						key: name,
						label: field.label,
						type: field.type,
						value: field.value,
						sourceSubmissionId: submissionId,
					},
				],
			}),
		);
		if (!outcome.ok) {
			return;
		}
		const reason = outcome.value.skipped[0]?.reason;
		if (reason === undefined) {
			setSaved(name);
		} else {
			setMessage(`Not saved: ${reason}.`);
		}
	}

	return (
		<div className="sm-form">
			<label>
				Save this value to your profile as
				<input value={key} onChange={(e) => setKey(e.target.value)} />
			</label>
			{message !== null && <p className="field-error">{message}</p>}
			{action.failure !== null && (
				<ErrorNote
					failure={action.failure}
					what="Could not save to the profile"
				/>
			)}
			{saved !== null && (
				<p className="good">
					Saved as <code>{saved}</code>. See it on the{" "}
					<a href="#profile">Profile</a> tab.
				</p>
			)}
			<div className="op-actions">
				<button
					type="button"
					disabled={action.busy}
					onClick={() => void save()}
				>
					{action.busy ? "Saving…" : "Save to profile"}
				</button>
				<button type="button" onClick={onClose}>
					Close
				</button>
			</div>
		</div>
	);
}

/** The saved link, opened in another tab. */
function LinkAfter({ value }: { value: string | undefined }) {
	return value === undefined ? null : (
		<div className="sm-link-after">
			<ExternalLink href={value}>Open the link</ExternalLink>
		</div>
	);
}

function AddField({
	submission,
	onSaved,
}: {
	submission: Submission;
	onSaved: () => void;
}) {
	const [open, setOpen] = useState(false);
	const [label, setLabel] = useState("");
	const [type, setType] = useState<Field["type"]>("text");
	const [required, setRequired] = useState(false);
	const [options, setOptions] = useState("");
	const [message, setMessage] = useState<string | null>(null);
	const action = useAction(onSaved);
	const hasOptions = type === "choice" || type === "multi_choice";

	async function submit(event: FormEvent) {
		event.preventDefault();
		const name = label.trim();
		if (name === "") {
			setMessage("A label is required.");
			return;
		}
		// The API finds a field by label, so a repeated label would edit it.
		if (
			submission.fields.some(
				(f) => f.label.trim().toLowerCase() === name.toLowerCase(),
			)
		) {
			setMessage("This submission already has a field with that label.");
			return;
		}
		setMessage(null);
		const optionList = options
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line !== "");
		const item: FieldInput = {
			label: name,
			type,
			required,
			...(hasOptions && optionList.length > 0 ? { options: optionList } : {}),
		};
		const outcome = await action.run(() =>
			client.submissions.setFields({ id: submission.id, fields: [item] }),
		);
		if (outcome.ok) {
			setLabel("");
			setOptions("");
			setRequired(false);
			setType("text");
			setOpen(false);
		}
	}

	if (!open) {
		return (
			<p>
				<button type="button" onClick={() => setOpen(true)}>
					Add field
				</button>
			</p>
		);
	}
	return (
		<form className="sm-form" onSubmit={submit} noValidate>
			<div className="sm-form-row">
				<label>
					<span>
						Label <span className="required">*</span>
					</span>
					<input value={label} onChange={(e) => setLabel(e.target.value)} />
				</label>
				<label>
					Type
					<select
						value={type}
						onChange={(e) => setType(e.target.value as Field["type"])}
					>
						{FIELD_TYPES.map((name) => (
							<option key={name} value={name}>
								{name}
							</option>
						))}
					</select>
				</label>
				<label className="check">
					<input
						type="checkbox"
						checked={required}
						onChange={(e) => setRequired(e.target.checked)}
					/>
					Required
				</label>
			</div>
			{hasOptions && (
				<label>
					Options, one per line
					<textarea
						rows={4}
						value={options}
						onChange={(e) => setOptions(e.target.value)}
					/>
				</label>
			)}
			{message !== null && <p className="field-error">{message}</p>}
			{action.failure !== null && (
				<ErrorNote failure={action.failure} what="Could not add the field" />
			)}
			<div className="op-actions">
				<button type="submit" disabled={action.busy}>
					{action.busy ? "Adding…" : "Add field"}
				</button>
				<button type="button" onClick={() => setOpen(false)}>
					Cancel
				</button>
			</div>
		</form>
	);
}

// Note ----------------------------------------------------------------------

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
	if (node.tagName === "A") {
		node.setAttribute("target", "_blank");
		node.setAttribute("rel", "noopener");
	}
});

function markdownHtml(text: string): string {
	return DOMPurify.sanitize(marked.parse(text, { async: false }));
}

/**
 * A note shown as Markdown; a click (or Edit) opens a text box that saves on
 * blur when changed (empty sends `null`) and goes back to the rendered view.
 */
function NoteText({
	label,
	value,
	rows,
	save,
	onSaved,
}: {
	label: string;
	value: string | null;
	rows: number;
	save: (value: string | null) => Promise<unknown>;
	onSaved: () => void;
}) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(value ?? "");
	const [seen, setSeen] = useState(value);
	if (seen !== value) {
		setSeen(value);
		setDraft(value ?? "");
	}
	const action = useAction(onSaved);
	const id = `saved-${label.replace(/\s+/g, "-").toLowerCase()}`;

	function blur() {
		setEditing(false);
		const next = draft.trim() === "" ? null : draft;
		if (next === value) {
			return;
		}
		void action.run(() => save(next));
	}

	return (
		<>
			<div className="sm-text-head">
				<label htmlFor={id}>{label}</label>
				{!editing && (
					<button
						type="button"
						className="sm-small-button"
						onClick={() => setEditing(true)}
					>
						Edit
					</button>
				)}
			</div>
			{editing ? (
				<textarea
					id={id}
					className="sm-note-edit"
					rows={rows}
					value={draft}
					// biome-ignore lint/a11y/noAutofocus: the click on the note asked for this box
					autoFocus
					onChange={(e) => setDraft(e.target.value)}
					onBlur={blur}
				/>
			) : (
				// biome-ignore lint/a11y/useSemanticElements: rendered Markdown may hold links, so it cannot be a button
				<div
					id={id}
					className="sm-note"
					role="button"
					tabIndex={0}
					onClick={(e) => {
						if (!(e.target instanceof Element && e.target.closest("a"))) {
							setEditing(true);
						}
					}}
					onKeyDown={(e) => e.key === "Enter" && setEditing(true)}
				>
					{draft.trim() === "" ? (
						<span className="muted">No note. Click to write one.</span>
					) : (
						<div
							className="sm-markdown"
							// biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized by DOMPurify
							dangerouslySetInnerHTML={{ __html: markdownHtml(draft) }}
						/>
					)}
				</div>
			)}
			{action.busy && <span className="muted small">Saving…</span>}
			{action.failure !== null && (
				<ErrorNote
					failure={action.failure}
					what={`Could not save the ${label.toLowerCase()}`}
				/>
			)}
		</>
	);
}

// Stages ------------------------------------------------------------------

/** Stages after which a round may have happened: the debrief button shows. */
const ROUND_STAGES: readonly Stage[] = ["screening", "interviewing", "offer"];

/**
 * The study side of the stages (ST6): "What did they ask?" (the debrief)
 * once a round may have happened, and the "Next interview" form. The
 * interview is read from the company's war room, so it shows when the
 * submission is linked to a company record.
 */
function StudyRound({ submission }: { submission: Submission }) {
	const companyId = submission.companyId;
	const load = useCallback(
		() =>
			companyId === null
				? Promise.resolve(null)
				: client.study.company({ companyId }),
		[companyId],
	);
	const room = useLoad(load);
	const [saved, setSaved] = useState<InterviewView | null | undefined>(
		undefined,
	);
	const [open, setOpen] = useState(false);
	const fromRoom =
		room.data?.applications.find((a) => a.submissionId === submission.id)
			?.interview ?? null;
	const interview = saved === undefined ? fromRoom : saved;
	const past = interview !== null && Date.parse(interview.at) < Date.now();
	const debrief = ROUND_STAGES.includes(submission.currentStage) || past;
	return (
		<div className="sm-round">
			<div className="sm-line">
				{debrief && (
					<a className="sm-round-ask" href={`#study/debrief/${submission.id}`}>
						What did they ask?
					</a>
				)}
				<span>
					<strong>Next interview:</strong>{" "}
					{room.loading && saved === undefined
						? "…"
						: interview === null
							? "none scheduled"
							: `${whenText(interview.at)}${interview.kind ? ` · ${ROUND_LABEL[interview.kind]}` : ""}`}
				</span>
				<button
					type="button"
					className="sm-small-button"
					aria-expanded={open}
					onClick={() => setOpen((v) => !v)}
				>
					{interview === null ? "Set it" : "Change"}
				</button>
				{interview !== null && !past && (
					<a href={`#study/sheet/${submission.id}`}>Night-before sheet</a>
				)}
			</div>
			{interview?.covers && (
				<p className="muted small">They said it covers: {interview.covers}</p>
			)}
			{companyId === null && interview === null && (
				<p className="muted small">
					Link a company record to see this application's rounds in its war
					room.
				</p>
			)}
			{open && (
				<div className="st-root sm-ivform-wrap">
					<InterviewForm
						key={interview?.at ?? "none"}
						submissionId={submission.id}
						interview={interview}
						onSaved={(next) => {
							setSaved(next);
							setOpen(false);
						}}
					/>
				</div>
			)}
		</div>
	);
}

function stageLabel(stage: Stage): string {
	return stage === "applied" ? "Mark as applied" : stage;
}

function Stages({
	submission,
	onSaved,
}: {
	submission: Submission;
	onSaved: () => void;
}) {
	const [date, setDate] = useState("");
	const [note, setNote] = useState("");
	const add = useAction(() => {
		setDate("");
		setNote("");
		onSaved();
	});
	const remove = useAction(onSaved);
	// Today in this browser's time zone, as `YYYY-MM-DD`: no later day is accepted.
	const today = new Date().toLocaleDateString("en-CA");

	return (
		<div className="sm-section">
			<h3>Stage</h3>
			<StudyRound submission={submission} />
			<div className="sm-form-row">
				<label>
					Date (optional)
					<input
						type="date"
						max={today}
						value={date}
						onChange={(e) => setDate(e.target.value)}
					/>
				</label>
				<label>
					Note (optional)
					<input value={note} onChange={(e) => setNote(e.target.value)} />
				</label>
			</div>
			<div className="stage-buttons">
				{STAGES.map((stage) => (
					<button
						key={stage}
						type="button"
						className={
							stage === submission.currentStage ? "current" : undefined
						}
						disabled={add.busy}
						onClick={() =>
							void add.run(() =>
								client.submissions.addStage({
									id: submission.id,
									stage,
									...(date === "" ? {} : { date }),
									...(note.trim() === "" ? {} : { note: note.trim() }),
								}),
							)
						}
					>
						{stageLabel(stage)}
					</button>
				))}
			</div>
			{add.failure !== null && (
				<ErrorNote failure={add.failure} what="Could not add the stage" />
			)}
			<ul className="stage-history">
				{[...submission.stages].reverse().map((row) => (
					<li key={row.id}>
						<span className={`badge stage-${row.stage}`}>{row.stage}</span>
						<span className="nowrap">{formatDate(row.enteredAt)}</span>
						<span className="stage-note">
							{row.note}
							{row.outcome !== null && (
								<span className="muted"> · {row.outcome}</span>
							)}
						</span>
						<span className="muted small">set by {row.setBy}</span>
						<button
							type="button"
							className="sm-small-button"
							disabled={submission.stages.length <= 1 || remove.busy}
							onClick={() => {
								if (
									window.confirm(
										`Remove the stage row "${row.stage}" of ${formatDate(row.enteredAt)}? This cannot be undone.`,
									)
								) {
									void remove.run(() =>
										client.submissions.deleteStage({
											id: submission.id,
											stageId: row.id,
										}),
									);
								}
							}}
						>
							Remove
						</button>
					</li>
				))}
			</ul>
			{remove.failure !== null && (
				<ErrorNote failure={remove.failure} what="Could not remove the stage" />
			)}
		</div>
	);
}
