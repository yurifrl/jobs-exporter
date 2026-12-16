// The cover letter as one printable page (SM9). The page and the apply driver
// both render this, so the PDF the employer gets is the page the user reviewed.
// See "The letter as a field" in docs/designs/submission-manager-sm9.md.

/**
 * The letter as one HTML document, an A4 page with print margins. A blank
 * line (one with only spaces) separates paragraphs, and a single newline
 * inside one is a line break.
 */
export function renderLetterHtml(text: string): string {
	const escapes: Record<string, string> = {
		"&": "&amp;",
		"<": "&lt;",
		">": "&gt;",
		'"': "&quot;",
		"'": "&#39;",
	};
	const body = text
		.split(/\n[ \t]*\n/)
		.map((paragraph) => paragraph.trim())
		.filter((paragraph) => paragraph !== "")
		.map(
			(paragraph) =>
				`    <p>${paragraph.replace(/[&<>"']/g, (c) => escapes[c] ?? c).replaceAll("\n", "<br>")}</p>`,
		)
		.join("\n");
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Cover letter</title>
<style>
@page { size: A4; margin: 22mm 24mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body {
  margin: 0;
  font-family: Georgia, "Times New Roman", serif;
  font-size: 11.5pt;
  line-height: 1.5;
  color: #111;
}
.letter p { margin: 0 0 0.9em; }
.letter p:last-child { margin-bottom: 0; }
@media screen {
  body { max-width: 210mm; margin: 0 auto; padding: 22mm 24mm; background: #fff; }
}
</style>
</head>
<body>
  <article class="letter">
${body}
  </article>
</body>
</html>
`;
}
