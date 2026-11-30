// Downloads and printing of a page the app rendered (the CV, the cover
// letter): no server, no network.

/** Saves `text` as a file in the browser. */
export function download(name: string, text: string, type: string) {
	const url = URL.createObjectURL(new Blob([text], { type }));
	const link = document.createElement("a");
	link.href = url;
	link.download = name;
	link.click();
	window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Print rules for a page that has none: A4 with margins, and whole lines and bullets across pages. */
const PRINT_RULES =
	"@page { size: A4; margin: 16mm 18mm; } html, body { margin: 0; } li, .entry-head, .c-head, .c-erow { break-inside: avoid; } h2, h3 { break-after: avoid; }";

/**
 * The page as it is printed: titled with `title` (which is what the browser
 * names a saved PDF after), and A4 when the page gives no page size.
 */
function forPrinting(html: string, title: string): string {
	const name = `<title>${title.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</title>`;
	const named = /<title>[\s\S]*?<\/title>/i.test(html)
		? html.replace(/<title>[\s\S]*?<\/title>/i, name)
		: html.replace(/<head>/i, `<head>${name}`);
	return named.includes("@page")
		? named
		: named.replace("</head>", `<style>${PRINT_RULES}</style></head>`);
}

/**
 * Opens the browser's print dialog for `html` alone. The page is printed from
 * a hidden frame of its own, so nothing of the app is on it, and the page's
 * title becomes `title`, which is what the browser names a saved PDF after.
 */
export function printPdf(html: string, title: string) {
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
