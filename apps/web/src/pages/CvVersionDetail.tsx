import {
	CV_KINDS,
	type CvKind,
	type CvVersion,
	type CvVersionItem,
} from "@exporter/contract";
import { type FormEvent, useCallback, useState } from "react";
import { client, type Failure, failureOf } from "../client.ts";
import {
	CopyButton,
	ErrorNote,
	formatDateTime,
	formatNumber,
	LoadGate,
	useLoad,
} from "../components/ui.tsx";
import { hashOf, intParam, navigate } from "../route.ts";
import {
	blankToNull,
	ContentInputs,
	type ContentName,
	type Draft,
	EMPTY_DRAFT,
	itemLine,
	KIND_FIELDS,
	KIND_LABEL,
	parseWeight,
} from "./Cv.tsx";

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

const CONTENT_NAMES: ContentName[] = [
	"title",
	"text",
	"link",
	"period",
	"weight",
];

export function CvVersionDetail({
	id,
	params,
}: {
	id: number | null;
	params: URLSearchParams;
}) {
	const revision = intParam(params, "revision");
	const load = useCallback(() => {
		if (id === null) {
			return Promise.reject(new Error("No CV version ID in the address."));
		}
		return client.cv.getVersion({ id, revision });
	}, [id, revision]);
	const loaded = useLoad(load);
	const { reload } = loaded;
	const onSaved = useCallback(() => reload({ quiet: true }), [reload]);

	return (
		<LoadGate loaded={loaded} what="the CV version">
			{(version) => (
				<Detail version={version} viewing={revision} onSaved={onSaved} />
			)}
		</LoadGate>
	);
}

function Detail({
	version,
	viewing,
	onSaved,
}: {
	version: CvVersion;
	/** The revision number in the address; undefined for the newest. */
	viewing: number | undefined;
	onSaved: () => void;
}) {
	const newest = version.revisions.at(-1)?.number ?? version.revision.number;
	const readOnly = version.revision.number !== newest;

	return (
		<>
			<section className="panel sm-header">
				<div className="panel-head">
					<h2>{version.name}</h2>
					<a href={hashOf("cv", { view: "versions" })}>All versions</a>
				</div>
				<div className="sm-line">
					<label className="cv-revision">
						Revision{" "}
						<select
							value={version.revision.number}
							onChange={(e) => {
								const number = Number(e.target.value);
								navigate(
									hashOf(`cvversion/${version.id}`, {
										revision: number === newest ? undefined : number,
									}),
								);
							}}
						>
							{version.revisions.map((r) => (
								<option key={r.number} value={r.number}>
									{r.number}
									{r.frozen ? " (frozen)" : ""}
									{r.number === newest ? " (newest)" : ""}
								</option>
							))}
						</select>
					</label>
					{version.revision.frozen && (
						<span className="origin origin-yuri">frozen</span>
					)}
					<span className="muted">
						{version.revision.note ?? ""} ·{" "}
						{formatDateTime(version.revision.createdAt)}
					</span>
					{version.submissionId !== null && (
						<a href={`#submission/${version.submissionId}`}>
							Submission #{version.submissionId}
						</a>
					)}
				</div>
				{readOnly && (
					<p className="muted small">
						This is an older revision, shown read-only.{" "}
						<a href={`#cvversion/${version.id}`}>Go to the newest</a>.
					</p>
				)}
				{!readOnly && version.revision.frozen && (
					<p className="muted small">
						This revision is attached to a submission and cannot change. An edit
						makes a new revision.
					</p>
				)}
				{!readOnly && <Rename version={version} onSaved={onSaved} />}
				<Actions
					version={version}
					revision={viewing}
					readOnly={readOnly}
					onSaved={onSaved}
				/>
			</section>
			{!readOnly && <Sections version={version} onSaved={onSaved} />}
			<section className="panel">
				<div className="panel-head">
					<h2>Items</h2>
					<span className="muted">
						{formatNumber(version.items.length)} items
					</span>
				</div>
				{version.items.length === 0 ? (
					<p className="empty">Nothing in this version yet.</p>
				) : (
					CV_KINDS.filter((kind) => kind !== "bullet").map((kind) => {
						const items = version.items.filter((i) => i.kind === kind);
						if (items.length === 0) return null;
						return (
							<div className="sm-section" key={kind}>
								<h3>{KIND_LABEL[kind]}</h3>
								<ul className="sm-fields">
									{items.map((item) => (
										<li className="cv-item" key={item.id}>
											<ItemRow
												version={version}
												item={item}
												readOnly={readOnly}
												onSaved={onSaved}
											/>
											<ul className="cv-bullets">
												{version.items
													.filter((b) => b.parentId === item.id)
													.map((bullet) => (
														<li key={bullet.id}>
															<ItemRow
																version={version}
																item={bullet}
																readOnly={readOnly}
																onSaved={onSaved}
															/>
														</li>
													))}
											</ul>
										</li>
									))}
								</ul>
							</div>
						);
					})
				)}
			</section>
			{!readOnly && <AddFromPool version={version} onSaved={onSaved} />}
			{!readOnly && <AddHere version={version} onSaved={onSaved} />}
		</>
	);
}

// The header: name, link, actions -----------------------------------------

function Rename({
	version,
	onSaved,
}: {
	version: CvVersion;
	onSaved: () => void;
}) {
	const [name, setName] = useState(version.name);
	const [submission, setSubmission] = useState(
		version.submissionId === null ? "" : String(version.submissionId),
	);
	const [message, setMessage] = useState<string | null>(null);
	const action = useAction(onSaved);

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (submission.trim() !== "" && !/^\d+$/.test(submission.trim())) {
			setMessage("A submission ID is a number.");
			return;
		}
		setMessage(null);
		await action.run(() =>
			client.cv.updateVersion({
				id: version.id,
				name,
				submissionId:
					submission.trim() === "" ? null : Number(submission.trim()),
			}),
		);
	}

	return (
		<form className="sm-form sm-edit" onSubmit={submit} noValidate>
			<div className="sm-form-row">
				<label>
					Name
					<input value={name} onChange={(e) => setName(e.target.value)} />
				</label>
				<label>
					Made for submission (ID)
					<input
						value={submission}
						onChange={(e) => setSubmission(e.target.value)}
					/>
				</label>
				<button type="submit" disabled={action.busy}>
					{action.busy ? "Saving…" : "Save"}
				</button>
			</div>
			{message !== null && <p className="field-error">{message}</p>}
			{action.failure !== null && (
				<ErrorNote failure={action.failure} what="Could not save" />
			)}
		</form>
	);
}

function Actions({
	version,
	revision,
	readOnly,
	onSaved,
}: {
	version: CvVersion;
	revision: number | undefined;
	readOnly: boolean;
	onSaved: () => void;
}) {
	const [preview, setPreview] = useState<string | null>(null);
	const [yaml, setYaml] = useState<string | null>(null);
	const [result, setResult] = useState<string | null>(null);
	const refresh = useAction(onSaved);
	const render = useAction(() => undefined);
	const remove = useAction(() => navigate(hashOf("cv", { view: "versions" })));

	return (
		<div className="sm-section">
			<div className="op-actions">
				{!readOnly && (
					<button
						type="button"
						disabled={refresh.busy}
						onClick={() =>
							void refresh.run(async () => {
								setResult(null);
								const done = await client.cv.refreshVersion({ id: version.id });
								setResult(
									done.changedUnderOverride.length === 0
										? `Updated from the pool: ${formatNumber(done.refreshed)} items changed, none of them edited by you.`
										: `Updated from the pool: ${formatNumber(done.refreshed)} items changed, ${formatNumber(done.changedUnderOverride.length)} of them under your edits (marked below).`,
								);
							})
						}
					>
						{refresh.busy ? "Updating…" : "Update from pool"}
					</button>
				)}
				<button
					type="button"
					disabled={render.busy}
					onClick={() =>
						preview === null
							? void render.run(async () => {
									setPreview(
										(await client.cv.html({ id: version.id, revision })).text,
									);
								})
							: setPreview(null)
					}
				>
					{preview === null ? "Preview" : "Close preview"}
				</button>
				<button
					type="button"
					disabled={render.busy}
					onClick={() =>
						void render.run(async () => {
							const { text } = await client.cv.html({
								id: version.id,
								revision,
							});
							const url = URL.createObjectURL(
								new Blob([text], { type: "text/html" }),
							);
							const link = document.createElement("a");
							link.href = url;
							link.download = `${version.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.html`;
							link.click();
							URL.revokeObjectURL(url);
						})
					}
				>
					Download HTML
				</button>
				<CopyButton
					label="Copy text"
					text={async () =>
						(await client.cv.text({ id: version.id, revision })).text
					}
				/>
				<button
					type="button"
					disabled={render.busy}
					onClick={() =>
						yaml === null
							? void render.run(async () => {
									setYaml(
										(await client.cv.exportYaml({ id: version.id, revision }))
											.text,
									);
								})
							: setYaml(null)
					}
				>
					{yaml === null ? "Export YAML" : "Close YAML"}
				</button>
				<button
					type="button"
					disabled={remove.busy}
					onClick={() => {
						if (
							window.confirm(
								`Delete the version "${version.name}" with all its revisions? This cannot be undone.`,
							)
						) {
							void remove.run(() =>
								client.cv.deleteVersion({ id: version.id }),
							);
						}
					}}
				>
					Delete version
				</button>
			</div>
			{[refresh, render, remove].map(
				(action, index) =>
					action.failure !== null && (
						<ErrorNote
							// biome-ignore lint/suspicious/noArrayIndexKey: three fixed slots
							key={index}
							failure={action.failure}
							what="That did not work"
						/>
					),
			)}
			{result !== null && <p className="good">{result}</p>}
			{preview !== null && (
				<iframe
					className="cv-preview"
					title="CV preview"
					sandbox="allow-scripts allow-modals"
					srcDoc={preview}
				/>
			)}
			{yaml !== null && (
				<>
					<CopyButton text={yaml} />
					<textarea
						rows={16}
						readOnly
						aria-label="Exported YAML"
						value={yaml}
					/>
				</>
			)}
		</div>
	);
}

function Sections({
	version,
	onSaved,
}: {
	version: CvVersion;
	onSaved: () => void;
}) {
	const { revision } = version;
	const [skillsTitle, setSkillsTitle] = useState(revision.skillsTitle);
	const [minWeight, setMinWeight] = useState(String(revision.skillsMinWeight));
	const [projectsTitle, setProjectsTitle] = useState(revision.projectsTitle);
	const [experienceTitle, setExperienceTitle] = useState(
		revision.experienceTitle,
	);
	const [message, setMessage] = useState<string | null>(null);
	const action = useAction(onSaved);

	async function submit(event: FormEvent) {
		event.preventDefault();
		const weight = parseWeight(minWeight);
		if (!weight.ok || weight.value === null) {
			setMessage("The minimum weight is a whole number from 1 to 10.");
			return;
		}
		if (
			[skillsTitle, projectsTitle, experienceTitle].some((t) => t.trim() === "")
		) {
			setMessage("A section title must not be blank.");
			return;
		}
		setMessage(null);
		const skillsMinWeight = weight.value;
		await action.run(() =>
			client.cv.updateVersion({
				id: version.id,
				skillsTitle,
				skillsMinWeight,
				projectsTitle,
				experienceTitle,
			}),
		);
	}

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>Sections</h2>
			</div>
			<form className="sm-form sm-edit" onSubmit={submit} noValidate>
				<div className="sm-form-row">
					<label>
						Skills title
						<input
							value={skillsTitle}
							onChange={(e) => setSkillsTitle(e.target.value)}
						/>
					</label>
					<label>
						Show skills of weight at least
						<input
							value={minWeight}
							inputMode="numeric"
							onChange={(e) => setMinWeight(e.target.value)}
						/>
					</label>
					<label>
						Experience title
						<input
							value={experienceTitle}
							onChange={(e) => setExperienceTitle(e.target.value)}
						/>
					</label>
					<label>
						Projects title
						<input
							value={projectsTitle}
							onChange={(e) => setProjectsTitle(e.target.value)}
						/>
					</label>
				</div>
				{message !== null && <p className="field-error">{message}</p>}
				{action.failure !== null && (
					<ErrorNote failure={action.failure} what="Could not save" />
				)}
				<div className="op-actions">
					<button type="submit" disabled={action.busy}>
						{action.busy ? "Saving…" : "Save sections"}
					</button>
				</div>
			</form>
		</section>
	);
}

// One item ----------------------------------------------------------------

function draftOf(item: CvVersionItem): Draft {
	return {
		title: item.title ?? "",
		text: item.text ?? "",
		link: item.link ?? "",
		period: item.period ?? "",
		weight: item.weight === null ? "" : String(item.weight),
	};
}

function ItemRow({
	version,
	item,
	readOnly,
	onSaved,
}: {
	version: CvVersion;
	item: CvVersionItem;
	readOnly: boolean;
	onSaved: () => void;
}) {
	const [editing, setEditing] = useState(false);
	const remove = useAction(onSaved);
	const keep = useAction(onSaved);
	const reset = useAction(onSaved);

	return (
		<div className="cv-line">
			<div className="cv-row">
				<span className="cv-text">{itemLine(item)}</span>
				{item.overridden.length > 0 && (
					<span className="origin origin-ai" title="Edited in this version">
						edited: {item.overridden.join(", ")}
					</span>
				)}
				{item.itemId === null && (
					<span className="origin" title="Not in the pool">
						only here
					</span>
				)}
				{!readOnly && (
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
							disabled={remove.busy}
							onClick={() => {
								if (
									window.confirm(
										`Remove this item${item.kind === "bullet" ? "" : " and its bullets"} from the version? The pool keeps it.`,
									)
								) {
									void remove.run(() =>
										client.cv.removeVersionItem({
											id: version.id,
											itemId: item.id,
										}),
									);
								}
							}}
						>
							Remove
						</button>
					</span>
				)}
			</div>
			{item.overridden.map((name) => (
				<div className="cv-pool-line" key={name}>
					<span className="muted small">
						Pool {name}:{" "}
						{item.base[name] === null ? "(empty)" : String(item.base[name])}
					</span>
					{!readOnly && (
						<button
							type="button"
							className="sm-small-button"
							disabled={reset.busy}
							onClick={() =>
								void reset.run(() =>
									client.cv.setVersionItems({
										id: version.id,
										items: [{ id: item.id, [name]: null }],
									}),
								)
							}
						>
							Reset to pool
						</button>
					)}
				</div>
			))}
			{item.baseChanged && (
				<div className="cv-changed">
					<span>The pool text changed since your edit.</span>
					{!readOnly && item.overridden[0] !== undefined && (
						<button
							type="button"
							className="sm-small-button"
							disabled={keep.busy}
							onClick={() => {
								const name = item.overridden[0] as ContentName;
								void keep.run(() =>
									client.cv.setVersionItems({
										id: version.id,
										items: [{ id: item.id, [name]: item[name] }],
									}),
								);
							}}
						>
							Keep my edit
						</button>
					)}
				</div>
			)}
			{[remove, keep, reset].map(
				(action, index) =>
					action.failure !== null && (
						<ErrorNote
							// biome-ignore lint/suspicious/noArrayIndexKey: three fixed slots
							key={index}
							failure={action.failure}
							what="That did not work"
						/>
					),
			)}
			{editing && !readOnly && (
				<EditRow
					version={version}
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

function EditRow({
	version,
	item,
	onSaved,
}: {
	version: CvVersion;
	item: CvVersionItem;
	onSaved: () => void;
}) {
	const [draft, setDraft] = useState<Draft>(() => draftOf(item));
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
		const before = draftOf(item);
		const fields = KIND_FIELDS[item.kind];
		// Only what changed becomes an edit.
		const changes: Record<string, string | number | null> = {};
		for (const name of CONTENT_NAMES) {
			if (fields[name] === undefined || draft[name] === before[name]) continue;
			changes[name] = name === "weight" ? weight.value : draft[name].trim();
		}
		if (Object.keys(changes).length === 0) {
			onSaved();
			return;
		}
		await action.run(() =>
			client.cv.setVersionItems({
				id: version.id,
				items: [{ id: item.id, ...changes }],
			}),
		);
	}

	return (
		<form className="sm-form sm-edit" onSubmit={submit} noValidate>
			<ContentInputs
				kind={item.kind}
				draft={draft}
				onChange={(patch) => setDraft({ ...draft, ...patch })}
				idPrefix={`row-${item.id}`}
			/>
			<p className="muted small">
				{item.itemId === null
					? "This item exists only in this version."
					: "Your change is kept in this version; the pool is not touched."}
			</p>
			{message !== null && <p className="field-error">{message}</p>}
			{action.failure !== null && (
				<ErrorNote failure={action.failure} what="Could not save" />
			)}
			<div className="op-actions">
				<button type="submit" disabled={action.busy}>
					{action.busy ? "Saving…" : "Save"}
				</button>
			</div>
		</form>
	);
}

// Adding ------------------------------------------------------------------

function AddFromPool({
	version,
	onSaved,
}: {
	version: CvVersion;
	onSaved: () => void;
}) {
	const [picked, setPicked] = useState("");
	const pool = useLoad(
		useCallback(() => client.cv.listItems({ archived: "no" }), []),
	);
	const action = useAction(onSaved);
	const inVersion = new Set(version.items.map((i) => i.itemId));

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>Add from the pool</h2>
			</div>
			<LoadGate loaded={pool} what="the pool">
				{(data) => (
					<div className="sm-form sm-edit">
						<label>
							Item
							<select
								value={picked}
								onChange={(e) => setPicked(e.target.value)}
							>
								<option value="">Choose an item</option>
								{CV_KINDS.map((kind) => {
									const items = data.items.filter(
										(i) => i.kind === kind && !inVersion.has(i.id),
									);
									if (items.length === 0) return null;
									return (
										<optgroup key={kind} label={KIND_LABEL[kind]}>
											{items.map((item) => (
												<option key={item.id} value={item.id}>
													{itemLine(item)}
													{item.parentId === null
														? ""
														: ` (under ${data.items.find((p) => p.id === item.parentId)?.title ?? "?"})`}
												</option>
											))}
										</optgroup>
									);
								})}
							</select>
						</label>
						<p className="muted small">
							A bullet brings its experience or project with it.
						</p>
						{action.failure !== null && (
							<ErrorNote
								failure={action.failure}
								what="Could not add the item"
							/>
						)}
						<div className="op-actions">
							<button
								type="button"
								disabled={action.busy || picked === ""}
								onClick={() =>
									void action
										.run(() =>
											client.cv.setVersionItems({
												id: version.id,
												items: [{ itemId: Number(picked) }],
											}),
										)
										.then((outcome) => outcome.ok && setPicked(""))
								}
							>
								{action.busy ? "Adding…" : "Add to version"}
							</button>
						</div>
					</div>
				)}
			</LoadGate>
		</section>
	);
}

function AddHere({
	version,
	onSaved,
}: {
	version: CvVersion;
	onSaved: () => void;
}) {
	const [kind, setKind] = useState<CvKind>("bullet");
	const [parentId, setParentId] = useState("");
	const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
	const [message, setMessage] = useState<string | null>(null);
	const action = useAction(onSaved);
	const parents = version.items.filter(
		(i) => i.kind === "experience" || i.kind === "project",
	);

	async function submit(event: FormEvent) {
		event.preventDefault();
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
		const entry: Record<string, string | number> = {};
		for (const name of ["title", "text", "link", "period"] as const) {
			const value = blankToNull(draft[name]);
			if (fields[name] !== undefined && value !== null) entry[name] = value;
		}
		if (fields.weight !== undefined && weight.value !== null) {
			entry.weight = weight.value;
		}
		const outcome = await action.run(() =>
			client.cv.setVersionItems({
				id: version.id,
				items: [
					{
						kind,
						...(kind === "bullet" ? { parentId: Number(parentId) } : {}),
						...entry,
					},
				],
			}),
		);
		if (outcome.ok) setDraft(EMPTY_DRAFT);
	}

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>Add an item only here</h2>
			</div>
			<p className="muted small">
				It is not in the pool; it belongs to this version only.
			</p>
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
					idPrefix="here"
				/>
				{message !== null && <p className="field-error">{message}</p>}
				{action.failure !== null && (
					<ErrorNote failure={action.failure} what="Could not add the item" />
				)}
				<div className="op-actions">
					<button type="submit" disabled={action.busy}>
						{action.busy ? "Adding…" : "Add item"}
					</button>
				</div>
			</form>
		</section>
	);
}
