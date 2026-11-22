import {
	CV_KINDS,
	type CvItem,
	type CvKind,
	type CvVersionSummary,
} from "@exporter/contract";
import { type FormEvent, useCallback, useState } from "react";
import { client, type Failure, failureOf } from "../client.ts";
import {
	ErrorNote,
	formatDateTime,
	formatNumber,
	LoadGate,
	useLoad,
} from "../components/ui.tsx";
import { hashOf, navigate } from "../route.ts";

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

// What each kind of item holds ---------------------------------------------

export const HEADER_LINES = [
	"name",
	"role",
	"location",
	"email",
	"linkedin",
	"github",
	"languages",
] as const;

export type ContentName = "title" | "text" | "link" | "period" | "weight";

/** The fields of each kind, with the label the page shows. */
export const KIND_FIELDS: Record<
	CvKind,
	Partial<Record<ContentName, string>>
> = {
	header: { title: "Line", text: "Value" },
	summary: { title: "Label (optional)", text: "Paragraph" },
	highlight: { title: "Title", text: "Content" },
	skill: { title: "Skill", weight: "Weight (1 to 10)" },
	experience: {
		title: "Role - Company",
		period: "Period",
		text: "Context",
	},
	project: { title: "Name", link: "Link", text: "Description" },
	bullet: { text: "Bullet" },
};

export const KIND_LABEL: Record<CvKind, string> = {
	header: "Header lines",
	summary: "Summaries",
	highlight: "Highlights",
	skill: "Skills",
	experience: "Experiences",
	project: "Projects",
	bullet: "Bullets",
};

/** One line that says what an item is. */
export function itemLine(item: {
	kind: CvKind;
	title: string | null;
	text: string | null;
	period: string | null;
	weight: number | null;
}): string {
	const parts = [
		item.kind === "header" && item.title ? `${item.title}:` : item.title,
		item.weight === null ? null : `(${item.weight})`,
		item.period,
		item.kind === "bullet" || item.kind === "header" || item.kind === "summary"
			? item.text
			: null,
	].filter((part): part is string => part !== null && part !== "");
	return parts.join(" ") || "(empty)";
}

/** A field's text, or null when blank. */
export const blankToNull = (value: string) =>
	value.trim() === "" ? null : value.trim();

export type Draft = Record<ContentName, string>;
export const EMPTY_DRAFT: Draft = {
	title: "",
	text: "",
	link: "",
	period: "",
	weight: "",
};

/** The inputs of one item's fields, by kind. */
export function ContentInputs({
	kind,
	draft,
	onChange,
	idPrefix,
}: {
	kind: CvKind;
	draft: Draft;
	onChange: (patch: Partial<Draft>) => void;
	idPrefix: string;
}) {
	const names = Object.keys(KIND_FIELDS[kind]) as ContentName[];
	return (
		<>
			{names.map((name) => {
				const label = KIND_FIELDS[kind][name];
				const id = `${idPrefix}-${name}`;
				const long = name === "text" && kind !== "header";
				return (
					<label key={name} htmlFor={id}>
						{label}
						{kind === "header" && name === "title" ? (
							<select
								id={id}
								value={draft.title}
								onChange={(e) => onChange({ title: e.target.value })}
							>
								<option value="">Choose a line</option>
								{HEADER_LINES.map((line) => (
									<option key={line} value={line}>
										{line}
									</option>
								))}
							</select>
						) : long ? (
							<textarea
								id={id}
								rows={kind === "bullet" ? 2 : 4}
								value={draft[name]}
								onChange={(e) => onChange({ [name]: e.target.value })}
							/>
						) : (
							<input
								id={id}
								inputMode={name === "weight" ? "numeric" : undefined}
								value={draft[name]}
								onChange={(e) => onChange({ [name]: e.target.value })}
							/>
						)}
					</label>
				);
			})}
		</>
	);
}

/** The weight as a number, `null` when blank, or a message. */
export function parseWeight(
	text: string,
): { ok: true; value: number | null } | { ok: false; message: string } {
	if (text.trim() === "") return { ok: true, value: null };
	const number = Number(text);
	return Number.isInteger(number) && number >= 1 && number <= 10
		? { ok: true, value: number }
		: { ok: false, message: "The weight is a whole number from 1 to 10." };
}

// The page ----------------------------------------------------------------

export function Cv({ params }: { params: URLSearchParams }) {
	const view = params.get("view") === "versions" ? "versions" : "pool";
	return (
		<>
			<nav className="cv-views" aria-label="CV views">
				{(["pool", "versions"] as const).map((name) => (
					<a
						key={name}
						href={hashOf("cv", { view: name })}
						className={view === name ? "tab active" : "tab"}
						aria-current={view === name ? "page" : undefined}
					>
						{name === "pool" ? "Pool" : "Versions"}
					</a>
				))}
			</nav>
			{view === "pool" ? <Pool /> : <Versions />}
		</>
	);
}

// The pool ----------------------------------------------------------------

function Pool() {
	const [showArchived, setShowArchived] = useState(false);
	const load = useCallback(
		() => client.cv.listItems({ archived: showArchived ? "all" : "no" }),
		[showArchived],
	);
	const loaded = useLoad(load);
	const { reload } = loaded;
	const refresh = useCallback(() => reload({ quiet: true }), [reload]);

	return (
		<>
			<section className="panel">
				<div className="panel-head">
					<h2>CV pool</h2>
					{loaded.data !== null && (
						<span className="muted">
							{formatNumber(loaded.data.items.length)} items
						</span>
					)}
					<label className="check">
						<input
							type="checkbox"
							checked={showArchived}
							onChange={(e) => setShowArchived(e.target.checked)}
						/>{" "}
						Show archived
					</label>
					<button
						type="button"
						disabled={loaded.loading}
						onClick={() => reload()}
					>
						Refresh
					</button>
				</div>
				<p className="muted small">
					Every line of every CV you have written. A version picks items from
					here, keeps its own copies and your edits, and can pull the pool's
					text again.
				</p>
				<LoadGate loaded={loaded} what="the CV pool">
					{(data) =>
						data.items.length === 0 ? (
							<p className="empty">
								The pool is empty. Add an item below, or import a YAML file.
							</p>
						) : (
							CV_KINDS.filter((kind) => kind !== "bullet").map((kind) => {
								const items = data.items.filter((i) => i.kind === kind);
								if (items.length === 0) return null;
								return (
									<div className="sm-section" key={kind}>
										<h3>{KIND_LABEL[kind]}</h3>
										<ul className="sm-fields">
											{items.map((item) => (
												<PoolRow
													key={item.id}
													item={item}
													bullets={data.items.filter(
														(b) => b.parentId === item.id,
													)}
													onSaved={refresh}
												/>
											))}
										</ul>
									</div>
								);
							})
						)
					}
				</LoadGate>
			</section>
			<NewItem
				parents={
					loaded.data?.items.filter(
						(i) => i.kind === "experience" || i.kind === "project",
					) ?? []
				}
				onSaved={refresh}
			/>
			<ImportPanel onImported={refresh} />
		</>
	);
}

function draftOf(item: CvItem): Draft {
	return {
		title: item.title ?? "",
		text: item.text ?? "",
		link: item.link ?? "",
		period: item.period ?? "",
		weight: item.weight === null ? "" : String(item.weight),
	};
}

/** One pool item, with its bullets under it. */
function PoolRow({
	item,
	bullets,
	onSaved,
}: {
	item: CvItem;
	bullets: CvItem[];
	onSaved: () => void;
}) {
	return (
		<li className="cv-item">
			<ItemLine item={item} onSaved={onSaved} />
			{bullets.length > 0 && (
				<ul className="cv-bullets">
					{bullets.map((bullet) => (
						<li key={bullet.id}>
							<ItemLine item={bullet} onSaved={onSaved} />
						</li>
					))}
				</ul>
			)}
		</li>
	);
}

function ItemLine({ item, onSaved }: { item: CvItem; onSaved: () => void }) {
	const [editing, setEditing] = useState(false);
	const archive = useAction(onSaved);
	const remove = useAction(onSaved);
	return (
		<div className="cv-line">
			<div className="cv-row">
				<span className={item.archived ? "cv-text muted" : "cv-text"}>
					{itemLine(item)}
				</span>
				{item.archived && <span className="origin">archived</span>}
				{item.note !== null && (
					<span className="sm-field-hint">{item.note}</span>
				)}
				<span className="sm-field-actions">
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
						disabled={archive.busy}
						onClick={() =>
							void archive.run(() =>
								client.cv.setItems({
									items: [{ id: item.id, archived: !item.archived }],
								}),
							)
						}
					>
						{item.archived ? "Unarchive" : "Archive"}
					</button>
					<button
						type="button"
						className="sm-small-button"
						disabled={remove.busy}
						onClick={() => {
							if (
								window.confirm(
									`Delete this item${item.kind === "bullet" ? "" : " and its bullets"}? Versions keep their copies. This cannot be undone.`,
								)
							) {
								void remove.run(() => client.cv.deleteItem({ id: item.id }));
							}
						}}
					>
						Delete
					</button>
				</span>
			</div>
			{archive.failure !== null && (
				<ErrorNote failure={archive.failure} what="Could not archive" />
			)}
			{remove.failure !== null && (
				<ErrorNote failure={remove.failure} what="Could not delete" />
			)}
			{editing && (
				<EditItem
					item={item}
					onSaved={() => {
						setEditing(false);
						onSaved();
					}}
				/>
			)}
		</div>
	);
}

function EditItem({ item, onSaved }: { item: CvItem; onSaved: () => void }) {
	const [draft, setDraft] = useState<Draft>(() => draftOf(item));
	const [note, setNote] = useState(item.note ?? "");
	const [message, setMessage] = useState<string | null>(null);
	const action = useAction(onSaved);

	async function submit(event: FormEvent) {
		event.preventDefault();
		const weight = parseWeight(draft.weight);
		if (!weight.ok) {
			setMessage(weight.message);
			return;
		}
		setMessage(null);
		const fields = KIND_FIELDS[item.kind];
		await action.run(() =>
			client.cv.setItems({
				items: [
					{
						id: item.id,
						...(fields.title === undefined
							? {}
							: { title: blankToNull(draft.title) }),
						...(fields.text === undefined
							? {}
							: { text: blankToNull(draft.text) }),
						...(fields.link === undefined
							? {}
							: { link: blankToNull(draft.link) }),
						...(fields.period === undefined
							? {}
							: { period: blankToNull(draft.period) }),
						...(fields.weight === undefined ? {} : { weight: weight.value }),
						note: blankToNull(note),
					},
				],
			}),
		);
	}

	return (
		<form className="sm-form sm-edit" onSubmit={submit} noValidate>
			<ContentInputs
				kind={item.kind}
				draft={draft}
				onChange={(patch) => setDraft({ ...draft, ...patch })}
				idPrefix={`item-${item.id}`}
			/>
			<label>
				Note (optional)
				<input value={note} onChange={(e) => setNote(e.target.value)} />
			</label>
			{message !== null && <p className="field-error">{message}</p>}
			{action.failure !== null && (
				<ErrorNote failure={action.failure} what="Could not save the item" />
			)}
			<div className="op-actions">
				<button type="submit" disabled={action.busy}>
					{action.busy ? "Saving…" : "Save"}
				</button>
			</div>
		</form>
	);
}

function NewItem({
	parents,
	onSaved,
}: {
	parents: CvItem[];
	onSaved: () => void;
}) {
	const [kind, setKind] = useState<CvKind>("skill");
	const [parentId, setParentId] = useState("");
	const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
	const [message, setMessage] = useState<string | null>(null);
	const [done, setDone] = useState(false);
	const action = useAction(onSaved);

	async function submit(event: FormEvent) {
		event.preventDefault();
		setDone(false);
		const weight = parseWeight(draft.weight);
		if (!weight.ok) {
			setMessage(weight.message);
			return;
		}
		if (kind === "bullet" && parentId === "") {
			setMessage("Choose the experience or project of the bullet.");
			return;
		}
		setMessage(null);
		const fields = KIND_FIELDS[kind];
		const outcome = await action.run(() =>
			client.cv.setItems({
				items: [
					{
						kind,
						...(kind === "bullet" ? { parentId: Number(parentId) } : {}),
						...(fields.title === undefined || blankToNull(draft.title) === null
							? {}
							: { title: blankToNull(draft.title) }),
						...(fields.text === undefined || blankToNull(draft.text) === null
							? {}
							: { text: blankToNull(draft.text) }),
						...(fields.link === undefined || blankToNull(draft.link) === null
							? {}
							: { link: blankToNull(draft.link) }),
						...(fields.period === undefined ||
						blankToNull(draft.period) === null
							? {}
							: { period: blankToNull(draft.period) }),
						...(fields.weight === undefined || weight.value === null
							? {}
							: { weight: weight.value }),
					},
				],
			}),
		);
		if (outcome.ok) {
			setDraft(EMPTY_DRAFT);
			setDone(true);
		}
	}

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>New item</h2>
			</div>
			<form className="sm-form sm-edit" onSubmit={submit} noValidate>
				<div className="sm-form-row">
					<label>
						Kind
						<select
							value={kind}
							onChange={(e) => {
								setKind(e.target.value as CvKind);
								setDraft(EMPTY_DRAFT);
							}}
						>
							{CV_KINDS.map((name) => (
								<option key={name} value={name}>
									{name}
								</option>
							))}
						</select>
					</label>
					{kind === "bullet" && (
						<label>
							Belongs to
							<select
								value={parentId}
								onChange={(e) => setParentId(e.target.value)}
							>
								<option value="">Choose an experience or project</option>
								{parents.map((parent) => (
									<option key={parent.id} value={parent.id}>
										{parent.kind}: {parent.title}
									</option>
								))}
							</select>
						</label>
					)}
				</div>
				<ContentInputs
					kind={kind}
					draft={draft}
					onChange={(patch) => setDraft({ ...draft, ...patch })}
					idPrefix="new-item"
				/>
				{message !== null && <p className="field-error">{message}</p>}
				{action.failure !== null && (
					<ErrorNote failure={action.failure} what="Could not add the item" />
				)}
				{done && <p className="good">Added.</p>}
				<div className="op-actions">
					<button type="submit" disabled={action.busy}>
						{action.busy ? "Adding…" : "Add item"}
					</button>
				</div>
			</form>
		</section>
	);
}

function ImportPanel({ onImported }: { onImported: () => void }) {
	const [text, setText] = useState("");
	const [name, setName] = useState("");
	const [result, setResult] = useState<{
		message: string;
		versionId: number | null;
	} | null>(null);
	const action = useAction(onImported);

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>Import YAML</h2>
			</div>
			<p className="muted small">
				The shape of the site's <code>cv.yml</code> adds its pieces to the pool
				and makes a version of them (it needs a version name). The shape of{" "}
				<code>cv_archive.yml</code> only adds to the pool. A piece already in
				the pool is not added again.
			</p>
			<div className="sm-form sm-edit">
				<label>
					Version name (for the CV shape)
					<input value={name} onChange={(e) => setName(e.target.value)} />
				</label>
				<textarea
					rows={10}
					aria-label="YAML to import"
					placeholder={"title: Platform Engineer\ncontent: …"}
					value={text}
					onChange={(e) => setText(e.target.value)}
				/>
				<div className="op-actions">
					<button
						type="button"
						disabled={action.busy || text.trim() === ""}
						onClick={() =>
							void action
								.run(async () => {
									setResult(null);
									const done = await client.cv.importYaml({
										text,
										...(name.trim() === "" ? {} : { name: name.trim() }),
									});
									setResult({
										message: `Added ${formatNumber(done.itemsAdded)} items to the pool${done.version === null ? "" : ` and made the version "${done.version.name}"`}.`,
										versionId: done.version?.id ?? null,
									});
								})
								.then((outcome) => {
									if (outcome.ok) setText("");
								})
						}
					>
						{action.busy ? "Importing…" : "Import YAML"}
					</button>
				</div>
				{action.failure !== null && (
					<ErrorNote failure={action.failure} what="Could not import" />
				)}
				{result !== null && (
					<p className="good">
						{result.message}{" "}
						{result.versionId !== null && (
							<a href={`#cvversion/${result.versionId}`}>Open it</a>
						)}
					</p>
				)}
			</div>
		</section>
	);
}

// Versions ----------------------------------------------------------------

function Versions() {
	const load = useCallback(() => client.cv.listVersions({}), []);
	const loaded = useLoad(load);
	const { reload } = loaded;

	return (
		<>
			<section className="panel">
				<div className="panel-head">
					<h2>CV versions</h2>
					{loaded.data !== null && (
						<span className="muted">
							{formatNumber(loaded.data.versions.length)} versions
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
				<LoadGate loaded={loaded} what="the CV versions">
					{(data) =>
						data.versions.length === 0 ? (
							<p className="empty">
								No versions yet. Make one below, or import a YAML file.
							</p>
						) : (
							<div className="table-wrap">
								<table>
									<thead>
										<tr>
											<th>Name</th>
											<th>Revision</th>
											<th>Items</th>
											<th>Submission</th>
											<th>Updated</th>
										</tr>
									</thead>
									<tbody>
										{data.versions.map((version) => (
											<VersionRow key={version.id} version={version} />
										))}
									</tbody>
								</table>
							</div>
						)
					}
				</LoadGate>
			</section>
			<NewVersion versions={loaded.data?.versions ?? []} />
		</>
	);
}

function VersionRow({ version }: { version: CvVersionSummary }) {
	return (
		<tr>
			<td>
				<a href={`#cvversion/${version.id}`}>{version.name}</a>
			</td>
			<td>
				{version.revisionNumber}
				{version.frozen && <span className="origin origin-yuri"> frozen</span>}
			</td>
			<td>{formatNumber(version.itemCount)}</td>
			<td>
				{version.submissionId === null ? (
					<span className="muted">none</span>
				) : (
					<a href={`#submission/${version.submissionId}`}>
						#{version.submissionId}
					</a>
				)}
			</td>
			<td>{formatDateTime(version.updatedAt)}</td>
		</tr>
	);
}

function NewVersion({ versions }: { versions: CvVersionSummary[] }) {
	const [name, setName] = useState("");
	const [mode, setMode] = useState<"pick" | "copy">("pick");
	const [copyOf, setCopyOf] = useState("");
	const [withBullets, setWithBullets] = useState(true);
	const [picked, setPicked] = useState<number[]>([]);
	const [message, setMessage] = useState<string | null>(null);
	const pool = useLoad(
		useCallback(() => client.cv.listItems({ archived: "no" }), []),
	);
	const action = useAction(() => undefined);

	function toggle(id: number) {
		setPicked((current) =>
			current.includes(id) ? current.filter((x) => x !== id) : [...current, id],
		);
	}

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (name.trim() === "") {
			setMessage("A name is required.");
			return;
		}
		if (mode === "copy" && copyOf === "") {
			setMessage("Choose the version to copy.");
			return;
		}
		setMessage(null);
		const outcome = await action.run(() =>
			client.cv.createVersion({
				name: name.trim(),
				...(mode === "copy"
					? { fromVersionId: Number(copyOf) }
					: { itemIds: picked, withBullets }),
			}),
		);
		if (outcome.ok) navigate(`#cvversion/${outcome.value.id}`);
	}

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>New version</h2>
			</div>
			<form className="sm-form sm-edit" onSubmit={submit} noValidate>
				<label>
					Name
					<input value={name} onChange={(e) => setName(e.target.value)} />
				</label>
				<div className="sm-checks">
					<label className="check">
						<input
							type="radio"
							name="new-version-mode"
							checked={mode === "pick"}
							onChange={() => setMode("pick")}
						/>{" "}
						Pick items from the pool
					</label>
					<label className="check">
						<input
							type="radio"
							name="new-version-mode"
							checked={mode === "copy"}
							onChange={() => setMode("copy")}
						/>{" "}
						Copy another version
					</label>
				</div>
				{mode === "copy" ? (
					<label>
						Version to copy
						<select value={copyOf} onChange={(e) => setCopyOf(e.target.value)}>
							<option value="">Choose a version</option>
							{versions.map((version) => (
								<option key={version.id} value={version.id}>
									{version.name}
								</option>
							))}
						</select>
					</label>
				) : (
					<>
						<label className="check">
							<input
								type="checkbox"
								checked={withBullets}
								onChange={(e) => setWithBullets(e.target.checked)}
							/>{" "}
							Take the bullets of a picked experience or project too
						</label>
						<LoadGate loaded={pool} what="the pool">
							{(data) => (
								<div className="cv-picker">
									{CV_KINDS.filter((kind) => kind !== "bullet").map((kind) => {
										const items = data.items.filter((i) => i.kind === kind);
										if (items.length === 0) return null;
										return (
											<fieldset key={kind}>
												<legend>{KIND_LABEL[kind]}</legend>
												{items.map((item) => (
													<div key={item.id}>
														<label className="check">
															<input
																type="checkbox"
																checked={picked.includes(item.id)}
																onChange={() => toggle(item.id)}
															/>{" "}
															{itemLine(item)}
														</label>
														{data.items
															.filter((b) => b.parentId === item.id)
															.map((bullet) => (
																<label
																	key={bullet.id}
																	className="check cv-picker-bullet"
																>
																	<input
																		type="checkbox"
																		checked={picked.includes(bullet.id)}
																		onChange={() => toggle(bullet.id)}
																	/>{" "}
																	{itemLine(bullet)}
																</label>
															))}
													</div>
												))}
											</fieldset>
										);
									})}
								</div>
							)}
						</LoadGate>
					</>
				)}
				{message !== null && <p className="field-error">{message}</p>}
				{action.failure !== null && (
					<ErrorNote
						failure={action.failure}
						what="Could not make the version"
					/>
				)}
				<div className="op-actions">
					<button type="submit" disabled={action.busy}>
						{action.busy ? "Making…" : "Make version"}
					</button>
				</div>
			</form>
		</section>
	);
}
