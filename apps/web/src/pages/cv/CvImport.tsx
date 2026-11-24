import type { CvImportOutput } from "@exporter/contract";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { client, failureOf } from "../../client.ts";

type Target = "newVersion" | "version" | "library";

/**
 * The import dialog: a YAML file (chosen or pasted) goes to a new CV, into
 * this CV, or to the library only. It shows what the import did.
 */
export function CvImport({
	open,
	onClose,
	activeId,
	activeName,
	onImported,
}: {
	open: boolean;
	onClose: () => void;
	/** The open CV, for "Into this CV"; null when there is none. */
	activeId: number | null;
	activeName: string | null;
	/** Called after an import worked, with its counts. */
	onImported: (result: CvImportOutput, target: Target) => void;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [text, setText] = useState("");
	const [fileName, setFileName] = useState<string | undefined>(undefined);
	const [target, setTarget] = useState<Target>("newVersion");
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const [result, setResult] = useState<CvImportOutput | null>(null);

	useEffect(() => {
		const element = dialog.current;
		if (!element) {
			return;
		}
		if (open && !element.open) {
			element.showModal();
		} else if (!open && element.open) {
			element.close();
		}
	}, [open]);

	async function pickFile(file: File | undefined) {
		if (file) {
			setFileName(file.name);
			setText(await file.text());
			setResult(null);
		}
	}

	async function submit(event: FormEvent) {
		event.preventDefault();
		setProblem(null);
		setResult(null);
		if (text.trim() === "") {
			setProblem("Choose a file or paste the YAML first.");
			return;
		}
		if (target === "newVersion" && name.trim() === "") {
			setProblem("Name the new CV.");
			return;
		}
		setBusy(true);
		try {
			const done = await client.cv.importYaml({
				text,
				target,
				...(target === "newVersion" ? { name: name.trim() } : {}),
				...(target === "version" && activeId !== null
					? { versionId: activeId }
					: {}),
				...(fileName === undefined ? {} : { fileName }),
			});
			setResult(done);
			onImported(done, target);
		} catch (error) {
			setProblem(failureOf(error).message);
		} finally {
			setBusy(false);
		}
	}

	return (
		<dialog ref={dialog} className="cvx-dialog" onClose={onClose}>
			<form onSubmit={(event) => void submit(event)}>
				<div className="panel-head">
					<h2>Import YAML</h2>
					<button type="button" className="cvx-q" onClick={onClose}>
						Close
					</button>
				</div>
				<p className="muted small">
					A CV file in the format of the site's cv.yml, with or without ids.
					Each piece is found in the library or added to it.
				</p>
				<div className="cvx-import-source">
					<input
						type="file"
						accept=".yml,.yaml,.txt,text/yaml,text/plain"
						aria-label="A YAML file"
						onChange={(event) => void pickFile(event.target.files?.[0])}
					/>
					<textarea
						aria-label="The YAML text"
						placeholder="Or paste the YAML here"
						rows={8}
						value={text}
						spellCheck={false}
						onChange={(event) => {
							setText(event.target.value);
							setFileName(undefined);
							setResult(null);
						}}
					/>
				</div>
				<fieldset className="cvx-targets">
					<legend>Where it goes</legend>
					<label className="check">
						<input
							type="radio"
							name="cv-import-target"
							checked={target === "newVersion"}
							onChange={() => setTarget("newVersion")}
						/>
						A new CV
					</label>
					{target === "newVersion" && (
						<input
							type="text"
							aria-label="Name of the new CV"
							placeholder="Name of the new CV"
							value={name}
							spellCheck={false}
							onChange={(event) => setName(event.target.value)}
						/>
					)}
					<label className="check">
						<input
							type="radio"
							name="cv-import-target"
							checked={target === "version"}
							disabled={activeId === null}
							onChange={() => setTarget("version")}
						/>
						Into this CV{activeName !== null ? ` (${activeName})` : ""}: picks
						what it lacks, unpicks nothing
					</label>
					<label className="check">
						<input
							type="radio"
							name="cv-import-target"
							checked={target === "library"}
							onChange={() => setTarget("library")}
						/>
						The library only: no CV picks it
					</label>
				</fieldset>
				{problem !== null && (
					<p className="cvx-error" role="alert">
						{problem}
					</p>
				)}
				{result !== null && (
					<dl className="cvx-result" aria-label="What the import did">
						<dt>Items created</dt>
						<dd>{result.itemsCreated}</dd>
						<dt>Items found</dt>
						<dd>{result.itemsReused}</dd>
						{target !== "library" && (
							<>
								<dt>Picks added</dt>
								<dd>{result.picksAdded}</dd>
							</>
						)}
						<dt>Section titles set</dt>
						<dd>{result.sectionTitlesSet}</dd>
						{result.conflicts.length > 0 && (
							<>
								<dt>Skipped</dt>
								<dd>
									{result.conflicts.map((conflict) => (
										<div key={conflict.id}>
											<span className="mono">{conflict.id}</span>:{" "}
											{conflict.reason}
										</div>
									))}
								</dd>
							</>
						)}
					</dl>
				)}
				<div className="cvx-dialog-acts">
					<button type="submit" className="primary" disabled={busy}>
						{busy ? "Importing…" : "Import"}
					</button>
					<button type="button" onClick={onClose}>
						{result === null ? "Cancel" : "Done"}
					</button>
				</div>
			</form>
		</dialog>
	);
}
