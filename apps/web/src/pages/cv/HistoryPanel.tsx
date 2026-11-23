import type { CvChangeCounts, CvVersion } from "@exporter/contract";
import { formatDate } from "../../components/ui.tsx";
import type { SheetEntry } from "./CvSheet.tsx";

/** What a revision (or a comparison) changed, in a line. */
export function describeCounts(counts: CvChangeCounts | null): string {
	if (counts === null) return "No earlier revision to compare with.";
	const parts: string[] = [];
	if (counts.reworded > 0) parts.push(`${counts.reworded} reworded`);
	if (counts.added > 0) parts.push(`${counts.added} added`);
	if (counts.removed > 0) parts.push(`${counts.removed} removed`);
	if (counts.moved > 0) parts.push(`${counts.moved} moved`);
	if (counts.fromPool > 0) {
		parts.push(
			`${counts.fromPool} ${counts.fromPool === 1 ? "entry" : "entries"} took the pool's text`,
		);
	}
	if (counts.archived > 0) parts.push(`${counts.archived} archived`);
	if (counts.shown > 0) parts.push(`${counts.shown} shown`);
	if (counts.editKept > 0) {
		parts.push(
			`${counts.editKept} ${counts.editKept === 1 ? "edit" : "edits"} kept over a pool change`,
		);
	}
	return parts.length === 0 ? "No changes." : parts.join(", ");
}

const CHANGE_LABEL: Record<string, string> = {
	reworded: "reworded",
	added: "added",
	removed: "removed",
	moved: "moved",
	fromPool: "from the pool",
	editKept: "your edit kept",
	archived: "archived",
	shown: "shown",
};

/** Where a comparison is: which revision is shown, and what it is compared with. */
export type CompareState = {
	revision: number | null;
	/** A revision of the same version, or of `withVersion`. */
	withRevision: number | null;
	withVersion: number | null;
};

/**
 * The History tab: two selects that compare any revision with another, or
 * with the version this one was made from, and the revisions as a timeline,
 * newest first. A click on a revision compares it with the one before.
 */
export function HistoryPanel({
	version,
	state,
	changed,
	onCompare,
	onFlash,
}: {
	version: CvVersion;
	state: CompareState;
	/** The entries a comparison marks, for the selected revision. */
	changed: readonly SheetEntry[];
	onCompare: (next: CompareState) => void;
	onFlash: (entry: SheetEntry) => void;
}) {
	const revisions = [...version.revisions].reverse();
	const newest = version.revisions.at(-1)?.number ?? 1;
	const withValue =
		state.withVersion !== null
			? `v${state.withVersion}`
			: state.withRevision !== null
				? `r${state.withRevision}`
				: "";

	/** What a click on revision `n` compares it with. */
	function clickTarget(n: number): CompareState {
		if (n > 1) return { revision: n, withRevision: n - 1, withVersion: null };
		return {
			revision: n,
			withRevision: null,
			withVersion: version.fromVersionId,
		};
	}

	return (
		<>
			<section className="cvp-sec">
				<h3>Compare</h3>
				<label className="cvp-select" htmlFor="cvp-show">
					<span>Show</span>
					<select
						className="cvp-select-field"
						id="cvp-show"
						value={state.revision ?? ""}
						onChange={(event) => {
							const n = Number(event.target.value);
							onCompare(
								event.target.value === ""
									? { revision: null, withRevision: null, withVersion: null }
									: { ...clickTarget(n), ...keepWith(state, n) },
							);
						}}
					>
						<option value="">r{newest} (current)</option>
						{revisions.map((revision) => (
							<option key={revision.id} value={revision.number}>
								r{revision.number}
								{revision.number === newest ? " (current)" : ""}
							</option>
						))}
					</select>
				</label>
				<label className="cvp-select" htmlFor="cvp-with">
					<span>with</span>
					<select
						className="cvp-select-field"
						id="cvp-with"
						value={withValue}
						disabled={state.revision === null}
						onChange={(event) => {
							const value = event.target.value;
							if (state.revision === null) return;
							onCompare(
								value.startsWith("v")
									? {
											revision: state.revision,
											withRevision: null,
											withVersion: Number(value.slice(1)),
										}
									: {
											revision: state.revision,
											withRevision: Number(value.slice(1)),
											withVersion: null,
										},
							);
						}}
					>
						{state.revision === null && (
							<option value="">pick a revision</option>
						)}
						{revisions
							.filter((revision) => revision.number !== state.revision)
							.map((revision) => (
								<option key={revision.id} value={`r${revision.number}`}>
									r{revision.number}
								</option>
							))}
						{version.fromVersionId !== null && (
							<option value={`v${version.fromVersionId}`}>
								{version.fromVersionName} r{version.fromRevisionNumber} (the
								version this one was made from)
							</option>
						)}
					</select>
				</label>
			</section>

			<section className="cvp-sec cvp-timeline">
				<h3>Revisions</h3>
				<ol>
					{revisions.map((revision) => {
						const selected = state.revision === revision.number;
						return (
							<li
								key={revision.id}
								className={selected ? "selected" : undefined}
							>
								<button
									type="button"
									className="cvp-rev"
									aria-pressed={selected}
									onClick={() =>
										onCompare(
											selected
												? {
														revision: null,
														withRevision: null,
														withVersion: null,
													}
												: clickTarget(revision.number),
										)
									}
								>
									<span className="cvp-rev-head">
										<b>r{revision.number}</b>
										<span
											className={`origin ${revision.author === "claude" ? "origin-ai" : "origin-yuri"}`}
										>
											{revision.author === "claude" ? "Claude" : "Yuri"}
										</span>
										{revision.number === newest && (
											<span className="chip accent">current</span>
										)}
										{revision.frozen && <span className="chip">frozen</span>}
										<span className="cvp-rev-date">
											{formatDate(revision.createdAt)}
										</span>
									</span>
									{revision.merge === null &&
										revision.note !== null &&
										revision.note !== "" && (
											<span className="cvp-rev-note">{revision.note}</span>
										)}
									<span className="cvp-rev-counts">
										{revision.frozen && revision.counts === null
											? "Exact copy of what was sent."
											: describeCounts(revision.counts)}
									</span>
								</button>
								{revision.merge !== null && (
									<span className="cvp-rev-note cvp-rev-merge">
										merge of{" "}
										<a href={`#cvversion/${revision.merge.sourceVersionId}`}>
											{revision.merge.sourceVersionName}
										</a>
										{revision.merge.sourceRevisionNumber !== null &&
											` r${revision.merge.sourceRevisionNumber}`}
									</span>
								)}
								{selected && changed.length > 0 && (
									<ul className="cvp-rev-entries">
										{changed.slice(0, 12).map((entry) => (
											<li key={entry.id}>
												<button type="button" onClick={() => onFlash(entry)}>
													<span
														className={`dot p-${entry.change ?? "reworded"}`}
													/>
													<span className="rid" title={entry.slug}>
														{entry.slug}
													</span>
													<span className="stt">
														{CHANGE_LABEL[entry.change ?? ""] ?? "changed"}
													</span>
												</button>
											</li>
										))}
										{changed.length > 12 && (
											<li className="muted small">
												and {changed.length - 12} more
											</li>
										)}
									</ul>
								)}
							</li>
						);
					})}
				</ol>
			</section>
		</>
	);
}

/** Changing the shown revision keeps the version it is compared with, when there is one. */
function keepWith(
	state: CompareState,
	n: number,
): Pick<CompareState, "withRevision" | "withVersion"> | Record<string, never> {
	if (state.withVersion !== null) {
		return { withRevision: null, withVersion: state.withVersion };
	}
	if (state.withRevision !== null && state.withRevision !== n) {
		return { withRevision: state.withRevision, withVersion: null };
	}
	return {};
}
