import { CV_TEMPLATES, type CvTemplate } from "@exporter/contract";
import { useEffect, useRef, useState } from "react";
import { client, failureOf } from "../../client.ts";
import {
	documentName,
	download,
	printPdf,
	saveAs,
} from "../../components/download.ts";
import { PageFrame, ScaledPage } from "../../components/page.tsx";
import { CvError, useCv } from "./CvState.tsx";

/**
 * The rendered CV: the page comes from the API, and lives only here, in a
 * frame of its own (`srcdoc`), so no style of the app reaches it.
 */

/** A page's width in pixels, by template: what the frame is laid out at. */
const PAGE_WIDTH: Record<CvTemplate, number> = { site: 950, classic: 794 };

const TEMPLATE_NAMES: Record<CvTemplate, string> = {
	site: "Site",
	classic: "Classic",
};

/** The CV's HTML in its own template, loaded again after every change. */
function useRendered(): { html: string | null; problem: string | null } {
	const { cv, rev } = useCv();
	const [html, setHtml] = useState<string | null>(null);
	const [problem, setProblem] = useState<string | null>(null);

	// biome-ignore lint/correctness/useExhaustiveDependencies: a new `rev` or template asks for a new render
	useEffect(() => {
		let live = true;
		const timer = window.setTimeout(() => {
			client.cv.html({ id: cv.id }).then(
				(done) => {
					if (live) {
						setHtml(done.text);
						setProblem(null);
					}
				},
				(error: unknown) => {
					if (live) {
						setProblem(failureOf(error).message);
					}
				},
			);
		}, 120);
		return () => {
			live = false;
			window.clearTimeout(timer);
		};
	}, [cv.id, rev, cv.template]);

	return { html, problem };
}

const PDF_HINT_KEY = "cv:pdfhint";

const YAML_TYPE = {
	mime: "text/yaml",
	description: "YAML file",
	extensions: [".yml", ".yaml"],
};

/** The Preview view: template, downloads, and the page. */
export function CvPreview() {
	const { cv, run } = useCv();
	const { html, problem } = useRendered();
	const [withIds, setWithIds] = useState(false);
	// The hint is for the first use: it stays on this visit, and is gone the next.
	const [pdfHint] = useState(() => {
		try {
			return localStorage.getItem(PDF_HINT_KEY) === null;
		} catch {
			return false;
		}
	});

	return (
		<>
			<section className="panel">
				<div className="cvx-pvtools">
					<label className="cvx-inline">
						<span className="muted">Template</span>
						<select
							value={cv.template}
							onChange={(event) =>
								void run("preview", () =>
									client.cv.updateVersion({
										id: cv.id,
										template: event.target.value as CvTemplate,
									}),
								)
							}
						>
							{CV_TEMPLATES.map((name) => (
								<option key={name} value={name}>
									{TEMPLATE_NAMES[name]}
								</option>
							))}
						</select>
					</label>
					<span className="cvx-grow" />
					<label className="check">
						<input
							type="checkbox"
							checked={withIds}
							onChange={(event) => setWithIds(event.target.checked)}
						/>
						Ids in the YAML
					</label>
					<button
						type="button"
						onClick={() =>
							void run(
								"preview",
								async () => {
									const done = await client.cv.html({ id: cv.id });
									download(
										`${documentName("CV")}.html`,
										done.text,
										"text/html",
									);
								},
								{ reload: false },
							)
						}
					>
						Download HTML
					</button>
					<button
						type="button"
						onClick={() =>
							void run(
								"preview",
								// The save window opens first, from the click; the
								// text is fetched once a file is chosen.
								() =>
									saveAs(`${documentName("CV")}.yml`, YAML_TYPE, async () => {
										const done = await client.cv.exportYaml({
											id: cv.id,
											withIds: withIds ? "yes" : "no",
										});
										return done.text;
									}),
								{ reload: false },
							)
						}
					>
						Download YAML
					</button>
					<button
						type="button"
						disabled={html === null}
						onClick={() => {
							if (html !== null) {
								printPdf(html, documentName("CV"));
								try {
									localStorage.setItem(PDF_HINT_KEY, "used");
								} catch {
									// The hint just shows again.
								}
							}
						}}
					>
						Download PDF
					</button>
				</div>
				{pdfHint && (
					<p className="muted small cvx-pdfhint">
						Choose “Save as PDF” in the print dialog.
					</p>
				)}
				<CvExportFile />
				<p className="muted small cvx-readonly">
					Read only. Edit the items in Edit.
				</p>
				<CvError where="preview" />
				{problem !== null && <p className="cvx-error">{problem}</p>}
			</section>
			<div className="page-stage">
				{html === null ? (
					<p className="muted">Rendering the CV…</p>
				) : (
					<PageFrame
						html={html}
						width={PAGE_WIDTH[cv.template]}
						title="The rendered CV"
					/>
				)}
			</div>
		</>
	);
}

/**
 * "Export to file": a file path saved on the CV (`cv.exportToFile`), behind
 * "+". Saving checks the path and writes nothing; "Export" then writes the
 * CV's YAML onto that file, keeping its formatting. Always the site's format:
 * the ids toggle does not apply.
 */
function CvExportFile() {
	const { cv, run, clearFailure } = useCv();
	const saved = cv.exportPath;
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState("");
	const [written, setWritten] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	// The request in flight for the CV shown; null after a switch, so a late
	// reply for another CV changes nothing here.
	const latest = useRef<object | null>(null);

	// biome-ignore lint/correctness/useExhaustiveDependencies: another CV starts afresh
	useEffect(() => {
		latest.current = null;
		setEditing(false);
		setDraft("");
		setWritten(null);
		setBusy(false);
		clearFailure("file");
	}, [cv.id]);

	/** One call of `cv.exportToFile`; `after` runs only if it is still this CV's latest. */
	const send = async (
		input: { path?: string | null; write?: "no" },
		after: (done: { path: string | null; changed: boolean }) => void,
	) => {
		const request = {};
		latest.current = request;
		setWritten(null);
		setBusy(true);
		const done = await run("file", () =>
			client.cv.exportToFile({ id: cv.id, ...input }),
		);
		if (latest.current !== request) {
			// Its failure is another CV's: drop it, unless a newer request owns the line.
			if (!done.ok && latest.current === null) clearFailure("file");
			return;
		}
		latest.current = null;
		setBusy(false);
		if (done.ok) after(done.value);
	};

	const exportNow = () =>
		send({}, (done) =>
			setWritten(
				done.changed
					? `Written to ${done.path}`
					: `No changes: ${done.path} is already up to date`,
			),
		);

	return (
		<div className="cvx-pvtools cvx-filetools">
			{editing ? (
				<>
					<input
						type="text"
						className="cvx-grow"
						aria-label="Path of the YAML file to export to"
						placeholder="/absolute/path/to/cv.yml"
						value={draft}
						spellCheck={false}
						// biome-ignore lint/a11y/noAutofocus: the field opens on a click of "+"
						autoFocus
						onChange={(event) => setDraft(event.target.value)}
					/>
					<button
						type="button"
						disabled={busy || draft.trim() === ""}
						onClick={() =>
							void send({ path: draft.trim(), write: "no" }, () =>
								setEditing(false),
							)
						}
					>
						Save
					</button>
					<button
						type="button"
						disabled={busy}
						onClick={() => {
							clearFailure("file");
							setEditing(false);
						}}
					>
						Cancel
					</button>
				</>
			) : (
				<>
					{saved !== null && (
						<>
							<button
								type="button"
								disabled={busy}
								onClick={() => void exportNow()}
							>
								Export
							</button>
							<span className="muted small">{saved}</span>
							<button
								type="button"
								className="cvx-small"
								aria-label="Remove the saved path"
								title="Remove the saved path"
								disabled={busy}
								onClick={() => void send({ path: null }, () => {})}
							>
								×
							</button>
						</>
					)}
					<button
						type="button"
						className="cvx-small"
						aria-label="Add a file path to export to"
						title="Add a file path to export to"
						disabled={busy}
						onClick={() => {
							setDraft(saved ?? "");
							setWritten(null);
							setEditing(true);
						}}
					>
						+
					</button>
				</>
			)}
			<CvError where="file" />
			{written !== null && <p className="muted small cvx-written">{written}</p>}
		</div>
	);
}

export function CvBeside() {
	const { cv } = useCv();
	const { html, problem } = useRendered();
	const width = PAGE_WIDTH[cv.template];

	return (
		<>
			<div className="panel-head">
				<h2>Preview</h2>
				<span className="muted small">
					{TEMPLATE_NAMES[cv.template]} template
				</span>
			</div>
			{problem !== null && <p className="cvx-error">{problem}</p>}
			{html !== null && (
				<ScaledPage
					className="cvx-mini"
					html={html}
					width={width}
					title="The rendered CV"
				/>
			)}
		</>
	);
}
