import { CV_TEMPLATES, type CvTemplate } from "@exporter/contract";
import { useEffect, useRef, useState } from "react";
import { client, failureOf } from "../../client.ts";
import { CvError, useCv } from "./CvState.tsx";

/**
 * The rendered CV. It lives only here, in a frame of its own (`srcdoc`), so
 * no style of the app reaches it and none of its style leaks out. The frame
 * allows no scripts.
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

/** The rendered page in an isolated frame, as tall as its content. */
function CvFrame({
	html,
	width,
	onHeight,
}: {
	html: string;
	width: number;
	onHeight?: (height: number) => void;
}) {
	const frame = useRef<HTMLIFrameElement>(null);
	const [height, setHeight] = useState(1123);

	function measure() {
		const doc = frame.current?.contentDocument;
		if (doc?.documentElement) {
			const next = Math.max(
				doc.documentElement.scrollHeight,
				doc.body?.scrollHeight ?? 0,
			);
			setHeight(next);
			onHeight?.(next);
		}
	}

	return (
		<iframe
			ref={frame}
			title="The rendered CV"
			className="cvx-frame"
			srcDoc={html}
			sandbox="allow-same-origin"
			style={{ width, height }}
			onLoad={measure}
		/>
	);
}

function download(name: string, text: string, type: string) {
	const url = URL.createObjectURL(new Blob([text], { type }));
	const link = document.createElement("a");
	link.href = url;
	link.download = name;
	link.click();
	window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Print rules for a template that has none: A4 with margins, and whole lines and bullets across pages. */
const PRINT_RULES =
	"@page { size: A4; margin: 16mm 18mm; } html, body { margin: 0; } li, .entry-head, .c-head, .c-erow { break-inside: avoid; } h2, h3 { break-after: avoid; }";

const escapeHtml = (text: string) =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The CV's page as it is printed: titled with the CV's name, and A4 when the template gives no page size. */
function forPrinting(html: string, title: string): string {
	const withTitle = html.replace(
		/<title>[\s\S]*?<\/title>/i,
		`<title>${escapeHtml(title)}</title>`,
	);
	return html.includes("@page")
		? withTitle
		: withTitle.replace(
				"</head>",
				`<style id="cvx-print">${PRINT_RULES}</style></head>`,
			);
}

/**
 * Opens the browser's print dialog for the CV alone: no server, no network.
 * The CV is printed from a hidden frame of its own, so nothing of the app is
 * on the page, and the page's title is the CV's name, which is what the
 * browser names a saved PDF after.
 */
function printPdf(html: string, title: string) {
	const frame = document.createElement("iframe");
	frame.setAttribute("aria-hidden", "true");
	frame.setAttribute("sandbox", "allow-same-origin allow-modals");
	frame.style.cssText =
		"position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
	const appTitle = document.title;
	let done = false;
	const cleanup = () => {
		if (done) {
			return;
		}
		done = true;
		document.title = appTitle;
		frame.remove();
	};
	frame.onload = () => {
		const win = frame.contentWindow;
		if (win === null) {
			cleanup();
			return;
		}
		// Chrome names the file after the page that asked, Firefox after the frame.
		document.title = title;
		win.addEventListener("afterprint", cleanup);
		win.focus();
		win.print();
		// Chrome's print() returns when the dialog closes; the others do not wait.
		window.setTimeout(cleanup, 120_000);
		if (navigator.userAgent.includes("Chrome")) {
			cleanup();
		}
	};
	frame.srcdoc = forPrinting(html, title);
	document.body.append(frame);
}

const PDF_HINT_KEY = "cv:pdfhint";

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
	const file = cv.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "cv";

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
									download(`${file}.html`, done.text, "text/html");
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
								async () => {
									const done = await client.cv.exportYaml({
										id: cv.id,
										withIds: withIds ? "yes" : "no",
									});
									download(`${file}.yml`, done.text, "text/yaml");
								},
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
								printPdf(html, cv.name);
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
				<p className="muted small cvx-readonly">
					Read only. Edit the items in Edit.
				</p>
				<CvError where="preview" />
				{problem !== null && <p className="cvx-error">{problem}</p>}
			</section>
			<div className="cvx-stage">
				{html === null ? (
					<p className="muted">Rendering the CV…</p>
				) : (
					<CvFrame html={html} width={PAGE_WIDTH[cv.template]} />
				)}
			</div>
		</>
	);
}

/** "Show preview beside": the page scaled to the column, refreshed after each change. */
export function CvBeside() {
	const { cv } = useCv();
	const { html, problem } = useRendered();
	const box = useRef<HTMLDivElement>(null);
	const [available, setAvailable] = useState(372);
	const [height, setHeight] = useState(1123);

	useEffect(() => {
		const element = box.current;
		if (!element) {
			return;
		}
		const watch = new ResizeObserver(() =>
			setAvailable(element.clientWidth - 24),
		);
		watch.observe(element);
		setAvailable(element.clientWidth - 24);
		return () => watch.disconnect();
	}, []);

	const width = PAGE_WIDTH[cv.template];
	const scale = Math.min(1, Math.max(0.1, available / width));

	return (
		<>
			<div className="panel-head">
				<h2>Preview</h2>
				<span className="muted small">
					{TEMPLATE_NAMES[cv.template]} template
				</span>
			</div>
			{problem !== null && <p className="cvx-error">{problem}</p>}
			<div className="cvx-mini" ref={box}>
				{html !== null && (
					<div style={{ width: width * scale, height: height * scale }}>
						<div
							style={{
								width,
								transform: `scale(${scale})`,
								transformOrigin: "top left",
							}}
						>
							<CvFrame html={html} width={width} onHeight={setHeight} />
						</div>
					</div>
				)}
			</div>
		</>
	);
}
