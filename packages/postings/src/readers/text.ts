// Turns HTML into plain text. See "Readers" in docs/designs/exporter-v1.md.

// Elements dropped with everything inside them.
const DROPPED =
	/<(script|style|noscript|template|iframe|object|svg|math|head|title|select|button|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const COMMENT = /<!--[\s\S]*?(-->|$)/g;
const CDATA = /<!\[CDATA\[[\s\S]*?(\]\]>|$)/g;
const LINE_BREAK = /<br\b[^>]*>/gi;
const LIST_ITEM = /<li\b[^>]*>/gi;
const BLOCK =
	/<\/?(p|div|section|article|header|footer|main|aside|nav|ul|ol|dl|dt|dd|h[1-6]|table|thead|tbody|tfoot|tr|blockquote|pre|hr|figure|figcaption|address)\b[^>]*>/gi;
const CELL = /<\/?(td|th)\b[^>]*>/gi;
// Any tag, including a bad one cut off at the end of the text, and an
// unclosed dropped element (whose contents go with it).
const TAG = /<\/?[A-Za-z!?][^>]*(>|$)/g;
const UNCLOSED_DROPPED =
	/<(script|style|noscript|template|iframe|object|svg|math|head)\b[\s\S]*$/gi;
const LOOKS_LIKE_TAG = /<\/?[A-Za-z!?]/;

const NAMED: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	ensp: " ",
	emsp: " ",
	thinsp: " ",
	ndash: "–",
	mdash: "—",
	hellip: "…",
	lsquo: "‘",
	rsquo: "’",
	sbquo: "‚",
	ldquo: "“",
	rdquo: "”",
	bdquo: "„",
	bull: "•",
	middot: "·",
	laquo: "«",
	raquo: "»",
	copy: "©",
	reg: "®",
	trade: "™",
	euro: "€",
	pound: "£",
	cent: "¢",
	yen: "¥",
	sect: "§",
	para: "¶",
	deg: "°",
	plusmn: "±",
	times: "×",
	divide: "÷",
	frac12: "½",
	frac14: "¼",
	frac34: "¾",
	iexcl: "¡",
	iquest: "¿",
	ordf: "ª",
	ordm: "º",
	shy: "",
	zwj: "",
	zwnj: "",
	aacute: "á",
	Aacute: "Á",
	agrave: "à",
	Agrave: "À",
	acirc: "â",
	Acirc: "Â",
	atilde: "ã",
	Atilde: "Ã",
	auml: "ä",
	Auml: "Ä",
	aring: "å",
	ccedil: "ç",
	Ccedil: "Ç",
	eacute: "é",
	Eacute: "É",
	egrave: "è",
	Egrave: "È",
	ecirc: "ê",
	Ecirc: "Ê",
	euml: "ë",
	iacute: "í",
	Iacute: "Í",
	igrave: "ì",
	icirc: "î",
	iuml: "ï",
	ntilde: "ñ",
	Ntilde: "Ñ",
	oacute: "ó",
	Oacute: "Ó",
	ograve: "ò",
	ocirc: "ô",
	Ocirc: "Ô",
	otilde: "õ",
	Otilde: "Õ",
	ouml: "ö",
	Ouml: "Ö",
	oslash: "ø",
	uacute: "ú",
	Uacute: "Ú",
	ugrave: "ù",
	ucirc: "û",
	uuml: "ü",
	Uuml: "Ü",
	szlig: "ß",
};

/**
 * Plain text from HTML: scripts, styles and other non-text elements are
 * dropped with their contents, block elements become line breaks, list items
 * start with "- ", every other tag (images included) is removed, and entities
 * are decoded. HTML that was escaped once more (as some feeds send it) is
 * decoded and stripped again, so the result never holds a tag.
 */
export function htmlToText(html: string | null | undefined): string {
	if (!html) return "";
	let text = html;
	// Each round strips tags, then decodes; escaped HTML shows up as tags
	// only after decoding. Three rounds cover double escaping; a final strip
	// guarantees no tag survives.
	for (let round = 0; round < 3; round += 1) {
		text = decodeEntities(stripTags(text));
		if (!LOOKS_LIKE_TAG.test(text)) break;
	}
	if (LOOKS_LIKE_TAG.test(text)) text = stripTags(text);
	return tidy(text);
}

function stripTags(html: string): string {
	return html
		.replace(COMMENT, "")
		.replace(CDATA, "")
		.replace(DROPPED, "")
		.replace(UNCLOSED_DROPPED, "")
		.replace(LINE_BREAK, "\n")
		.replace(LIST_ITEM, "\n- ")
		.replace(BLOCK, "\n")
		.replace(CELL, " ")
		.replace(TAG, "");
}

function decodeEntities(text: string): string {
	return text.replace(
		/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi,
		(entity, body: string) => {
			if (body[0] === "#") {
				const code =
					body[1] === "x" || body[1] === "X"
						? Number.parseInt(body.slice(2), 16)
						: Number.parseInt(body.slice(1), 10);
				return code > 0 &&
					code <= 0x10ffff &&
					!(code >= 0xd800 && code <= 0xdfff)
					? String.fromCodePoint(code)
					: "";
			}
			return NAMED[body] ?? entity;
		},
	);
}

function tidy(text: string): string {
	return text
		.replace(/\r\n?/g, "\n")
		.replace(/[ \t\f\v ]+/g, " ")
		.split("\n")
		.map((line) => line.trim())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}
