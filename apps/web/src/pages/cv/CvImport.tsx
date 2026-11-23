import { useState } from "react";
import { client, type Failure, failureOf } from "../../client.ts";
import { ErrorNote, formatNumber } from "../../components/ui.tsx";

/**
 * Import YAML into the pool: the shape of the site's `cv.yml` (adds its
 * pieces to the pool and makes a version of them), or `cv_archive.yml` (only
 * adds to the pool).
 */
export function CvImport({ onImported }: { onImported: () => void }) {
	const [text, setText] = useState("");
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<Failure | null>(null);
	const [result, setResult] = useState<{
		message: string;
		versionId: number | null;
	} | null>(null);

	async function submit() {
		setBusy(true);
		setFailure(null);
		setResult(null);
		try {
			const done = await client.cv.importYaml({
				text,
				...(name.trim() === "" ? {} : { name: name.trim() }),
			});
			setResult({
				message: `Added ${formatNumber(done.itemsAdded)} items to the pool${done.version === null ? "" : ` and made the version "${done.version.name}"`}.`,
				versionId: done.version?.id ?? null,
			});
			setText("");
			onImported();
		} catch (error) {
			setFailure(failureOf(error));
		}
		setBusy(false);
	}

	return (
		<section className="panel cvv-import">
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
						disabled={busy || text.trim() === ""}
						onClick={() => void submit()}
					>
						{busy ? "Importing…" : "Import YAML"}
					</button>
				</div>
				{failure !== null && (
					<ErrorNote failure={failure} what="Could not import" />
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
