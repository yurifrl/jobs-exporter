// A small RSS 2.0 item reader for We Work Remotely's feeds. No dependency.
//
// It reads only what the plugin uses: each `<item>`'s direct child elements as
// text (CDATA kept as written, the five XML entities and numeric references
// decoded) and the attributes of empty elements such as
// `<media:content url="..."/>`. It never expands a DOCTYPE or a custom entity
// (they are ignored, so there is no entity expansion attack), runs no code,
// and fetches nothing. Nested elements inside an item are kept as their raw
// inner text. A malformed item yields what could be read.

const ITEM = /<item\b[^>]*>([\s\S]*?)<\/item\s*>/gi;
const CHILD =
	/<([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(?:\/>|>([\s\S]*?)<\/\1\s*>)/g;
const ATTRIBUTE = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const CDATA = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
const XML_ENTITY = /&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi;
const COMMENT = /<!--[\s\S]*?-->/g;

const NAMED: Record<string, string> = {
	lt: "<",
	gt: ">",
	amp: "&",
	quot: '"',
	apos: "'",
};

/** One item: child element name to text; `name@attribute` for attributes. */
export type RssItem = Record<string, string>;

/** Decodes the XML entities once; other `&name;` stay as written. */
export function decodeXml(text: string): string {
	return text.replace(XML_ENTITY, (entity, body: string) => {
		if (body[0] !== "#") return NAMED[body.toLowerCase()] ?? entity;
		const code =
			body[1] === "x" || body[1] === "X"
				? Number.parseInt(body.slice(2), 16)
				: Number.parseInt(body.slice(1), 10);
		return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
			? String.fromCodePoint(code)
			: "";
	});
}

/** An element's text: CDATA sections as written, the rest decoded. */
function elementText(inner: string): string {
	let out = "";
	let last = 0;
	for (const match of inner.matchAll(CDATA)) {
		out += decodeXml(inner.slice(last, match.index));
		out += match[1] ?? "";
		last = match.index + match[0].length;
	}
	out += decodeXml(inner.slice(last));
	return out.trim();
}

/** Every `<item>` of an RSS document, in document order. */
export function parseRssItems(xml: string): RssItem[] {
	const items: RssItem[] = [];
	for (const itemMatch of xml.matchAll(ITEM)) {
		const body = (itemMatch[1] ?? "").replace(COMMENT, "");
		const item: RssItem = {};
		for (const child of body.matchAll(CHILD)) {
			const name = child[1] ?? "";
			const attributes = child[2] ?? "";
			const inner = child[3];
			if (inner !== undefined && !(name in item)) {
				item[name] = elementText(inner);
			}
			for (const attribute of attributes.matchAll(ATTRIBUTE)) {
				const key = `${name}@${attribute[1]}`;
				if (!(key in item)) {
					item[key] = decodeXml(attribute[2] ?? attribute[3] ?? "");
				}
			}
		}
		items.push(item);
	}
	return items;
}
