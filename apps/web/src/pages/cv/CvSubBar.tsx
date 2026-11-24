import type { CvVersionSummary } from "@exporter/contract";
import { type FormEvent, useCallback, useState } from "react";
import { client } from "../../client.ts";
import { ErrorNote, useLoad } from "../../components/ui.tsx";
import { hashOf, navigate } from "../../route.ts";
import { CvMenu } from "./CvMenu.tsx";
import { CvError, useCv } from "./CvState.tsx";

/** Pills shown before the rest go into a select. */
const MAX_PILLS = 8;

export type CvView = "edit" | "preview" | "library";

/** The place of a CV in the URL. */
export function cvHash(id: number, view: CvView): string {
	return view === "library"
		? `#cv/${id}/library`
		: hashOf(`cv/${id}`, { view: view === "preview" ? "preview" : null });
}

/**
 * The CVs as pills, then, set apart by a divider, the Library. `activeId` is
 * the open CV, or null on the Library page.
 */
export function CvTabs({
	versions,
	activeId,
	view,
	libraryCount,
}: {
	versions: CvVersionSummary[];
	activeId: number;
	view: CvView;
	/** How many items the library of this CV has. */
	libraryCount: number;
}) {
	const listed = versions.slice(0, MAX_PILLS);
	if (!listed.some((version) => version.id === activeId)) {
		const active = versions.find((version) => version.id === activeId);
		if (active) {
			listed.splice(MAX_PILLS - 1, 1, active);
		}
	}
	const rest = versions.filter(
		(version) => !listed.some((shown) => shown.id === version.id),
	);
	return (
		<>
			<nav className="cvx-pills" aria-label="CVs">
				{listed.map((version) => (
					<button
						key={version.id}
						type="button"
						className={`cvx-pill ${version.id === activeId ? "active" : ""}`}
						aria-current={version.id === activeId ? "page" : undefined}
						title={
							version.needsApproval
								? "Claude changed this CV and it waits for approval"
								: undefined
						}
						onClick={() => navigate(cvHash(version.id, view))}
					>
						{version.name}
						{version.needsApproval && <span className="cvx-dot" />}
					</button>
				))}
				{rest.length > 0 && (
					<select
						aria-label="More CVs"
						value=""
						onChange={(event) =>
							navigate(cvHash(Number(event.target.value), view))
						}
					>
						<option value="">More CVs ({rest.length})</option>
						{rest.map((version) => (
							<option key={version.id} value={version.id}>
								{version.name}
							</option>
						))}
					</select>
				)}
			</nav>
			<span className="cvx-divider" aria-hidden="true" />
			<a
				href={cvHash(activeId, "library")}
				className={`cvx-libtab ${view === "library" ? "active" : ""}`}
				aria-current={view === "library" ? "page" : undefined}
				title="The items this CV does not pick"
			>
				Library <span className="cvx-count">{libraryCount}</span>
			</a>
		</>
	);
}

type Mode = "fork" | "rename" | "link" | "delete" | null;

/**
 * The bar under the tabs: the CVs as pills, Fork, where this one came from,
 * a small menu (rename, link to a submission, delete), and on the right the
 * preview-beside switch and Edit / Preview.
 */
export function CvSubBar({
	view,
	beside,
	onBeside,
}: {
	view: CvView;
	beside: boolean;
	onBeside: (on: boolean) => void;
}) {
	const { cv, versions, run, reload, library } = useCv();
	const [mode, setMode] = useState<Mode>(null);
	const [name, setName] = useState("");

	function open(next: Mode) {
		setMode(next);
		setName(next === "rename" ? cv.name : "");
	}

	async function fork(event: FormEvent) {
		event.preventDefault();
		const done = await run(
			"bar",
			() =>
				client.cv.createVersion({
					name: name.trim(),
					fromVersionId: cv.id,
					// A fork of a CV made for a job is for the same job.
					...(cv.submissionId !== null && { submissionId: cv.submissionId }),
				}),
			{ reload: false },
		);
		if (done.ok) {
			setMode(null);
			reload();
			navigate(cvHash(done.value.id, view));
		}
	}

	async function rename(event: FormEvent) {
		event.preventDefault();
		const done = await run("bar", () =>
			client.cv.updateVersion({ id: cv.id, name: name.trim() }),
		);
		if (done.ok) {
			setMode(null);
		}
	}

	async function remove() {
		const done = await run(
			"bar",
			() => client.cv.deleteVersion({ id: cv.id }),
			{
				reload: false,
			},
		);
		if (done.ok) {
			try {
				if (localStorage.getItem("cv:last") === String(cv.id)) {
					localStorage.removeItem("cv:last");
				}
			} catch {
				// Nothing to forget if the store is blocked.
			}
			reload();
			navigate("#cv");
		}
	}

	return (
		<section className="panel cvx-subbar">
			<div className="cvx-subbar-row">
				<div className="cvx-subbar-left">
					<CvTabs
						versions={versions}
						activeId={cv.id}
						view={view}
						libraryCount={library.length}
					/>
					<button
						type="button"
						title="Make a copy of this CV to change"
						onClick={() => open(mode === "fork" ? null : "fork")}
					>
						Fork
					</button>
					{cv.fromVersionName !== null && (
						<span className="muted small">
							forked from{" "}
							{cv.fromVersionId !== null ? (
								<a href={cvHash(cv.fromVersionId, view)}>
									{cv.fromVersionName}
								</a>
							) : (
								cv.fromVersionName
							)}
						</span>
					)}
					<CvMenu label={`More for ${cv.name}`}>
						{(close) => (
							<>
								<button
									type="button"
									role="menuitem"
									onClick={() => {
										close();
										open("rename");
									}}
								>
									Rename
								</button>
								<button
									type="button"
									role="menuitem"
									onClick={() => {
										close();
										open("link");
									}}
								>
									Link to a submission
								</button>
								<button
									type="button"
									role="menuitem"
									onClick={() => {
										close();
										open("delete");
									}}
								>
									Delete
								</button>
							</>
						)}
					</CvMenu>
				</div>
				<div className="cvx-subbar-right">
					{view === "edit" && (
						<label className="check">
							<input
								type="checkbox"
								checked={beside}
								onChange={(event) => onBeside(event.target.checked)}
							/>
							Show preview beside
						</label>
					)}
					<span className="cvx-seg">
						{(["edit", "preview"] as const).map((name) => (
							<button
								key={name}
								type="button"
								className={view === name ? "active" : ""}
								aria-pressed={view === name}
								onClick={() => navigate(cvHash(cv.id, name))}
							>
								{name === "edit" ? "Edit" : "Preview"}
							</button>
						))}
					</span>
				</div>
			</div>

			{mode === "fork" && (
				<form
					className="cvx-subbar-form"
					onSubmit={(event) => void fork(event)}
				>
					<input
						type="text"
						aria-label="Name for the fork"
						placeholder={`Name for the fork of ${cv.name}`}
						value={name}
						spellCheck={false}
						// biome-ignore lint/a11y/noAutofocus: the Fork click asked for the box
						autoFocus
						onChange={(event) => setName(event.target.value)}
						onKeyDown={(event) => event.key === "Escape" && setMode(null)}
					/>
					<button
						type="submit"
						className="primary"
						disabled={name.trim() === ""}
					>
						Fork
					</button>
					<button type="button" onClick={() => setMode(null)}>
						Cancel
					</button>
					<span className="muted small">
						The fork picks the same items; the items themselves are shared.
					</span>
				</form>
			)}
			{mode === "rename" && (
				<form
					className="cvx-subbar-form"
					onSubmit={(event) => void rename(event)}
				>
					<input
						type="text"
						aria-label="New name"
						value={name}
						spellCheck={false}
						// biome-ignore lint/a11y/noAutofocus: the menu entry asked for the box
						autoFocus
						onChange={(event) => setName(event.target.value)}
						onKeyDown={(event) => event.key === "Escape" && setMode(null)}
					/>
					<button
						type="submit"
						className="primary"
						disabled={name.trim() === ""}
					>
						Rename
					</button>
					<button type="button" onClick={() => setMode(null)}>
						Cancel
					</button>
				</form>
			)}
			{mode === "link" && <LinkForm onClose={() => setMode(null)} />}
			{mode === "delete" && (
				<div className="cvx-subbar-form cvx-confirm">
					<span>
						Delete the CV "{cv.name}"? Its items stay in the library, and what
						was sent with a submission stays as it was sent. This cannot be
						undone.
					</span>
					<button
						type="button"
						className="danger"
						onClick={() => void remove()}
					>
						Delete the CV
					</button>
					<button type="button" onClick={() => setMode(null)}>
						Cancel
					</button>
				</div>
			)}
			<CvError where="bar" />
		</section>
	);
}

/** Picks the submission this CV is for. */
function LinkForm({ onClose }: { onClose: () => void }) {
	const { cv, run } = useCv();
	const load = useCallback(() => client.submissions.list({ limit: 200 }), []);
	const submissions = useLoad(load);
	const [chosen, setChosen] = useState(
		cv.submissionId === null ? "" : String(cv.submissionId),
	);

	async function link(id: number | null) {
		const done = await run("bar", () =>
			client.cv.updateVersion({ id: cv.id, submissionId: id }),
		);
		if (done.ok) {
			onClose();
		}
	}

	return (
		<div className="cvx-subbar-form">
			{submissions.failure !== null && (
				<ErrorNote
					failure={submissions.failure}
					what="Could not load the submissions"
				/>
			)}
			<select
				aria-label="Submission"
				value={chosen}
				onChange={(event) => setChosen(event.target.value)}
			>
				<option value="">Choose a submission</option>
				{submissions.data?.submissions.map((submission) => (
					<option key={submission.id} value={submission.id}>
						{submission.title}, {submission.companyName} (
						{submission.currentStage})
					</option>
				))}
			</select>
			<button
				type="button"
				className="primary"
				disabled={chosen === ""}
				onClick={() => void link(Number(chosen))}
			>
				Link
			</button>
			{cv.submissionId !== null && (
				<button type="button" onClick={() => void link(null)}>
					Unlink
				</button>
			)}
			<button type="button" onClick={onClose}>
				Cancel
			</button>
		</div>
	);
}
