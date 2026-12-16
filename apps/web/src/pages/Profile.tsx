import {
	FIELD_TYPES,
	type FieldType,
	type FieldValue,
	MONEY_PERIODS,
	type ProfileEntry,
} from "@exporter/contract";
import { type FormEvent, useCallback, useState } from "react";
import { client, type Failure, failureOf } from "../client.ts";
import {
	CopyButton,
	ErrorNote,
	formatNumber,
	LoadGate,
	useLoad,
} from "../components/ui.tsx";

/** `section.name`, as the API checks it. */
const KEY_PATTERN = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;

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
	return { failure, busy, run };
}

// Value editor ------------------------------------------------------------

/** What every input of one entry's value holds while the user edits it. */
type Draft = {
	text: string;
	date: string;
	amount: string;
	currency: string;
	period: string;
	fileName: string;
	fileLocation: string;
	yesNo: string;
	choices: string;
};

const EMPTY_DRAFT: Draft = {
	text: "",
	date: "",
	amount: "",
	currency: "",
	period: "",
	fileName: "",
	fileLocation: "",
	yesNo: "",
	choices: "",
};

function draftOf(value: FieldValue | null): Draft {
	return {
		text: value?.text ?? "",
		date: value?.date ?? "",
		amount: value?.amount === undefined ? "" : String(value.amount),
		currency: value?.currency ?? "",
		period: value?.period ?? "",
		fileName: value?.fileName ?? "",
		fileLocation: value?.fileLocation ?? "",
		yesNo: value?.yesNo === undefined ? "" : value.yesNo ? "yes" : "no",
		choices: (value?.choices ?? []).join("\n"),
	};
}

type Parsed =
	| { ok: true; value: FieldValue | null }
	| { ok: false; message: string };

/**
 * The value the draft stands for: `null` when every part is empty, a message
 * when a money or file value is only partly filled.
 */
function parseDraft(type: FieldType, draft: Draft): Parsed {
	switch (type) {
		case "multi_choice": {
			const choices = draft.choices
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

/** The inputs of a value, by type. Saving is the caller's. */
function ValueEditor({
	type,
	draft,
	onChange,
	idPrefix,
}: {
	type: FieldType;
	draft: Draft;
	onChange: (patch: Partial<Draft>) => void;
	idPrefix: string;
}) {
	const id = `${idPrefix}-value`;
	switch (type) {
		case "long_text":
			return (
				<textarea
					id={id}
					rows={4}
					aria-label="Value"
					value={draft.text}
					onChange={(e) => onChange({ text: e.target.value })}
				/>
			);
		case "multi_choice":
			return (
				<textarea
					id={id}
					rows={3}
					aria-label="Value"
					placeholder="One entry per line"
					value={draft.choices}
					onChange={(e) => onChange({ choices: e.target.value })}
				/>
			);
		case "yes_no":
			return (
				<select
					id={id}
					aria-label="Value"
					value={draft.yesNo}
					onChange={(e) => onChange({ yesNo: e.target.value })}
				>
					<option value="" />
					<option value="yes">Yes</option>
					<option value="no">No</option>
				</select>
			);
		case "date":
			return (
				<input
					id={id}
					type="date"
					aria-label="Value"
					value={draft.date}
					onChange={(e) => onChange({ date: e.target.value })}
				/>
			);
		case "money":
			return (
				<fieldset className="sm-field-parts">
					<input
						id={id}
						inputMode="decimal"
						placeholder="Amount"
						aria-label="Amount"
						value={draft.amount}
						onChange={(e) => onChange({ amount: e.target.value })}
					/>
					<input
						className="narrow"
						placeholder="USD"
						maxLength={3}
						aria-label="Currency"
						value={draft.currency}
						onChange={(e) => onChange({ currency: e.target.value })}
					/>
					<select
						aria-label="Period"
						value={draft.period}
						onChange={(e) => onChange({ period: e.target.value })}
					>
						<option value="" />
						{MONEY_PERIODS.map((period) => (
							<option key={period} value={period}>
								per {period}
							</option>
						))}
					</select>
				</fieldset>
			);
		case "file":
			return (
				<fieldset className="sm-field-parts">
					<input
						id={id}
						placeholder="File name"
						aria-label="File name"
						value={draft.fileName}
						onChange={(e) => onChange({ fileName: e.target.value })}
					/>
					<input
						placeholder="Location"
						aria-label="File location"
						value={draft.fileLocation}
						onChange={(e) => onChange({ fileLocation: e.target.value })}
					/>
				</fieldset>
			);
		default:
			return (
				<input
					id={id}
					aria-label="Value"
					value={draft.text}
					onChange={(e) => onChange({ text: e.target.value })}
				/>
			);
	}
}

// The page ----------------------------------------------------------------

export function Profile() {
	const load = useCallback(() => client.profile.list({}), []);
	const loaded = useLoad(load);
	const { reload } = loaded;
	const refresh = useCallback(() => reload({ quiet: true }), [reload]);
	const reviewAll = useAction(refresh);

	return (
		<>
			<section className="panel">
				<div className="panel-head">
					<h2>Profile</h2>
					{loaded.data !== null && (
						<span className="muted">
							{formatNumber(loaded.data.entries.length)} entries
						</span>
					)}
					<button
						type="button"
						disabled={loaded.loading}
						onClick={() => reload()}
					>
						Refresh
					</button>
				</div>
				<p className="muted small">
					Your personal data and saved answers. Only reviewed entries fill form
					fields. An entry an AI wrote stays unreviewed until you review it
					here.
				</p>
				<LoadGate loaded={loaded} what="the profile">
					{(data) => {
						const unreviewed = data.entries.filter((e) => !e.reviewed);
						const sections = [...new Set(data.entries.map((e) => e.section))];
						return (
							<>
								{unreviewed.length > 0 && (
									<div className="sm-line">
										<span className="pf-unreviewed">
											{formatNumber(unreviewed.length)} not reviewed
										</span>
										<button
											type="button"
											disabled={reviewAll.busy}
											onClick={() =>
												void reviewAll.run(() =>
													client.profile.review({
														ids: unreviewed.map((e) => e.id),
													}),
												)
											}
										>
											{reviewAll.busy ? "Reviewing…" : "Review all"}
										</button>
									</div>
								)}
								{reviewAll.failure !== null && (
									<ErrorNote
										failure={reviewAll.failure}
										what="Could not review the entries"
									/>
								)}
								{data.entries.length === 0 ? (
									<p className="empty">
										No entries yet. Add one below, or import a YAML file
										(docs/profile-starter.yaml has the usual fields).
									</p>
								) : (
									sections.map((section) => (
										<div className="sm-section" key={section}>
											<h3>{section}</h3>
											<ul className="sm-fields">
												{data.entries
													.filter((e) => e.section === section)
													.map((entry) => (
														<EntryRow
															key={entry.id}
															entry={entry}
															onSaved={refresh}
														/>
													))}
											</ul>
										</div>
									))
								)}
							</>
						);
					}}
				</LoadGate>
			</section>
			<NewEntry onSaved={refresh} />
			<YamlPanel onImported={refresh} />
		</>
	);
}

// One entry ---------------------------------------------------------------

function EntryRow({
	entry,
	onSaved,
}: {
	entry: ProfileEntry;
	onSaved: () => void;
}) {
	const [editing, setEditing] = useState(false);
	const review = useAction(onSaved);
	const remove = useAction(onSaved);

	return (
		<li className="sm-field">
			<div className="sm-field-label">
				{entry.label}
				<span className="sm-field-hint">
					<code>{entry.key}</code> · {entry.type}
				</span>
				{entry.originNote !== null && (
					<span className="sm-field-hint">{entry.originNote}</span>
				)}
			</div>
			<div className="sm-field-control">
				{entry.valueText === null ? (
					<span className="muted">(no value)</span>
				) : (
					<span className="pf-value">{entry.valueText}</span>
				)}
			</div>
			<div className="sm-field-actions">
				{entry.reviewed ? (
					<span
						className="origin origin-user"
						title={`Reviewed ${entry.reviewedAt ?? ""}`}
					>
						reviewed
					</span>
				) : (
					<span className="pf-unreviewed">not reviewed</span>
				)}
				{entry.valueText !== null && <CopyButton text={entry.valueText} />}
				{!entry.reviewed && (
					<button
						type="button"
						className="sm-small-button"
						disabled={review.busy}
						onClick={() =>
							void review.run(() => client.profile.review({ ids: [entry.id] }))
						}
					>
						Review
					</button>
				)}
				<button
					type="button"
					className="sm-small-button"
					onClick={() => setEditing((open) => !open)}
				>
					{editing ? "Close" : "Edit"}
				</button>
				<button
					type="button"
					className="sm-small-button"
					disabled={remove.busy}
					onClick={() => {
						if (
							window.confirm(
								`Delete the entry "${entry.label}" (${entry.key})? Fields filled from it keep their values. This cannot be undone.`,
							)
						) {
							void remove.run(() => client.profile.delete({ id: entry.id }));
						}
					}}
				>
					Delete
				</button>
			</div>
			{(review.failure !== null || remove.failure !== null) && (
				<div className="sm-field-error">
					{review.failure !== null && (
						<ErrorNote
							failure={review.failure}
							what="Could not review the entry"
						/>
					)}
					{remove.failure !== null && (
						<ErrorNote
							failure={remove.failure}
							what="Could not delete the entry"
						/>
					)}
				</div>
			)}
			{editing && (
				<div className="sm-field-error">
					<EditEntry
						entry={entry}
						onSaved={() => {
							setEditing(false);
							onSaved();
						}}
					/>
				</div>
			)}
		</li>
	);
}

/** Changes an entry's label, value and note. The type never changes. */
function EditEntry({
	entry,
	onSaved,
}: {
	entry: ProfileEntry;
	onSaved: () => void;
}) {
	const [label, setLabel] = useState(entry.label);
	const [note, setNote] = useState(entry.originNote ?? "");
	const [draft, setDraft] = useState<Draft>(() => draftOf(entry.value));
	const [message, setMessage] = useState<string | null>(null);
	const action = useAction(() => undefined);
	const [skipped, setSkipped] = useState<string | null>(null);

	async function submit(event: FormEvent) {
		event.preventDefault();
		setSkipped(null);
		if (label.trim() === "") {
			setMessage("A label is required.");
			return;
		}
		const parsed = parseDraft(entry.type, draft);
		if (!parsed.ok) {
			setMessage(parsed.message);
			return;
		}
		setMessage(null);
		const outcome = await action.run(() =>
			client.profile.set({
				entries: [
					{
						key: entry.key,
						label: label.trim(),
						value: parsed.value,
						...(parsed.value === null
							? {}
							: { originNote: note.trim() === "" ? null : note.trim() }),
					},
				],
			}),
		);
		if (!outcome.ok) {
			return;
		}
		const reason = outcome.value.skipped[0]?.reason;
		if (reason === undefined) {
			onSaved();
		} else {
			setSkipped(`The entry was not changed: ${reason}.`);
		}
	}

	return (
		<form className="sm-form" onSubmit={submit} noValidate>
			<label>
				Label
				<input value={label} onChange={(e) => setLabel(e.target.value)} />
			</label>
			<div>
				<ValueEditor
					type={entry.type}
					draft={draft}
					onChange={(patch) => setDraft({ ...draft, ...patch })}
					idPrefix={`entry-${entry.id}`}
				/>
			</div>
			<label>
				Where it came from (optional)
				<input value={note} onChange={(e) => setNote(e.target.value)} />
			</label>
			{message !== null && <p className="field-error">{message}</p>}
			{skipped !== null && <p className="field-error">{skipped}</p>}
			{action.failure !== null && (
				<ErrorNote failure={action.failure} what="Could not save the entry" />
			)}
			<div className="op-actions">
				<button type="submit" disabled={action.busy}>
					{action.busy ? "Saving…" : "Save"}
				</button>
			</div>
		</form>
	);
}

// A new entry -------------------------------------------------------------

function NewEntry({ onSaved }: { onSaved: () => void }) {
	const [key, setKey] = useState("");
	const [label, setLabel] = useState("");
	const [type, setType] = useState<FieldType>("text");
	const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
	const [note, setNote] = useState("");
	const [message, setMessage] = useState<string | null>(null);
	const [done, setDone] = useState<string | null>(null);
	const action = useAction(onSaved);

	async function submit(event: FormEvent) {
		event.preventDefault();
		setDone(null);
		if (!KEY_PATTERN.test(key.trim())) {
			setMessage(
				"A key looks like section.name: lower-case letters, digits and underscores.",
			);
			return;
		}
		if (label.trim() === "") {
			setMessage("A label is required.");
			return;
		}
		const parsed = parseDraft(type, draft);
		if (!parsed.ok) {
			setMessage(parsed.message);
			return;
		}
		setMessage(null);
		const outcome = await action.run(() =>
			client.profile.set({
				entries: [
					{
						key: key.trim(),
						label: label.trim(),
						type,
						...(parsed.value === null ? {} : { value: parsed.value }),
						...(parsed.value === null || note.trim() === ""
							? {}
							: { originNote: note.trim() }),
					},
				],
			}),
		);
		if (!outcome.ok) {
			return;
		}
		const reason = outcome.value.skipped[0]?.reason;
		if (reason !== undefined) {
			setMessage(`The entry was not saved: ${reason}.`);
			return;
		}
		setDone(key.trim());
		setKey("");
		setLabel("");
		setDraft(EMPTY_DRAFT);
		setNote("");
	}

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>New entry</h2>
			</div>
			<form className="sm-form sm-edit" onSubmit={submit} noValidate>
				<div className="sm-form-row">
					<label>
						<span>
							Key <span className="required">*</span>
						</span>
						<input
							value={key}
							placeholder="identity.full_name"
							onChange={(e) => setKey(e.target.value)}
						/>
					</label>
					<label>
						<span>
							Label <span className="required">*</span>
						</span>
						<input
							value={label}
							placeholder="Full name"
							onChange={(e) => setLabel(e.target.value)}
						/>
					</label>
					<label>
						Type
						<select
							value={type}
							onChange={(e) => {
								setType(e.target.value as FieldType);
								setDraft(EMPTY_DRAFT);
							}}
						>
							{FIELD_TYPES.map((name) => (
								<option key={name} value={name}>
									{name}
								</option>
							))}
						</select>
					</label>
				</div>
				<div>
					<ValueEditor
						type={type}
						draft={draft}
						onChange={(patch) => setDraft({ ...draft, ...patch })}
						idPrefix="new-entry"
					/>
				</div>
				<label>
					Where it came from (optional)
					<input value={note} onChange={(e) => setNote(e.target.value)} />
				</label>
				{message !== null && <p className="field-error">{message}</p>}
				{action.failure !== null && (
					<ErrorNote failure={action.failure} what="Could not save the entry" />
				)}
				{done !== null && (
					<p className="good">
						Saved <code>{done}</code>.
					</p>
				)}
				<div className="op-actions">
					<button type="submit" disabled={action.busy}>
						{action.busy ? "Saving…" : "Save entry"}
					</button>
				</div>
			</form>
		</section>
	);
}

// YAML --------------------------------------------------------------------

function YamlPanel({ onImported }: { onImported: () => void }) {
	const [exported, setExported] = useState<string | null>(null);
	const [text, setText] = useState("");
	const [result, setResult] = useState<string | null>(null);
	const exporting = useAction(() => undefined);
	const importing = useAction(onImported);

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>YAML</h2>
			</div>
			<div className="sm-section">
				<h3>Export</h3>
				<p className="muted small">
					Every entry, reviewed or not. The review state is not written.
				</p>
				<div className="op-actions">
					<button
						type="button"
						disabled={exporting.busy}
						onClick={() =>
							void exporting.run(async () => {
								setExported((await client.profile.exportYaml({})).text);
							})
						}
					>
						{exporting.busy ? "Exporting…" : "Export YAML"}
					</button>
					{exported !== null && <CopyButton text={exported} />}
				</div>
				{exporting.failure !== null && (
					<ErrorNote failure={exporting.failure} what="Could not export" />
				)}
				{exported !== null && (
					<textarea
						rows={14}
						readOnly
						aria-label="Exported YAML"
						value={exported}
					/>
				)}
			</div>
			<div className="sm-section">
				<h3>Import</h3>
				<p className="muted small">
					Adds and updates entries by key. Nothing is deleted. Entries you
					import are reviewed at once.
				</p>
				<textarea
					rows={10}
					aria-label="YAML to import"
					placeholder={
						"profile:\n  identity:\n    full_name: { label: Full name, type: text, value: Your Name }"
					}
					value={text}
					onChange={(e) => setText(e.target.value)}
				/>
				<div className="op-actions">
					<button
						type="button"
						disabled={importing.busy || text.trim() === ""}
						onClick={() =>
							void importing
								.run(async () => {
									setResult(null);
									const done = await client.profile.importYaml({ text });
									setResult(
										`Imported ${formatNumber(done.entries.length)} entries.${
											done.skipped.length === 0
												? ""
												: ` Skipped: ${done.skipped.map((s) => `${s.key} (${s.reason})`).join("; ")}.`
										}`,
									);
								})
								.then((outcome) => outcome.ok && setText(""))
						}
					>
						{importing.busy ? "Importing…" : "Import YAML"}
					</button>
				</div>
				{importing.failure !== null && (
					<ErrorNote failure={importing.failure} what="Could not import" />
				)}
				{result !== null && <p className="good">{result}</p>}
			</div>
		</section>
	);
}
