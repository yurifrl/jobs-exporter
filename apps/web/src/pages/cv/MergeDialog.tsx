import type { CvMergeOutput, CvVersionSummary } from "@exporter/contract";
import { useCallback, useEffect, useId, useState } from "react";
import { client, failureOf } from "../../client.ts";
import { ErrorNote, useLoad } from "../../components/ui.tsx";

type Side = { id: number; name: string };

const CHANGE_LABEL: Record<CvMergeOutput["entries"][number]["change"], string> =
	{
		reworded: "reworded",
		added: "added",
		removed: "removed",
		moved: "moved",
		archived: "archived",
		shown: "shown",
	};

/** What a merge would bring, in a line. */
function describe(counts: CvMergeOutput["counts"]): string {
	const parts: string[] = [];
	if (counts.reworded > 0) parts.push(`${counts.reworded} reworded`);
	if (counts.added > 0) parts.push(`${counts.added} added`);
	if (counts.removed > 0) parts.push(`${counts.removed} removed`);
	if (counts.moved > 0) parts.push(`${counts.moved} moved`);
	if (counts.archived > 0) parts.push(`${counts.archived} archived`);
	if (counts.shown > 0) parts.push(`${counts.shown} shown`);
	return parts.join(", ");
}

const BASE_TEXT: Record<CvMergeOutput["base"]["kind"], string> = {
	merge: "since the last merge of these two",
	fork: "since one was forked from the other",
	ancestor: "since their common ancestor",
	none: "no common point: every difference counts",
};

/**
 * "Pull from <parent>" and "Merge into...": asks the server what the merge
 * would change (a dry run), shows the entries, and merges when Yuri says so.
 * A merge is one new revision of the target whose every change waits on its
 * Review tab; nothing is accepted here.
 *
 * `pull`: the other version is merged into `here`. `into`: `here` is merged
 * into a version picked in the dialog.
 */
export function MergeDialog({
	here,
	mode,
	other,
	onClose,
	onMerged,
}: {
	here: Side;
	mode: "pull" | "into";
	/** The version on the other side; for `into` it is picked in the dialog. */
	other: Side | null;
	onClose: () => void;
	/** Called with the target's id after a merge that wrote a revision. */
	onMerged: (targetId: number) => void;
}) {
	const prefix = useId();
	const [picked, setPicked] = useState<Side | null>(other);
	const versions = useLoad(
		useCallback(
			() =>
				mode === "into" && other === null
					? client.cv.listVersions({})
					: Promise.resolve(null),
			[mode, other],
		),
	);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		const close = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose();
		};
		document.addEventListener("keydown", close);
		return () => document.removeEventListener("keydown", close);
	}, [onClose]);

	const target = mode === "pull" ? here : picked;
	const source = mode === "pull" ? picked : here;
	const targetId = target?.id ?? null;
	const sourceId = source?.id ?? null;
	const preview = useLoad(
		useCallback(
			() =>
				targetId === null || sourceId === null
					? Promise.resolve(null)
					: client.cv.merge({
							id: targetId,
							fromVersionId: sourceId,
							dryRun: "yes",
						}),
			[targetId, sourceId],
		),
	);
	const result = preview.data;
	const choices: CvVersionSummary[] = (versions.data?.versions ?? []).filter(
		(v) => v.id !== here.id,
	);

	async function merge() {
		if (targetId === null || sourceId === null) return;
		setBusy(true);
		setError(null);
		try {
			const made = await client.cv.merge({
				id: targetId,
				fromVersionId: sourceId,
			});
			if (made.revisionNumber === null) {
				setError(made.message);
				setBusy(false);
				return;
			}
			onMerged(targetId);
		} catch (failure) {
			setError(failureOf(failure).message);
			setBusy(false);
		}
	}

	const blocked = result?.blocked ?? null;
	const nothing =
		result !== null && blocked === null && result.entries.length === 0;
	const poolOnly = result?.poolOnly ?? 0;
	const poolNote = poolOnly > 0 && (
		<p className="muted small">
			{poolOnly} {poolOnly === 1 ? "entry differs" : "entries differ"} only by
			pool text: use Update from pool.
		</p>
	);
	return (
		<div className="cvv-overlay">
			<div
				className="cvv-dialog"
				role="dialog"
				aria-modal="true"
				aria-label={
					mode === "pull" ? `Pull from ${other?.name}` : "Merge into another"
				}
			>
				<h2>
					{mode === "pull"
						? `Pull from ${other?.name}`
						: `Merge ${here.name} into…`}
				</h2>
				{mode === "into" && (
					<div className="sm-form">
						<label className="cvm-pick" htmlFor={`${prefix}-into`}>
							<span>The version that receives the changes</span>
							<select
								id={`${prefix}-into`}
								value={picked?.id ?? ""}
								onChange={(event) => {
									const found = choices.find(
										(v) => v.id === Number(event.target.value),
									);
									setPicked(found ? { id: found.id, name: found.name } : null);
								}}
							>
								<option value="">Pick a version</option>
								{choices.map((v) => (
									<option key={v.id} value={v.id}>
										{v.name} (r{v.revisionNumber})
									</option>
								))}
							</select>
						</label>
					</div>
				)}
				{versions.failure !== null && <ErrorNote failure={versions.failure} />}
				{target !== null && source !== null && (
					<p className="muted small">
						Brings the changes <b>{source.name}</b> made into{" "}
						<b>{target.name}</b>
						{result !== null && ` (${BASE_TEXT[result.base.kind]})`}.
					</p>
				)}
				{preview.loading && target !== null && (
					<p className="muted">Looking at what would change…</p>
				)}
				{preview.failure !== null && <ErrorNote failure={preview.failure} />}
				{blocked !== null && (
					<p className="cvm-nothing" role="alert">
						{blocked}
					</p>
				)}
				{result !== null && nothing && (
					<p className="cvm-nothing" role="status">
						Nothing to bring: {source?.name} has no change that {target?.name}{" "}
						lacks.
						{result.skipped > 0 &&
							` ${result.skipped} ${result.skipped === 1 ? "entry was" : "entries were"} left alone: ${target?.name} dropped ${result.skipped === 1 ? "it" : "them"} or has no place for ${result.skipped === 1 ? "it" : "them"}.`}
					</p>
				)}
				{nothing && poolNote}
				{result !== null && blocked === null && !nothing && (
					<>
						<p className="cvm-summary">
							<b>
								{result.entries.length}{" "}
								{result.entries.length === 1 ? "entry" : "entries"}
							</b>{" "}
							would change: {describe(result.counts)}.{" "}
							<span className="muted">
								Each one waits on the Review tab of {target?.name}; reject gives
								its own text back.
							</span>
						</p>
						<ul className="cvm-entries" aria-label="Entries that would change">
							{result.entries.map((entry) => (
								<li className="cvm-entry" key={`${entry.slug}-${entry.change}`}>
									<span
										className={`dot p-${entry.change}`}
										aria-hidden="true"
									/>
									<span className="rid" title={entry.slug}>
										{entry.slug}
									</span>
									<span className="stt">{CHANGE_LABEL[entry.change]}</span>
									{entry.conflict && (
										<span
											className="chip warn"
											title="Both versions changed this entry. The incoming text is applied as a pending change, and the card shows both."
										>
											both changed
										</span>
									)}
								</li>
							))}
						</ul>
						{result.conflicts > 0 && (
							<p className="muted small">
								{result.conflicts}{" "}
								{result.conflicts === 1
									? "entry has text of its own in"
									: "entries have text of their own in"}{" "}
								{target?.name}: the incoming text still lands as a pending
								change, and rejecting it keeps the text there now.
							</p>
						)}
						{result.skipped > 0 && (
							<p className="muted small">
								{result.skipped} {result.skipped === 1 ? "entry" : "entries"}{" "}
								left alone: {target?.name} dropped{" "}
								{result.skipped === 1 ? "it" : "them"} or has no place for{" "}
								{result.skipped === 1 ? "it" : "them"}.
							</p>
						)}
						{poolNote}
					</>
				)}
				{error !== null && (
					<p className="field-error" role="alert">
						{error}
					</p>
				)}
				<div className="cvv-dialog-acts">
					<button type="button" onClick={onClose}>
						Cancel
					</button>
					{result !== null && blocked === null && !nothing && (
						<button
							type="button"
							className="primary"
							disabled={busy}
							onClick={() => void merge()}
						>
							{busy ? "Merging…" : "Merge"}
						</button>
					)}
				</div>
			</div>
		</div>
	);
}
