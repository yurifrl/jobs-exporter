// The HTTP the form readers use (SM4). The `forms` package makes no
// connection itself; this hands it the two functions the access rule allows
// (`packages/sources/src/http.ts`): `firecrawlFetch` for Firecrawl Local and
// `feedFetch` for the Greenhouse job API. Each refuses every other host, and
// neither ever reaches LinkedIn.

import type { Http } from "@exporter/forms";
import { type FetchLike, feedFetch, firecrawlFetch } from "@exporter/sources";
import type { FormSettings } from "./config.ts";

/**
 * A request to Firecrawl's own address goes through `firecrawlFetch`, any
 * other through `feedFetch`. `fetch` replaces the network in tests.
 */
export function formsHttp(settings: FormSettings, fetch?: FetchLike): Http {
	const firecrawlOrigin =
		settings.firecrawlUrl === null
			? null
			: new URL(settings.firecrawlUrl).origin;
	return (input, init) => {
		const target = new URL(input);
		return target.origin === firecrawlOrigin
			? firecrawlFetch(target, init, { fetch })
			: feedFetch(target, init, { fetch });
	};
}
