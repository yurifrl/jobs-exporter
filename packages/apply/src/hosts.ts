// Which pages the app will point a browser at. The submission's form link is
// text any AI caller can write, so a browser (the Playwright container, or
// Firecrawl Local) is never sent to an address that is not a public name: an
// IP address, `localhost` in any spelling, or a name with no dot (a service of
// the compose network, such as `api`, `postgres` or `temporal`). The same rule
// as `isNonPublicPageHost` in `@exporter/sources` (the access rule applies it
// to the address sent to Firecrawl), copied here because packages do not
// import each other. LinkedIn is refused where it always was, in each driver
// and in the plan.

/** `host` when the address names no public host; null for a public one or for text that is no address. */
export function nonPublicHost(value: string): string | null {
	let hostname: string;
	try {
		hostname = new URL(value).hostname;
	} catch {
		return null;
	}
	const host = hostname.toLowerCase().replace(/\.+$/, "");
	const refused =
		host === "" ||
		host.startsWith("[") ||
		/^[0-9.]+$/.test(host) ||
		host === "localhost" ||
		host.endsWith(".localhost") ||
		!host.includes(".") ||
		host.endsWith(".local") ||
		host.endsWith(".internal");
	return refused ? hostname : null;
}

/** The reason to give when `nonPublicHost` names one. */
export const notPublic = (host: string) =>
	`${host} is not a public address, so the app does not open it`;
