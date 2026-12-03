// `pages.read` (L13, ST3) with a fake network under the real access rule
// (`formsHttp` → `firecrawlFetch`): nothing here connects to Firecrawl or any
// site, and no LinkedIn address reaches even the fake.

import { describe, expect, test } from "bun:test";
import type { StartedBy } from "@exporter/contract";
import { call, ORPCError } from "@orpc/server";
import { createApp } from "../app.ts";
import type { FormSettings } from "../config.ts";
import { formsHttp } from "../forms.ts";
import { allowedHosts } from "../origin.ts";
import { testDeps } from "../test-deps.ts";
import { pagesRouter } from "./pages.ts";

const as = (startedBy: StartedBy) => ({ context: { startedBy } });

const FIRECRAWL: FormSettings = {
	firecrawlUrl: "http://127.0.0.1:3002",
	firecrawlToken: "secret",
};

function network(answer: () => Response) {
	const requests: { url: string; body: unknown }[] = [];
	const fetch = async (input: string | URL | Request, init?: RequestInit) => {
		requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
		return answer();
	};
	return { requests, fetch };
}

function router(settings: FormSettings, answer: () => Response) {
	const net = network(answer);
	return {
		read: pagesRouter({
			forms: { settings, http: formsHttp(settings, net.fetch) },
		}).read,
		requests: net.requests,
	};
}

async function failure(promise: Promise<unknown>) {
	const error = await promise.then(
		() => undefined,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ORPCError);
	return error as ORPCError<string, { reason?: string } | undefined>;
}

const DOCS = "https://kubernetes.io/docs/concepts/workloads/pods/";

describe("pages.read", () => {
	test("returns the page as markdown through Firecrawl, for every caller", async () => {
		for (const startedBy of ["mcp", "chat", "agent", "page", "cli"] as const) {
			const { read, requests } = router(FIRECRAWL, () =>
				Response.json({
					success: true,
					data: {
						markdown: "# Pods\n\nA Pod is the smallest deployable unit.",
						metadata: { statusCode: 200, title: "Pods", url: DOCS },
					},
				}),
			);
			const page = await call(read, { url: DOCS }, as(startedBy));
			expect(page).toEqual({
				url: DOCS,
				finalUrl: DOCS,
				title: "Pods",
				status: 200,
				text: "# Pods\n\nA Pod is the smallest deployable unit.",
				truncated: false,
				length: 46,
			});
			expect(requests).toEqual([
				{
					url: "http://127.0.0.1:3002/v2/scrape",
					body: { url: DOCS, formats: ["markdown"], waitFor: 3000 },
				},
			]);
		}
	});

	test("caps the text at 60,000 characters", async () => {
		const { read } = router(FIRECRAWL, () =>
			Response.json({ success: true, data: { markdown: "x".repeat(70_000) } }),
		);
		const page = await call(read, { url: DOCS }, as("mcp"));
		expect(page.text).toHaveLength(60_000);
		expect(page.truncated).toBe(true);
		expect(page.length).toBe(70_000);
	});

	test.each([
		"https://www.linkedin.com/jobs/view/123",
		"https://linkedin.com/in/x",
		"https://lnkd.in/abc",
		"http://127.0.0.1:4400/api/ping",
		"http://localhost:3002/v2/scrape",
		"http://10.0.0.1/",
		"http://[::1]/",
		"http://api:4400/",
		"file:///etc/passwd",
		"ftp://example.com/",
	])("refuses %s with BAD_REQUEST and no request", async (url) => {
		const { read, requests } = router(FIRECRAWL, () => Response.json({}));
		const error = await failure(call(read, { url }, as("mcp")));
		expect(error.code).toBe("BAD_REQUEST");
		expect(error.data?.reason).toBe("page_refused");
		expect(requests).toHaveLength(0);
	});

	test("drops a page that Firecrawl followed to LinkedIn", async () => {
		const { read } = router(FIRECRAWL, () =>
			Response.json({
				success: true,
				data: {
					markdown: "profile",
					metadata: { url: "https://www.linkedin.com/company/acme" },
				},
			}),
		);
		const error = await failure(call(read, { url: DOCS }, as("mcp")));
		expect(error.code).toBe("BAD_REQUEST");
		expect(error.message).toContain("LinkedIn");
	});

	test("says Firecrawl is not configured, with no request", async () => {
		const { read, requests } = router(
			{ firecrawlUrl: null, firecrawlToken: null },
			() => Response.json({}),
		);
		const error = await failure(call(read, { url: DOCS }, as("mcp")));
		expect(error.code).toBe("PRECONDITION_FAILED");
		expect(error.message).toContain("FIRECRAWL_URL");
		expect(error.message).toContain("task firecrawl");
		expect(requests).toHaveLength(0);
	});

	test("a page that answers an error status is page_status, not a Firecrawl failure", async () => {
		const { read } = router(FIRECRAWL, () =>
			Response.json({
				success: true,
				data: { markdown: "Forbidden", metadata: { statusCode: 403 } },
			}),
		);
		const error = await failure(call(read, { url: DOCS }, as("mcp")));
		expect(error.code).toBe("BAD_GATEWAY");
		expect(error.data?.reason).toBe("page_status");
		expect(error.message).toContain("HTTP 403");
		expect(error.message).not.toContain("task firecrawl");
	});

	test("says Firecrawl is not running when it does not answer", async () => {
		const read = pagesRouter({
			forms: {
				settings: FIRECRAWL,
				http: formsHttp(FIRECRAWL, async () => {
					throw new TypeError(
						"Unable to connect. Is the computer able to access the url?",
					);
				}),
			},
		}).read;
		const error = await failure(call(read, { url: DOCS }, as("mcp")));
		expect(error.code).toBe("BAD_GATEWAY");
		expect(error.data?.reason).toBe("firecrawl_failed");
		expect(error.message).toContain("Unable to connect");
		expect(error.message).toContain("task firecrawl");
	});

	test("a Firecrawl setting outside its allowed hosts is refused by the access rule", async () => {
		const elsewhere: FormSettings = {
			firecrawlUrl: "https://firecrawl.example.com",
			firecrawlToken: null,
		};
		const { read, requests } = router(elsewhere, () => Response.json({}));
		const error = await failure(call(read, { url: DOCS }, as("mcp")));
		expect(error.code).toBe("BAD_GATEWAY");
		expect(requests).toHaveLength(0);
	});

	test("over HTTP as POST /api/pages/read, for an agent", async () => {
		const net = network(() =>
			Response.json({ success: true, data: { markdown: "# Pods" } }),
		);
		const app = createApp({
			...testDeps(async () => ({ reply: "pong" as const, worker: "test" }), {
				forms: { settings: FIRECRAWL, http: formsHttp(FIRECRAWL, net.fetch) },
			}),
			allowedHosts: allowedHosts(4400),
		});
		const response = await app.fetch(
			new Request("http://localhost:4400/api/pages/read", {
				method: "POST",
				headers: {
					host: "localhost:4400",
					"content-type": "application/json",
					"x-exporter-started-by": "agent",
				},
				body: JSON.stringify({ url: DOCS }),
			}),
		);
		expect(response.status).toBe(200);
		expect(((await response.json()) as { text: string }).text).toBe("# Pods");
	});
});
