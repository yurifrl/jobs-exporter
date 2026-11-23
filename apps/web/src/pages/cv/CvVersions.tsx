import type {
	AgentRun,
	CvVersion,
	CvVersionSummary,
	SubmissionSummary,
} from "@exporter/contract";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { client, failureOf } from "../../client.ts";
import { formatDate, LoadGate, useLoad } from "../../components/ui.tsx";
import { hashOf, navigate } from "../../route.ts";
import { useRefreshWhileRunning } from "../Agents.tsx";
import { CvImport, type ImportTarget } from "./CvImport.tsx";
import { describeCounts } from "./HistoryPanel.tsx";
import { MergeDialog } from "./MergeDialog.tsx";
import { NewVersionDialog } from "./NewVersionDialog.tsx";

type Filter = "all" | "claude" | "review" | "sent";

const FILTERS: {
	id: Filter;
	label: string;
	keeps: (v: CvVersionSummary) => boolean;
}[] = [
	{ id: "all", label: "All", keeps: () => true },
	{
		id: "claude",
		label: "Made by Claude",
		keeps: (v) => v.createdBy === "claude",
	},
	{ id: "review", label: "Needs review", keeps: (v) => v.pending > 0 },
	{ id: "sent", label: "Sent", keeps: (v) => v.sentRevisionNumber !== null },
];

type Job = Pick<
	SubmissionSummary,
	"id" | "title" | "companyName" | "currentStage"
>;

/** What a version changed against the one it was made from, in a line. */
function changesLine(version: CvVersionSummary): string {
	if (version.changes === null) {
		return version.fromVersionId === null
			? "Not made from another version."
			: "Made from a version that is gone.";
	}
	const { reworded, added, removed, moved } = version.changes;
	return describeCounts({
		reworded,
		added,
		removed,
		moved,
		fromPool: 0,
		editKept: 0,
		archived: 0,
		shown: 0,
	});
}

/**
 * The CV versions (`#cv`): every version as a tree by the version it was made
 * from, with what changed, who made it, the job it is for and its state. A
 * running `cv-tailor` shows as a row of its own.
 */
export function CvVersions({ params }: { params: URLSearchParams }) {
	const versions = useLoad(useCallback(() => client.cv.listVersions({}), []));
	const submissions = useLoad(
		useCallback(() => client.submissions.list({ limit: 500 }), []),
	);
	const agents = useLoad(useCallback(() => client.agents.list({}), []));
	const runs = useLoad(
		useCallback(
			() => client.agents.listRuns({ agent: "cv-tailor", limit: 20 }),
			[],
		),
	);
	const [filter, setFilter] = useState<Filter>("all");
	const [dialog, setDialog] = useState(false);
	const [importing, setImporting] = useState<ImportTarget | null>(
		params.get("import") === "pool"
			? "pool"
			: params.get("import") === "1"
				? "newVersion"
				: null,
	);
	const [notice, setNotice] = useState<string | null>(null);

	const reloadRuns = runs.reload;
	const reloadVersions = versions.reload;
	useRefreshWhileRunning(
		runs.data?.runs ?? [],
		useCallback(() => reloadRuns({ quiet: true }), [reloadRuns]),
	);
	// When a run ends, the version it made or changed is on the list.
	const running = (runs.data?.runs ?? []).filter((r) => r.status === "running");
	const wasRunning = useRef(0);
	useEffect(() => {
		if (wasRunning.current > 0 && running.length < wasRunning.current) {
			reloadVersions({ quiet: true });
		}
		wasRunning.current = running.length;
	}, [running.length, reloadVersions]);

	const jobs = useMemo(
		() =>
			new Map<number, Job>(
				(submissions.data?.submissions ?? []).map((s) => [s.id, s]),
			),
		[submissions.data],
	);
	const all = versions.data?.versions ?? [];
	const names = new Map(all.map((v) => [v.id, v.name]));

	const tree = useMemo(() => {
		const ids = new Set(all.map((v) => v.id));
		const children = new Map<number, CvVersionSummary[]>();
		const roots: CvVersionSummary[] = [];
		for (const v of all) {
			if (v.fromVersionId !== null && ids.has(v.fromVersionId)) {
				children.set(v.fromVersionId, [
					...(children.get(v.fromVersionId) ?? []),
					v,
				]);
			} else {
				roots.push(v);
			}
		}
		return { roots, children };
	}, [all]);

	const keeps = FILTERS.find((f) => f.id === filter)?.keeps ?? (() => true);

	return (
		<>
			<section className="panel cvv">
				<div className="panel-head">
					<h2>CV versions</h2>
					{versions.data !== null && (
						<span className="muted">{all.length} versions</span>
					)}
					<span className="cvv-head-links">
						<a href={hashOf("cv", { view: "pool" })}>The pool, as a page</a>
						<button type="button" onClick={() => setImporting("newVersion")}>
							Import YAML
						</button>
						<button
							type="button"
							className="primary"
							onClick={() => setDialog(true)}
						>
							New version for a job
						</button>
					</span>
				</div>
				{notice !== null && <p className="cvp-strip">{notice}</p>}
				<fieldset className="cvv-filters" aria-label="Filter">
					{FILTERS.map((f) => (
						<button
							key={f.id}
							type="button"
							className={filter === f.id ? "active" : undefined}
							aria-pressed={filter === f.id}
							onClick={() => setFilter(f.id)}
						>
							{f.label}{" "}
							<span className="muted">{all.filter(f.keeps).length}</span>
						</button>
					))}
					<span className="muted small cvv-hint">
						Lines show which version each one was made from. The newest revision
						of a version is the one in use.
					</span>
				</fieldset>

				<LoadGate loaded={versions} what="the CV versions">
					{() => (
						<>
							{running.map((run) => (
								<WorkingRow key={run.id} run={run} jobs={jobs} names={names} />
							))}
							{all.length === 0 && running.length === 0 ? (
								<p className="empty">
									No versions yet. Import a YAML file, or ask Claude for a
									version for a job.
								</p>
							) : filter === "all" ? (
								<Branch
									nodes={tree.roots}
									kidsOf={tree.children}
									depth={0}
									jobs={jobs}
									onChanged={(text) => {
										if (text !== null) setNotice(text);
										reloadVersions({ quiet: true });
									}}
								/>
							) : (
								<div className="cvv-flat">
									{all.filter(keeps).map((v) => (
										<Row
											key={v.id}
											version={v}
											job={
												v.submissionId === null
													? undefined
													: jobs.get(v.submissionId)
											}
											hasChildren={false}
											onChanged={(text) => {
												if (text !== null) setNotice(text);
												reloadVersions({ quiet: true });
											}}
										/>
									))}
									{all.filter(keeps).length === 0 && (
										<p className="empty">No version matches this filter.</p>
									)}
								</div>
							)}
						</>
					)}
				</LoadGate>
			</section>

			{importing !== null && (
				<CvImport
					versions={all}
					start={importing}
					onClose={() => setImporting(null)}
					onImported={() => reloadVersions({ quiet: true })}
				/>
			)}

			{dialog && (
				<NewVersionDialog
					submissions={submissions.data?.submissions ?? []}
					versions={all}
					agentsEnabled={
						agents.data !== null
							? agents.data.enabled
							: agents.failure !== null
								? false
								: null
					}
					onClose={() => setDialog(false)}
					onStarted={() => reloadRuns({ quiet: true })}
				/>
			)}
		</>
	);
}

/** The versions made from one version, each with its own branch. */
function Branch({
	nodes,
	kidsOf,
	depth,
	jobs,
	onChanged,
}: {
	nodes: readonly CvVersionSummary[];
	kidsOf: ReadonlyMap<number, CvVersionSummary[]>;
	depth: number;
	jobs: ReadonlyMap<number, Job>;
	onChanged: (notice: string | null) => void;
}) {
	return (
		<div className={depth === 0 ? "cvv-tree" : "cvv-tree cvv-branch"}>
			{nodes.map((version) => {
				const kids = kidsOf.get(version.id) ?? [];
				return (
					<div key={version.id}>
						<Row
							version={version}
							job={
								version.submissionId === null
									? undefined
									: jobs.get(version.submissionId)
							}
							hasChildren={kids.length > 0}
							onChanged={onChanged}
						/>
						{kids.length > 0 && (
							<Branch
								nodes={kids}
								kidsOf={kidsOf}
								depth={depth + 1}
								jobs={jobs}
								onChanged={onChanged}
							/>
						)}
					</div>
				);
			})}
		</div>
	);
}

/** A run of `cv-tailor` that has not finished. */
function WorkingRow({
	run,
	jobs,
	names,
}: {
	run: AgentRun;
	jobs: ReadonlyMap<number, Job>;
	names: ReadonlyMap<number, string>;
}) {
	const input = (name: string) =>
		run.inputs.find((pair) => pair.name === name)?.value;
	const job = jobs.get(Number(input("submissionId")));
	const target = names.get(Number(input("versionId")));
	return (
		<div className="cvv-row working" role="status">
			<span className="cvv-working-dot" aria-hidden="true" />
			<div>
				<b>Claude is working</b>
				<span className="muted">
					{" "}
					{target !== undefined
						? `on ${target}`
						: job !== undefined
							? `on a version for ${job.title}, ${job.companyName}`
							: "on a version"}
					{input("instruction") !== undefined && `: ${input("instruction")}`}
				</span>
			</div>
			<a href={`#agentrun/${run.id}`}>Watch the run</a>
		</div>
	);
}

/** One version: its name, who made it, the job, what changed and its state. */
function Row({
	version,
	job,
	hasChildren,
	onChanged,
}: {
	version: CvVersionSummary;
	job: Job | undefined;
	hasChildren: boolean;
	onChanged: (notice: string | null) => void;
}) {
	const [open, setOpen] = useState(false);
	const [merging, setMerging] = useState<"pull" | "into" | null>(null);
	const timer = useRef<number | undefined>(undefined);
	const row = useRef<HTMLElement>(null);
	useEffect(() => () => window.clearTimeout(timer.current), []);

	const hoverIn = () => {
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => setOpen(true), 300);
	};
	const hoverOut = () => {
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => {
			if (row.current?.matches(":hover")) return;
			if (row.current?.contains(document.activeElement)) return;
			setOpen(false);
		}, 400);
	};

	return (
		<>
			<article
				ref={row}
				className={open ? "cvv-row open" : "cvv-row"}
				onMouseEnter={hoverIn}
				onMouseLeave={hoverOut}
				onFocus={() => {
					window.clearTimeout(timer.current);
					setOpen(true);
				}}
				onBlur={() => window.setTimeout(hoverOut, 0)}
				onKeyDown={(event) => {
					if (event.key === "Escape") setOpen(false);
				}}
			>
				<div className="cvv-main">
					<div className="cvv-name">
						<a className="cvv-name-link" href={`#cvversion/${version.id}`}>
							{version.name}
						</a>
						<span
							className={`origin ${version.createdBy === "claude" ? "origin-ai" : "origin-yuri"}`}
						>
							{version.createdBy === "claude" ? "Claude" : "Yuri"}
						</span>
					</div>
					<div className="cvv-job">
						{job === undefined ? (
							<span className="muted">Not for a job</span>
						) : (
							<>
								for{" "}
								<a href={`#submission/${job.id}`}>
									{job.title}, {job.companyName}
								</a>{" "}
								<span className="chip">{job.currentStage}</span>
							</>
						)}
					</div>
					{version.fromVersionName !== null &&
						version.fromRevisionNumber !== null && (
							<div className="muted small">
								made from {version.fromVersionName} r
								{version.fromRevisionNumber}
							</div>
						)}
				</div>
				<div className="cvv-mid">
					<div>{changesLine(version)}</div>
					<div className="muted small">
						{version.itemCount} {version.itemCount === 1 ? "entry" : "entries"}
						{version.archivedCount > 0 && `, ${version.archivedCount} archived`}
						{" · "}
						{version.revisionCount}{" "}
						{version.revisionCount === 1 ? "revision" : "revisions"}, r
						{version.revisionNumber} in use
					</div>
				</div>
				<div className="cvv-chips">
					{hasChildren && <span className="chip">base</span>}
					{version.pending > 0 && (
						<span className="chip accent">
							{version.pending} {version.pending === 1 ? "change" : "changes"}{" "}
							to review
						</span>
					)}
					{version.behindParent !== null && version.behindParent > 0 && (
						<span
							className="chip warn"
							title={`${version.fromVersionName} has ${version.behindParent} ${version.behindParent === 1 ? "change" : "changes"} this version lacks. Pull them from the hover card.`}
						>
							{version.behindParent} behind {version.fromVersionName}
						</span>
					)}
					{version.aheadOfParent !== null && version.aheadOfParent > 0 && (
						<span
							className="chip"
							title={`This version has ${version.aheadOfParent} ${version.aheadOfParent === 1 ? "change" : "changes"} that ${version.fromVersionName} lacks. Merge them into it from the hover card.`}
						>
							{version.aheadOfParent} ahead of {version.fromVersionName}
						</span>
					)}
					{version.sentRevisionNumber !== null && (
						<span className="chip">
							sent, frozen r{version.sentRevisionNumber}
						</span>
					)}
					{version.poolNewer > 0 && (
						<span className="chip warn">
							pool has newer text ({version.poolNewer}{" "}
							{version.poolNewer === 1 ? "entry" : "entries"})
						</span>
					)}
				</div>
				{open && (
					<RowCard
						version={version}
						onChanged={onChanged}
						onMerge={(mode) => {
							setOpen(false);
							setMerging(mode);
						}}
					/>
				)}
			</article>
			{merging !== null && (
				<MergeDialog
					here={{ id: version.id, name: version.name }}
					mode={merging}
					other={
						merging === "pull" && version.fromVersionId !== null
							? {
									id: version.fromVersionId,
									name: version.fromVersionName ?? "its parent",
								}
							: null
					}
					onClose={() => setMerging(null)}
					onMerged={(targetId) => {
						setMerging(null);
						navigate(`#cvversion/${targetId}`);
					}}
				/>
			)}
		</>
	);
}

/** The hover card of a row: the brief, the last revisions, and what can be done. */
function RowCard({
	version,
	onChanged,
	onMerge,
}: {
	version: CvVersionSummary;
	onChanged: (notice: string | null) => void;
	onMerge: (mode: "pull" | "into") => void;
}) {
	const loaded = useLoad(
		useCallback(() => client.cv.getVersion({ id: version.id }), [version.id]),
	);
	const [name, setName] = useState(`${version.name}-fork`);
	const [mode, setMode] = useState<"actions" | "fork" | "delete">("actions");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const detail: CvVersion | null = loaded.data;

	async function run(call: () => Promise<string | null>) {
		setBusy(true);
		setError(null);
		try {
			onChanged(await call());
		} catch (failure) {
			setError(failureOf(failure).message);
		}
		setBusy(false);
	}

	return (
		<section className="cvv-card" aria-label={`${version.name} details`}>
			{detail?.brief ? (
				<>
					<h3>What the job asks for</h3>
					<p className="cvv-brief">{detail.brief}</p>
				</>
			) : (
				<p className="muted small">No brief for this version.</p>
			)}
			<h3>Latest revisions</h3>
			{detail === null ? (
				<p className="muted small">Loading…</p>
			) : (
				<ul className="cvv-revs">
					{[...detail.revisions]
						.reverse()
						.slice(0, 3)
						.map((revision) => (
							<li className="cvv-rev-item" key={revision.id}>
								<b>r{revision.number}</b>
								<span>
									{revision.author === "claude" ? "Claude" : "Yuri"}
									{revision.note ? `: ${revision.note}` : ""}
									{revision.frozen && " (frozen)"}
								</span>
								<span className="muted">{formatDate(revision.createdAt)}</span>
							</li>
						))}
				</ul>
			)}
			{mode === "actions" && (
				<div className="cvv-card-acts">
					<button
						type="button"
						className="primary"
						onClick={() => navigate(`#cvversion/${version.id}`)}
					>
						Open
					</button>
					{version.fromVersionId !== null && (
						<button
							type="button"
							onClick={() =>
								navigate(
									hashOf(`cvversion/${version.id}`, {
										tab: "history",
										revision: version.revisionNumber,
										withVersion: version.fromVersionId,
									}),
								)
							}
						>
							Compare with {version.fromVersionName}
						</button>
					)}
					{version.fromVersionId !== null && (
						<button type="button" onClick={() => onMerge("pull")}>
							Pull from {version.fromVersionName}
						</button>
					)}
					<button type="button" onClick={() => onMerge("into")}>
						Merge into…
					</button>
					<button type="button" onClick={() => setMode("fork")}>
						Fork
					</button>
					<button
						type="button"
						className="reject"
						onClick={() => setMode("delete")}
					>
						Delete
					</button>
				</div>
			)}
			{mode === "fork" && (
				<form
					className="cvv-card-acts"
					onSubmit={(event) => {
						event.preventDefault();
						void run(async () => {
							const made = await client.cv.createVersion({
								name: name.trim(),
								fromVersionId: version.id,
							});
							navigate(`#cvversion/${made.id}`);
							return null;
						});
					}}
				>
					<input
						aria-label="Name of the fork"
						value={name}
						onChange={(event) => setName(event.target.value)}
					/>
					<button
						type="submit"
						className="primary"
						disabled={busy || name.trim() === ""}
					>
						Fork
					</button>
					<button type="button" onClick={() => setMode("actions")}>
						Cancel
					</button>
				</form>
			)}
			{mode === "delete" && (
				<div className="cvv-card-acts">
					<span className="cvv-confirm">
						Delete {version.name} with all {version.revisionCount}{" "}
						{version.revisionCount === 1 ? "revision" : "revisions"}? This
						cannot be undone.
					</span>
					<button
						type="button"
						className="reject"
						disabled={busy}
						onClick={() =>
							void run(async () => {
								await client.cv.deleteVersion({ id: version.id });
								return `Deleted ${version.name}.`;
							})
						}
					>
						Delete
					</button>
					<button type="button" onClick={() => setMode("actions")}>
						Keep
					</button>
				</div>
			)}
			{error !== null && (
				<p className="field-error" role="alert">
					{error}
				</p>
			)}
		</section>
	);
}
