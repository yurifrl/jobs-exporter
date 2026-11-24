import { type FormEvent, useCallback, useEffect, useState } from "react";
import { client, failureOf } from "../../client.ts";
import { ErrorNote, useLoad } from "../../components/ui.tsx";
import { navigate } from "../../route.ts";
import { CvImport } from "./CvImport.tsx";
import { CvJob } from "./CvJob.tsx";
import { CvLibrary } from "./CvLibrary.tsx";
import { CvOutline } from "./CvOutline.tsx";
import { CvBeside, CvPreview } from "./CvPreview.tsx";
import { ApprovalNotice } from "./CvReview.tsx";
import { CvContext, type CvState } from "./CvState.tsx";
import { CvSubBar, type CvView, cvHash } from "./CvSubBar.tsx";
import "./cv.css";

const LAST_KEY = "cv:last";
const BESIDE_KEY = "cv:beside";

function remembered(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function remember(key: string, value: string) {
	try {
		localStorage.setItem(key, value);
	} catch {
		// Not remembering is harmless.
	}
}

/**
 * The CV editor: the CVs as tabs, "This CV" and the Library side by side
 * (Edit), or the rendered CV (Preview). `#cv` opens the CV opened last.
 */
export function CvPage({
	id,
	params,
}: {
	id: number | null;
	params: URLSearchParams;
}) {
	const loadVersions = useCallback(() => client.cv.listVersions({}), []);
	const versions = useLoad(loadVersions);
	const reloadVersionsOf = versions.reload;
	const reloadVersions = useCallback(
		() => reloadVersionsOf({ quiet: true }),
		[reloadVersionsOf],
	);
	const view: CvView = params.get("view") === "preview" ? "preview" : "edit";
	const [importing, setImporting] = useState(false);
	/** Counts up after an import, so the editor loads everything again. */
	const [imported, setImported] = useState(0);
	const [beside, setBesideState] = useState(
		() => remembered(BESIDE_KEY) === "yes",
	);
	// In the order they were made, so a tab does not move when its CV is edited.
	const list = [...(versions.data?.versions ?? [])].sort((a, b) => a.id - b.id);

	const lastId = Number(remembered(LAST_KEY));
	const active =
		id ??
		(list.some((version) => version.id === lastId) ? lastId : list[0]?.id) ??
		null;

	useEffect(() => {
		if (active !== null && list.some((version) => version.id === active)) {
			remember(LAST_KEY, String(active));
		}
	}, [active, list]);

	function setBeside(on: boolean) {
		setBesideState(on);
		remember(BESIDE_KEY, on ? "yes" : "no");
	}

	const activeName =
		list.find((version) => version.id === active)?.name ?? null;

	return (
		<>
			{versions.failure !== null && (
				<ErrorNote failure={versions.failure} what="Could not load the CVs" />
			)}
			{versions.data === null && versions.loading && (
				<p className="muted">Loading the CVs…</p>
			)}
			{versions.data !== null && active === null && (
				<NoCv
					onImport={() => setImporting(true)}
					onCreated={(created) => {
						versions.reload({ quiet: true });
						navigate(cvHash(created, "edit"));
					}}
				/>
			)}
			{versions.data !== null && active !== null && (
				<CvEditor
					key={`${active}:${imported}`}
					id={active}
					versions={list}
					reloadVersions={reloadVersions}
					view={view}
					beside={beside}
					onBeside={setBeside}
					onImport={() => setImporting(true)}
				/>
			)}
			<CvImport
				open={importing}
				onClose={() => setImporting(false)}
				activeId={active !== null && activeName !== null ? active : null}
				activeName={activeName}
				onImported={(result, target) => {
					versions.reload({ quiet: true });
					setImported((count) => count + 1);
					if (target === "newVersion" && result.version !== null) {
						navigate(cvHash(result.version.id, "edit"));
					}
				}}
			/>
		</>
	);
}

/** The page with no CV yet: make an empty one, or import a file. */
function NoCv({
	onImport,
	onCreated,
}: {
	onImport: () => void;
	onCreated: (id: number) => void;
}) {
	const [name, setName] = useState("");
	const [problem, setProblem] = useState<string | null>(null);

	async function create(event: FormEvent) {
		event.preventDefault();
		try {
			const made = await client.cv.createVersion({ name: name.trim() });
			onCreated(made.id);
		} catch (error) {
			setProblem(failureOf(error).message);
		}
	}

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>CV</h2>
			</div>
			<p className="muted">
				There is no CV yet. Import one from a YAML file, or start an empty one
				and add items to it.
			</p>
			<form
				className="cvx-subbar-form"
				onSubmit={(event) => void create(event)}
			>
				<input
					type="text"
					aria-label="Name of the CV"
					placeholder="Name of the CV"
					value={name}
					spellCheck={false}
					onChange={(event) => setName(event.target.value)}
				/>
				<button type="submit" className="primary" disabled={name.trim() === ""}>
					Start an empty CV
				</button>
				<button type="button" onClick={onImport}>
					Import YAML
				</button>
			</form>
			{problem !== null && (
				<p className="cvx-error" role="alert">
					{problem}
				</p>
			)}
		</section>
	);
}

/** One open CV: loads it and the library, and gives the pieces what they share. */
function CvEditor({
	id,
	versions,
	reloadVersions,
	view,
	beside,
	onBeside,
	onImport,
}: {
	id: number;
	versions: CvState["versions"];
	reloadVersions: () => void;
	view: CvView;
	beside: boolean;
	onBeside: (on: boolean) => void;
	onImport: () => void;
}) {
	const loadCv = useCallback(() => client.cv.getVersion({ id }), [id]);
	const loadLibrary = useCallback(
		() => client.cv.listItems({ notInVersionId: id }),
		[id],
	);
	const cvLoad = useLoad(loadCv);
	const libraryLoad = useLoad(loadLibrary);
	const reloadCv = cvLoad.reload;
	const reloadLibrary = libraryLoad.reload;

	const [rev, setRev] = useState(0);
	const [failures, setFailures] = useState<Record<string, string>>({});
	const [focusRequest, requestFocus] = useState<number | null>(null);
	const [flashId, flash] = useState<number | null>(null);

	const reload = useCallback(() => {
		reloadCv({ quiet: true });
		reloadLibrary({ quiet: true });
		reloadVersions();
		setRev((count) => count + 1);
	}, [reloadCv, reloadLibrary, reloadVersions]);

	const clearFailure = useCallback((where: string) => {
		setFailures((was) => {
			if (!(where in was)) {
				return was;
			}
			const { [where]: _gone, ...rest } = was;
			return rest;
		});
	}, []);

	const fail = useCallback((where: string, message: string) => {
		setFailures((was) => ({ ...was, [where]: message }));
	}, []);

	const run = useCallback<CvState["run"]>(
		async (where, call, options) => {
			clearFailure(where);
			try {
				const value = await call();
				if (options?.reload !== false) {
					reload();
				}
				return { ok: true, value };
			} catch (error) {
				setFailures((was) => ({
					...was,
					[where]: failureOf(error).message.replace(
						/^Input validation failed: /,
						"",
					),
				}));
				return { ok: false };
			}
		},
		[clearFailure, reload],
	);

	if (cvLoad.data === null || libraryLoad.data === null) {
		const failure = cvLoad.failure ?? libraryLoad.failure;
		return failure !== null ? (
			<>
				<ErrorNote failure={failure} what="Could not load this CV" />
				<p>
					<a href="#cv">Back to the CVs</a>
				</p>
			</>
		) : (
			<p className="muted">Loading the CV…</p>
		);
	}

	const state: CvState = {
		cv: cvLoad.data,
		versions,
		library: libraryLoad.data.items,
		rev,
		failures,
		run,
		clearFailure,
		fail,
		focusRequest,
		requestFocus,
		flashId,
		flash,
		reload,
	};

	return (
		<CvContext.Provider value={state}>
			<CvSubBar view={view} beside={beside} onBeside={onBeside} />
			<ApprovalNotice />
			<CvJob />
			{view === "preview" ? (
				<CvPreview />
			) : (
				<div className="cvx-grid">
					<div>
						<h2 className="cvx-coltitle">This CV</h2>
						<CvOutline />
					</div>
					<aside className={`panel cvx-sidecol ${beside ? "beside" : ""}`}>
						{beside ? <CvBeside /> : <CvLibrary onImport={onImport} />}
					</aside>
				</div>
			)}
		</CvContext.Provider>
	);
}
