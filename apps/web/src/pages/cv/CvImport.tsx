import type { CvImportOutput, CvVersionSummary } from "@exporter/contract";
import { useEffect, useId, useState } from "react";
import { client, failureOf } from "../../client.ts";
import { formatNumber } from "../../components/ui.tsx";
import { hashOf } from "../../route.ts";

export type ImportTarget = "newVersion" | "version" | "pool";

const TARGETS: { id: ImportTarget; label: string; hint: string }[] = [
	{
		id: "newVersion",
		label: "New version (orphan)",
		hint: "The file becomes a version of its own, made from no other version. Its entries are added to the pool when the pool lacks them.",
	},
	{
		id: "version",
		label: "Into a version",
		hint: "What the file has and the version lacks is added in the file's place, and an entry the file says another way gets the file's text as an edit. Nothing is removed. It all goes into one new revision.",
	},
	{
		id: "pool",
		label: "Pool only",
		hint: "The entries are added to the pool and no version is made. The shape of cv_archive.yml always goes here.",
	},
];

/** The line after an import: what was done, in counts. */
function resultLine(done: CvImportOutput, target: ImportTarget): string {
	const pool = `${formatNumber(done.poolCreated)} added to the pool, ${formatNumber(done.poolReused)} already there`;
	if (done.version === null) return `${pool}.`;
	if (target === "version") {
		if (done.revision === null) {
			return `${pool}. The version already has everything the file says, so no revision was made.`;
		}
		return `${pool}. In "${done.version.name}": ${formatNumber(done.entriesAdded)} added, ${formatNumber(done.entriesChanged)} changed${done.sectionTitlesSet > 0 ? `, ${done.sectionTitlesSet} section ${done.sectionTitlesSet === 1 ? "setting" : "settings"} set` : ""}, as revision ${done.revision}.`;
	}
	return `${pool}. Made the version "${done.version.name}" with ${formatNumber(done.entriesAdded)} entries${done.entriesChanged > 0 ? `, ${formatNumber(done.entriesChanged)} with the file's own link, period or weight` : ""}.`;
}

/** Where to look at what an import made. */
function resultLink(
	done: CvImportOutput,
	target: ImportTarget,
): { href: string; label: string } {
	if (done.version === null) {
		return { href: hashOf("cv", { view: "pool" }), label: "Open the pool" };
	}
	const path = `cvversion/${done.version.id}`;
	if (target === "version" && done.revision !== null && done.revision > 1) {
		return {
			href: hashOf(path, {
				tab: "history",
				revision: done.revision,
				with: done.revision - 1,
			}),
			label: `See what revision ${done.revision} changed`,
		};
	}
	return { href: `#${path}`, label: "Open the version" };
}

/**
 * Import YAML (a dialog): the shape of the site's `cv.yml` becomes a new
 * version with no parent, goes into one existing version as a new revision,
 * or only adds its entries to the pool; the shape of `cv_archive.yml` only
 * adds to the pool. Opened from the versions list (all three targets) or from
 * a version's More menu (`into`: that version only).
 */
export function CvImport({
	versions = [],
	start = "newVersion",
	into,
	onClose,
	onImported,
}: {
	/** The versions "Into a version" can pick; not used with `into`. */
	versions?: readonly CvVersionSummary[];
	start?: ImportTarget;
	/** Import into this version, and nowhere else. */
	into?: { id: number; name: string };
	onClose: () => void;
	/** Called after an import that worked, so the page behind reloads. */
	onImported: () => void;
}) {
	const prefix = useId();
	const [target, setTarget] = useState<ImportTarget>(
		into === undefined ? start : "version",
	);
	const [versionId, setVersionId] = useState<number | null>(
		into?.id ?? versions[0]?.id ?? null,
	);
	const [name, setName] = useState("");
	const [archived, setArchived] = useState(false);
	const [text, setText] = useState("");
	const [fileName, setFileName] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [result, setResult] = useState<{
		line: string;
		link: { href: string; label: string };
	} | null>(null);

	useEffect(() => {
		const close = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose();
		};
		document.addEventListener("keydown", close);
		return () => document.removeEventListener("keydown", close);
	}, [onClose]);

	async function pick(file: File | undefined) {
		if (file === undefined) return;
		try {
			setText(await file.text());
			setFileName(file.name);
			setError(null);
		} catch {
			setError(`Could not read the file "${file.name}".`);
		}
	}

	const missing =
		text.trim() === ""
			? "Choose a file or paste the YAML."
			: target === "version" && versionId === null
				? "Choose the version to import into."
				: null;

	async function submit() {
		setBusy(true);
		setError(null);
		setResult(null);
		try {
			const done = await client.cv.importYaml({
				text,
				target,
				...(target === "version" && versionId !== null ? { versionId } : {}),
				...(target === "newVersion" && name.trim() !== ""
					? { name: name.trim() }
					: {}),
				...(archived ? { archived: "yes" as const } : {}),
				...(fileName === null ? {} : { fileName }),
			});
			setResult({
				line: resultLine(done, target),
				link: resultLink(done, target),
			});
			setText("");
			setFileName(null);
			onImported();
		} catch (failure) {
			setError(failureOf(failure).message);
		}
		setBusy(false);
	}

	const hint = TARGETS.find((t) => t.id === target)?.hint;
	return (
		<div className="cvv-overlay">
			<div
				className="cvv-dialog"
				role="dialog"
				aria-modal="true"
				aria-label={
					into === undefined ? "Import YAML" : `Import YAML into ${into.name}`
				}
			>
				<h2>
					{into === undefined ? "Import YAML" : `Import YAML into ${into.name}`}
				</h2>
				<div className="sm-form sm-edit">
					{into === undefined && (
						<fieldset className="cvv-filters" aria-label="Where it goes">
							{TARGETS.map((t) => (
								<button
									key={t.id}
									type="button"
									className={target === t.id ? "active" : undefined}
									aria-pressed={target === t.id}
									onClick={() => setTarget(t.id)}
								>
									{t.label}
								</button>
							))}
						</fieldset>
					)}
					{into === undefined && hint !== undefined && (
						<p className="muted small">{hint}</p>
					)}
					{into !== undefined && (
						<p className="muted small">{TARGETS[1]?.hint}</p>
					)}
					{target === "version" && into === undefined && (
						<label htmlFor={`${prefix}-version`}>
							<span>The version</span>
							<select
								id={`${prefix}-version`}
								value={versionId ?? ""}
								onChange={(event) => setVersionId(Number(event.target.value))}
							>
								{versions.map((v) => (
									<option key={v.id} value={v.id}>
										{v.name} (r{v.revisionNumber})
									</option>
								))}
							</select>
						</label>
					)}
					{target === "newVersion" && (
						<label htmlFor={`${prefix}-name`}>
							<span>Name of the new version (for the shape of cv.yml)</span>
							<input
								id={`${prefix}-name`}
								value={name}
								onChange={(event) => setName(event.target.value)}
							/>
						</label>
					)}
					<label htmlFor={`${prefix}-file`}>
						<span>The file{fileName === null ? "" : `: ${fileName}`}</span>
						<input
							id={`${prefix}-file`}
							type="file"
							accept=".yml,.yaml,text/yaml,text/plain"
							onChange={(event) => void pick(event.target.files?.[0])}
						/>
					</label>
					<textarea
						rows={6}
						aria-label="YAML to import"
						placeholder={
							"or paste it here\ntitle: Platform Engineer\ncontent: …"
						}
						value={text}
						onChange={(event) => {
							setText(event.target.value);
							setFileName(null);
						}}
					/>
					<label className="check cvv-check" htmlFor={`${prefix}-archived`}>
						<input
							id={`${prefix}-archived`}
							type="checkbox"
							checked={archived}
							onChange={(event) => setArchived(event.target.checked)}
						/>{" "}
						{target === "version"
							? "Add new entries as archived"
							: "Add new pool entries as archived"}
					</label>
					{error !== null && (
						<p className="field-error" role="alert">
							{error}
						</p>
					)}
					{result !== null && (
						<p className="good" role="status">
							{result.line} <a href={result.link.href}>{result.link.label}</a>
						</p>
					)}
				</div>
				<div className="cvv-dialog-acts">
					<button type="button" onClick={onClose}>
						{result === null ? "Cancel" : "Close"}
					</button>
					<button
						type="button"
						className="primary"
						disabled={busy || missing !== null}
						title={missing ?? undefined}
						onClick={() => void submit()}
					>
						{busy ? "Importing…" : "Import"}
					</button>
				</div>
			</div>
		</div>
	);
}
