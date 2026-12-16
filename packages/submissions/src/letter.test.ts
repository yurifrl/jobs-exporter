import { describe, expect, it } from "vitest";
import { renderLetterHtml } from "./letter.ts";

/** The paragraphs of the rendered page, in order. */
const paragraphs = (html: string) =>
	[...html.matchAll(/<p>(.*?)<\/p>/g)].map((m) => m[1]);

describe("renderLetterHtml", () => {
	it("is one A4 document", () => {
		const html = renderLetterHtml("Dear Acme,");
		expect(html.startsWith("<!doctype html>")).toBe(true);
		expect(html).toContain("@page { size: A4;");
		expect(html).toContain('<article class="letter">');
	});

	it("makes a paragraph of each blank-line-separated block", () => {
		expect(paragraphs(renderLetterHtml("One.\n\n  \nTwo."))).toEqual([
			"One.",
			"Two.",
		]);
	});

	it("keeps a single newline inside a paragraph as a line break", () => {
		expect(paragraphs(renderLetterHtml("Alex\nBrazil"))).toEqual([
			"Alex<br>Brazil",
		]);
	});

	it("escapes every HTML character in the letter", () => {
		expect(paragraphs(renderLetterHtml(`<b>&"'`))).toEqual([
			"&lt;b&gt;&amp;&quot;&#39;",
		]);
	});

	it("renders an empty draft as a page with no paragraphs", () => {
		expect(paragraphs(renderLetterHtml("  \n\n "))).toEqual([]);
	});
});
