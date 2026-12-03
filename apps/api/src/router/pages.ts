// `pages.read` (L13, ST3): one public web page as markdown through Firecrawl
// Local, for the study update skill. Open to MCP, chat and agents. The
// refusals (LinkedIn, not http or https, not public) are made in
// `@exporter/forms` before any request, and again by the access rule in
// `firecrawlFetch` that `forms.http` goes through.

import { FormReadError, type Http, readPage } from "@exporter/forms";
import { ORPCError } from "@orpc/server";
import type { FormSettings } from "../config.ts";
import { os } from "./base.ts";

export type PagesDeps = {
	/** Firecrawl's address and the HTTP the readers use, as for `submissions.readForm`. */
	forms: { settings: FormSettings; http: Http };
};

export function pagesRouter({ forms }: PagesDeps) {
	return {
		read: os.pages.read.handler(async ({ input }) => {
			const { firecrawlUrl, firecrawlToken } = forms.settings;
			try {
				return await readPage(input.url, {
					http: forms.http,
					firecrawl:
						firecrawlUrl === null
							? null
							: { url: firecrawlUrl, token: firecrawlToken },
				});
			} catch (error) {
				if (error instanceof FormReadError && error.kind === "refused") {
					throw new ORPCError("BAD_REQUEST", {
						message: `Refused "pages.read": ${error.message}`,
						data: { reason: "page_refused" },
					});
				}
				if (error instanceof FormReadError && error.kind === "not_configured") {
					throw new ORPCError("PRECONDITION_FAILED", {
						message: `${error.message} (FIRECRAWL_URL), so no page can be read. Start it with \`task firecrawl\` and set FIRECRAWL_URL`,
						data: { reason: "firecrawl_not_configured" },
					});
				}
				// The page itself is gone or forbidden: skip it, Firecrawl works.
				if (error instanceof FormReadError && error.kind === "page_status") {
					throw new ORPCError("BAD_GATEWAY", {
						message: `Reading the page failed: ${error.message}`,
						data: { reason: "page_status" },
					});
				}
				// Firecrawl down or answering in another shape, or the access rule
				// refusing the call (a FIRECRAWL_URL outside its allowed hosts).
				throw new ORPCError("BAD_GATEWAY", {
					message: `Firecrawl did not read the page: ${error instanceof Error ? error.message : String(error)}. If Firecrawl is not running, start it with \`task firecrawl\``,
					data: { reason: "firecrawl_failed" },
				});
			}
		}),
	};
}
