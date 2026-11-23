import type { CvVersionItemInput } from "@exporter/contract";
import {
	type FormEvent,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { client, failureOf } from "../../client.ts";
import {
	CopyButton,
	ErrorNote,
	LoadGate,
	useLoad,
} from "../../components/ui.tsx";
import { hashOf, intParam, navigate } from "../../route.ts";
import { BringInDialog } from "./BringInDialog.tsx";
import { CvImport } from "./CvImport.tsx";
import {
	CvSheet,
	entriesOfVersion,
	type FieldPatch,
	type SectionPatch,
	type SheetEntry,
} from "./CvSheet.tsx";
import { type EntryActions, EntryCard } from "./EntryCard.tsx";
import { describeCounts, HistoryPanel } from "./HistoryPanel.tsx";
import { MergeDialog } from "./MergeDialog.tsx";
import { ReviewPanel } from "./ReviewPanel.tsx";

const sentence = (error: unknown) => failureOf(error).message;

type Tab = "review" | "history";

/**
 * One CV version (`#cvversion/<id>`): the CV as a page with the changes Claude
 * made marked in place, a bar of actions, and a side panel with the Review
 * and History tabs. Every write goes to the server and the version is read
 * again after it.
 */
export function CvVersion({
	id,
	params,
}: {
	id: number | null;
	params: URLSearchParams;
}) {
	const [bringing, setBringing] = useState(false);
	const [hideArchived, setHideArchived] = useState(false);
	const tab: Tab = params.get("tab") === "history" ? "history" : "review";
	const shownRevision = intParam(params, "revision") ?? null;
	const withRevision = intParam(params, "with") ?? null;
	const withVersion = intParam(params, "withVersion") ?? null;
	const comparing = tab === "history" && shownRevision !== null;
	// The address carries the state: `?tab=history&revision=4&with=3`.
	const showReview = useRef(() => {});
	const go = (patch: Record<string, string | number | null>) =>
		navigate(
			hashOf(`cvversion/${id}`, {
				...Object.fromEntries(params.entries()),
				...patch,
			}),
		);
	showReview.current = () => {
		if (tab !== "review") setTab("review");
	};
	const setTab = (next: Tab) =>
		go({
			tab: next === "review" ? null : next,
			revision: null,
			with: null,
			withVersion: null,
		});
	const [flash, setFlash] = useState<{ id: string; n: number } | null>(null);
	const [message, setMessage] = useState("");
	const [barError, setBarError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [yaml, setYaml] = useState<string | null>(null);
	const [renaming, setRenaming] = useState<string | null>(null);
	const [moreOpen, setMoreOpen] = useState(false);
	const [importing, setImporting] = useState(false);
	const [merging, setMerging] = useState<"pull" | "into" | null>(null);
	const messageBox = useRef<HTMLTextAreaElement | null>(null);
	const page = useRef<HTMLDivElement>(null);
	const barRef = useRef<HTMLDivElement>(null);

	// The More menu closes on a click outside it.
	useEffect(() => {
		if (!moreOpen) return;
		const close = (event: MouseEvent) => {
			if (!(event.target as Element).closest(".cvp-more")) setMoreOpen(false);
		};
		document.addEventListener("mousedown", close);
		return () => document.removeEventListener("mousedown", close);
	}, [moreOpen]);

	// The side panel sticks under the bar, whose height changes when it wraps.
	useLayoutEffect(() => {
		const bar = barRef.current;
		const root = page.current;
		if (!bar || !root) return;
		const measure = () =>
			root.style.setProperty("--cvp-bar", `${bar.offsetHeight}px`);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(bar);
		return () => observer.disconnect();
	}, []);

	const versionId = id ?? 0;
	const loadVersion = useCallback(
		() =>
			client.cv.getVersion({
				id: versionId,
			}),
		[versionId],
	);
	const loaded = useLoad(loadVersion);
	const pool = useLoad(
		useCallback(() => client.cv.listItems({ archived: "all" }), []),
	);
	const agents = useLoad(useCallback(() => client.agents.list({}), []));
	const version = loaded.data;
	const submissionId = version?.submissionId ?? null;
	const job = useLoad(
		useCallback(
			() =>
				submissionId === null
					? Promise.resolve(null)
					: client.submissions.get({ id: submissionId }),
			[submissionId],
		),
	);

	// What the sheet shows when it is not the newest revision: a comparison, or
	// one old revision on its own.
	const loadView = useCallback(async () => {
		if (!comparing || shownRevision === null) return null;
		if (withRevision !== null || withVersion !== null) {
			return {
				comparison: await client.cv.compare({
					id: versionId,
					revision: shownRevision,
					...(withRevision === null ? {} : { withRevision }),
					...(withVersion === null ? {} : { withVersionId: withVersion }),
				}),
				old: null,
			};
		}
		return {
			comparison: null,
			old: await client.cv.getVersion({
				id: versionId,
				revision: shownRevision,
			}),
		};
	}, [comparing, shownRevision, withRevision, withVersion, versionId]);
	const view = useLoad(loadView);

	const reloadVersion = loaded.reload;
	const reloadView = view.reload;
	const reloadPool = pool.reload;
	const reloadAll = useCallback(() => {
		reloadVersion({ quiet: true });
		reloadPool({ quiet: true });
		reloadView({ quiet: true });
	}, [reloadVersion, reloadPool, reloadView]);

	// A write: the sentence when it is refused, else null, and the version is
	// read again.
	const write = useCallback(
		async (call: () => Promise<unknown>): Promise<string | null> => {
			try {
				await call();
				reloadAll();
				return null;
			} catch (error) {
				return sentence(error);
			}
		},
		[reloadAll],
	);

	const notes = useMemo(
		() => new Map((pool.data?.items ?? []).map((item) => [item.id, item.note])),
		[pool.data],
	);
	// Pool entries the newest revision lacks: the chip offers to bring them in.
	const poolMissing = useMemo(() => {
		if (version === null || pool.data === null) return 0;
		const have = new Set(
			version.items.flatMap((item) =>
				item.itemId === null ? [] : [item.itemId],
			),
		);
		return pool.data.items.filter((item) => !have.has(item.id)).length;
	}, [version, pool.data]);
	const comparison = comparing ? (view.data?.comparison ?? null) : null;
	const oldVersion = comparing ? (view.data?.old ?? null) : null;
	const entries = useMemo(() => {
		if (comparison !== null) {
			return entriesOfVersion({ items: comparison.entries }, notes);
		}
		if (oldVersion !== null) return entriesOfVersion(oldVersion, notes);
		return version === null ? [] : entriesOfVersion(version, notes);
	}, [version, comparison, oldVersion, notes]);
	// The titles and cut-off of the revision on the sheet.
	const shown =
		comparison?.shown.revision ?? oldVersion?.revision ?? version?.revision;
	const waitingForView = comparing && view.data === null;
	const pending = useMemo(
		() =>
			(version === null ? [] : entriesOfVersion(version, notes)).filter(
				(entry) => entry.pending,
			),
		[version, notes],
	);
	const changed = useMemo(
		() => entries.filter((entry) => comparing && entry.change !== null),
		[entries, comparing],
	);
	// Claude wrote the newest revision: it cannot be attached until Yuri
	// approves it, even when nothing is marked.
	const unapproved = version?.revision.author === "claude";

	const actions = useMemo<EntryActions>(() => {
		if (comparing) {
			const refuse = () =>
				Promise.resolve("Read only: go back to the current revision to edit.");
			return {
				mode: "compare",
				readOnlyNote: comparison
					? `Read only: this is a view of r${comparison.shown.revision.number} compared with ${comparison.other.versionId === versionId ? "" : `${comparison.other.versionName} `}r${comparison.other.revision.number}. Go back to the current revision to edit.`
					: "Read only: this is an old revision. Go back to the current revision to edit.",
				poolItems: [],
				save: refuse,
				rename: refuse,
			};
		}
		return {
			mode: "version",
			poolItems: pool.data?.items ?? [],
			save: (entry, patch: FieldPatch) =>
				write(() =>
					client.cv.setVersionItems({
						id: versionId,
						items: [{ id: entry.slug, ...patch } as CvVersionItemInput],
					}),
				),
			rename: (entry, slug) =>
				write(() =>
					entry.poolId === null
						? client.cv.setVersionItems({
								id: versionId,
								items: [{ id: entry.slug, slug }],
							})
						: client.cv.setItems({ items: [{ id: entry.poolId, slug }] }),
				),
			accept: (entry) =>
				write(() =>
					client.cv.review({
						id: versionId,
						decisions: [{ entry: entry.slug, decision: "accept" }],
					}),
				),
			reject: (entry) =>
				write(() =>
					client.cv.review({
						id: versionId,
						decisions: [{ entry: entry.slug, decision: "reject" }],
					}),
				),
			revert: (entry) =>
				write(() =>
					client.cv.setVersionItems({
						id: versionId,
						items: [
							{
								id: entry.slug,
								...Object.fromEntries(
									entry.overridden.map((field) => [field, null]),
								),
							} as CvVersionItemInput,
						],
					}),
				),
			remove: (entry) =>
				write(() =>
					client.cv.removeVersionItem({ id: versionId, itemId: entry.slug }),
				),
			swap: async (entry, poolId) => {
				const added = await write(() =>
					client.cv.setVersionItems({
						id: versionId,
						items: [
							{
								itemId: poolId,
								position: entry.position,
								archived: entry.archived,
							},
						],
					}),
				);
				if (added !== null) return added;
				const removed = await write(() =>
					client.cv.removeVersionItem({ id: versionId, itemId: entry.slug }),
				);
				return removed === null
					? null
					: `The other entry was added, but this one could not be removed: ${removed}`;
			},
			markRead: (entry) =>
				entry.poolId === null
					? Promise.resolve(null)
					: write(() =>
							client.cv.setItems({
								items: [{ id: entry.poolId ?? 0, reviewed: true }],
							}),
						),
			// Archive or show the entry in this CV (the pool's own flag is on its page).
			archive: (entry, archived) =>
				write(() =>
					client.cv.setVersionItems({
						id: versionId,
						items: [{ id: entry.slug, archived }],
					}),
				),
			ask: (entry) => {
				setMessage(`Rewrite ${entry.slug}: `);
				showReview.current();
				window.setTimeout(() => messageBox.current?.focus(), 0);
			},
		};
	}, [pool.data, versionId, write, comparing, comparison]);

	const renderCard = useCallback(
		(entry: SheetEntry, close: () => void) => (
			<EntryCard entry={entry} actions={actions} close={close} />
		),
		[actions],
	);

	if (id === null) {
		return <p className="empty">No CV version in this address.</p>;
	}

	// The bar's buttons -------------------------------------------------------

	async function bar(call: () => Promise<string | null | undefined>) {
		setBarError(null);
		setNotice(null);
		try {
			const text = await call();
			if (text) setNotice(text);
			reloadAll();
		} catch (error) {
			setBarError(sentence(error));
		}
	}

	async function openHtml() {
		setBarError(null);
		try {
			const { text } = await client.cv.html({ id: versionId });
			const url = URL.createObjectURL(new Blob([text], { type: "text/html" }));
			window.open(url, "_blank", "noopener");
		} catch (error) {
			setBarError(sentence(error));
		}
	}

	async function exportYaml() {
		if (yaml !== null) {
			setYaml(null);
			return;
		}
		setBarError(null);
		try {
			setYaml((await client.cv.exportYaml({ id: versionId })).text);
		} catch (error) {
			setBarError(sentence(error));
		}
	}

	function submitRename(event: FormEvent) {
		event.preventDefault();
		const name = (renaming ?? "").trim();
		if (name === "" || name === version?.name) {
			setRenaming(null);
			return;
		}
		void bar(async () => {
			await client.cv.updateVersion({ id: versionId, name });
			setRenaming(null);
			return null;
		});
	}

	// Sections and the brief: written to the newest revision by Yuri.
	const onSections = (patch: SectionPatch) =>
		write(() => client.cv.updateVersion({ id: versionId, ...patch }));
	const onBrief = (text: string) =>
		write(() =>
			client.cv.updateVersion({
				id: versionId,
				brief: text.trim() === "" ? null : text,
			}),
		);
	async function restore() {
		if (shownRevision === null) return;
		setBarError(null);
		try {
			await client.cv.restoreRevision({
				id: versionId,
				revision: shownRevision,
			});
			setNotice(`Made a new revision from r${shownRevision}.`);
			go({ revision: null, with: null, withVersion: null, tab: null });
			reloadAll();
		} catch (error) {
			setBarError(sentence(error));
		}
	}
	const viewedFrozen = shown?.frozen === true && comparing;

	return (
		<div className="cvp cvp-version" ref={page}>
			<div className="cvp-bar" ref={barRef}>
				<a href="#cv" className="cvp-crumb">
					CV versions
				</a>
				<span className="cvp-crumb">/</span>
				{version !== null &&
					(renaming === null ? (
						<button
							type="button"
							className="cvp-name"
							title="Click to rename"
							onClick={() => setRenaming(version.name)}
						>
							{version.name}
						</button>
					) : (
						<form onSubmit={submitRename}>
							<input
								className="cvp-name-input"
								aria-label="Version name"
								// biome-ignore lint/a11y/noAutofocus: opened by a click on the name
								autoFocus
								value={renaming}
								onChange={(event) => setRenaming(event.target.value)}
								onBlur={() => setRenaming(null)}
								onKeyDown={(event) => {
									if (event.key === "Escape") setRenaming(null);
								}}
							/>
						</form>
					))}
				{version !== null && (
					<>
						{version.fromVersionName !== null &&
							version.fromRevisionNumber !== null && (
								<span className="cvp-from">
									made from{" "}
									<a href={`#cvversion/${version.fromVersionId}`}>
										<b>{version.fromVersionName}</b>
									</a>{" "}
									r{version.fromRevisionNumber}
								</span>
							)}
						<span
							className={`origin ${version.createdBy === "claude" ? "origin-ai" : "origin-yuri"}`}
						>
							{version.createdBy === "claude" ? "Claude" : "Yuri"}
						</span>
						{job.data !== null && (
							<a
								className="chip job"
								href={`#submission/${job.data.id}`}
								title={`${job.data.title}, ${job.data.companyName}`}
							>
								for: {job.data.title}, {job.data.companyName}
							</a>
						)}
						<span className="chip" title="The newest revision, the one in use">
							r{version.revision.number} in use
							{version.revision.frozen && " · frozen"}
						</span>
						<span
							className={
								pending.length > 0 || unapproved
									? "cvp-count"
									: "cvp-count done"
							}
						>
							{pending.length === 0
								? unapproved
									? "not approved yet"
									: "no changes to review"
								: `${pending.length} ${pending.length === 1 ? "change" : "changes"} to review`}
						</span>
					</>
				)}
				<span className="cvp-spacer" />
				<button
					type="button"
					disabled={comparing}
					onClick={() => setHideArchived(!hideArchived)}
				>
					{hideArchived ? "Show archived" : "Hide archived"}
				</button>
				{poolMissing > 0 && !comparing && (
					<button
						type="button"
						className="chip"
						title="Pool entries this version does not have. Bring them in archived: the CV it generates does not change."
						onClick={() => setBringing(true)}
					>
						{poolMissing} pool {poolMissing === 1 ? "entry" : "entries"} not in
						this CV
					</button>
				)}
				<button
					type="button"
					className="primary"
					disabled={pending.length === 0 && !unapproved}
					onClick={() =>
						void bar(async () => {
							await client.cv.review({ id: versionId, all: "accept" });
							return pending.length === 0
								? "Approved: this revision is yours now."
								: "Accepted every change.";
						})
					}
				>
					{pending.length === 0 && unapproved ? "Approve" : "Accept all"}
				</button>
				<span className="cvp-more">
					<button
						type="button"
						aria-haspopup="menu"
						aria-expanded={moreOpen}
						onClick={() => setMoreOpen(!moreOpen)}
						onKeyDown={(event) => {
							if (event.key === "Escape") setMoreOpen(false);
						}}
					>
						More
					</button>
					{moreOpen && (
						<span className="cvp-menu" role="menu">
							<button
								type="button"
								role="menuitem"
								onClick={() => {
									setMoreOpen(false);
									void bar(async () => {
										const out = await client.cv.refreshVersion({
											id: versionId,
										});
										return `Updated from the pool: ${out.refreshed} ${out.refreshed === 1 ? "entry" : "entries"} took the pool's text${out.changedUnderOverride.length > 0 ? `, ${out.changedUnderOverride.length} kept your edit over a new pool text` : ""}.`;
									});
								}}
							>
								Update from pool
							</button>
							{version?.fromVersionId != null && (
								<button
									type="button"
									role="menuitem"
									onClick={() => {
										setMoreOpen(false);
										setMerging("pull");
									}}
								>
									Pull from {version.fromVersionName}
								</button>
							)}
							<button
								type="button"
								role="menuitem"
								onClick={() => {
									setMoreOpen(false);
									setMerging("into");
								}}
							>
								Merge into…
							</button>
							<button
								type="button"
								role="menuitem"
								onClick={() => {
									setMoreOpen(false);
									void openHtml();
								}}
							>
								Open HTML
							</button>
							<button
								type="button"
								role="menuitem"
								onClick={() => {
									setMoreOpen(false);
									void exportYaml();
								}}
							>
								{yaml === null ? "Export YAML" : "Close YAML"}
							</button>
							<button
								type="button"
								role="menuitem"
								onClick={() => {
									setMoreOpen(false);
									setImporting(true);
								}}
							>
								Import YAML into this version
							</button>
						</span>
					)}
				</span>
			</div>

			{bringing && version && (
				<BringInDialog
					versionId={versionId}
					versionName={version.name}
					count={poolMissing}
					onClose={() => setBringing(false)}
					onDone={(added) => {
						setBringing(false);
						setNotice(
							`Brought in ${added} pool ${added === 1 ? "entry" : "entries"}, archived. The CV does not change.`,
						);
						reloadAll();
					}}
				/>
			)}
			{merging !== null && version && (
				<MergeDialog
					here={{ id: versionId, name: version.name }}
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
						if (targetId === versionId) {
							// The same page: its Review tab, with the merged entries in it.
							setNotice(
								"Merged. Each change waits below for you to accept or reject.",
							);
							go({ tab: null, revision: null, with: null, withVersion: null });
							reloadAll();
						} else {
							navigate(`#cvversion/${targetId}`);
						}
					}}
				/>
			)}
			{importing && version && (
				<CvImport
					into={{ id: versionId, name: version.name }}
					onClose={() => setImporting(false)}
					onImported={reloadAll}
				/>
			)}
			{barError !== null && (
				<p className="cvp-strip error" role="alert">
					{barError}
				</p>
			)}
			{notice !== null && <p className="cvp-strip">{notice}</p>}
			{comparing && (
				<div className="cvp-strip compare" role="status">
					<span>
						Showing <b>r{shownRevision}</b>
						{comparison !== null && (
							<>
								{" "}
								compared with{" "}
								<b>
									{comparison.other.versionId === versionId
										? ""
										: `${comparison.other.versionName} `}
									r{comparison.other.revision.number}
								</b>{" "}
								({describeCounts(comparison.counts)})
							</>
						)}
						. Read only.
					</span>
					<span className="cvp-strip-acts">
						<button
							type="button"
							onClick={() =>
								go({ revision: null, with: null, withVersion: null })
							}
						>
							Back to current
						</button>
						<button
							type="button"
							className="primary"
							onClick={() => void restore()}
						>
							{viewedFrozen
								? "Copy to a new revision"
								: "Restore as a new revision"}
						</button>
					</span>
				</div>
			)}
			{!comparing && unapproved && pending.length === 0 && (
				<p className="cvp-strip" role="status">
					Claude wrote this revision. Approve it to use it: a version Claude
					wrote cannot be attached to a submission until you do.
				</p>
			)}
			{!comparing && version?.revision.frozen && (
				<p className="cvp-strip">
					This revision is frozen: it was sent. An edit makes a new revision.
				</p>
			)}
			{yaml !== null && (
				<div className="cvp-yaml">
					<CopyButton text={yaml} />
					<textarea readOnly rows={12} value={yaml} aria-label="YAML" />
				</div>
			)}

			<div className="cvp-body">
				<div className="cvp-center">
					<LoadGate loaded={loaded} what="the CV version">
						{() =>
							waitingForView || shown === undefined ? (
								<p className="muted">Loading the revision…</p>
							) : (
								<CvSheet
									entries={entries}
									skillsTitle={shown.skillsTitle}
									experienceTitle={shown.experienceTitle}
									projectsTitle={shown.projectsTitle}
									skillsMinWeight={shown.skillsMinWeight}
									hideArchived={hideArchived}
									readOnly={comparing}
									onSections={onSections}
									onSave={actions.save}
									renderCard={renderCard}
									flash={flash}
									pinSlug={params.get("demo")}
								/>
							)
						}
					</LoadGate>
					{view.failure !== null && comparing && (
						<ErrorNote
							failure={view.failure}
							what="Could not load that revision"
						/>
					)}
				</div>
				<aside className="cvp-side" aria-label="Review and history">
					<div className="cvp-tabs" role="tablist">
						{(["review", "history"] as const).map((name) => (
							<button
								key={name}
								type="button"
								role="tab"
								aria-selected={tab === name}
								className={tab === name ? "active" : undefined}
								onClick={() => setTab(name)}
							>
								{name === "review" ? "Review" : "History"}
								{name === "review" && pending.length > 0 && (
									<span className="cvp-tab-count">{pending.length}</span>
								)}
								{name === "history" && version !== null && (
									<span className="cvp-tab-count">
										{version.revisions.length}
									</span>
								)}
							</button>
						))}
					</div>
					{loaded.failure !== null && version === null && (
						<ErrorNote failure={loaded.failure} />
					)}
					{version !== null && tab === "review" && (
						<ReviewPanel
							version={version}
							pending={pending}
							job={job.data}
							agentsEnabled={
								agents.data !== null
									? agents.data.enabled
									: agents.failure !== null
										? false
										: null
							}
							message={message}
							onMessage={setMessage}
							messageBox={messageBox}
							onFlash={(entry) =>
								setFlash((current) => ({
									id: entry.id,
									n: (current?.n ?? 0) + 1,
								}))
							}
							onDecide={(entry, decision) =>
								decision === "accept"
									? (actions.accept?.(entry) ?? Promise.resolve(null))
									: (actions.reject?.(entry) ?? Promise.resolve(null))
							}
							onChanged={reloadAll}
							onBrief={onBrief}
						/>
					)}
					{version !== null && tab === "history" && (
						<HistoryPanel
							version={version}
							state={{
								revision: shownRevision,
								withRevision,
								withVersion,
							}}
							changed={changed}
							onCompare={(next) =>
								go({
									tab: "history",
									revision: next.revision,
									with: next.withRevision,
									withVersion: next.withVersion,
								})
							}
							onFlash={(entry) =>
								setFlash((current) => ({
									id: entry.id,
									n: (current?.n ?? 0) + 1,
								}))
							}
						/>
					)}
				</aside>
			</div>
		</div>
	);
}
