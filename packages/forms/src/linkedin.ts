// The `linkedin` reader: never fetches. LinkedIn is not contacted from this
// machine, and its apply page needs a login that Firecrawl Local does not
// have (S7, S23). The user opens the page themself.

import type { FormReader } from "./reader.ts";

/** `linkedin.com`, any subdomain of it, and the `lnkd.in` short links. */
export function isLinkedIn(url: URL): boolean {
	const host = url.hostname.toLowerCase().replace(/\.+$/, "");
	return (
		host === "linkedin.com" ||
		host.endsWith(".linkedin.com") ||
		host === "lnkd.in" ||
		host.endsWith(".lnkd.in")
	);
}

export const linkedinReader: FormReader = {
	name: "linkedin",
	matches: isLinkedIn,
	async read() {
		return {
			reader: "linkedin",
			mode: "link_only",
			fields: [],
			note: "LinkedIn is not read from this machine. Open the page yourself and add the fields by hand, or paste them to the AI.",
		};
	},
};
