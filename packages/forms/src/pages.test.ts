import { describe, expect, it } from "vitest";
import { PAGE_TEXT_LIMIT, readPage } from "./pages.ts";
import { FormReadError, type Http } from "./reader.ts";

function fake(answer: () => Response) {
	const calls: { url: string; init: RequestInit | undefined }[] = [];
	const http: Http = async (input, init) => {
		calls.push({ url: String(input), init });
		return answer();
	};
	return { calls, http };
}

const firecrawl = { url: "http://127.0.0.1:3002", token: "secret" };
const page = "https://prometheus.io/docs/practices/histograms/";

function ok(data: Record<string, unknown>) {
	return () => Response.json({ success: true, data });
}

async function refusal(promise: Promise<unknown>): Promise<FormReadError> {
	const error = await promise.catch((e: unknown) => e);
	expect(error).toBeInstanceOf(FormReadError);
	return error as FormReadError;
}

describe("readPage", () => {
	it("asks Firecrawl for markdown and returns the text, title and final address", async () => {
		const { calls, http } = fake(
			ok({
				markdown: "\n# Histograms\n\nUse histograms for latency.\n",
				metadata: {
					statusCode: 200,
					title: " Histograms and summaries ",
					url: "https://prometheus.io/docs/practices/histograms",
				},
			}),
		);
		const read = await readPage(page, { http, firecrawl });
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url).toBe("http://127.0.0.1:3002/v2/scrape");
		expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
			url: page,
			formats: ["markdown"],
			waitFor: 3000,
		});
		expect(read).toEqual({
			url: page,
			finalUrl: "https://prometheus.io/docs/practices/histograms",
			title: "Histograms and summaries",
			status: 200,
			text: "# Histograms\n\nUse histograms for latency.",
			truncated: false,
			length: 41,
		});
	});

	it("uses the asked address and a null title when Firecrawl says neither", async () => {
		const { http } = fake(ok({ markdown: "text" }));
		const read = await readPage(page, { http, firecrawl });
		expect(read.finalUrl).toBe(page);
		expect(read.title).toBeNull();
		expect(read.status).toBeNull();
	});

	it("caps the text and says so", async () => {
		const { http } = fake(ok({ markdown: "a".repeat(PAGE_TEXT_LIMIT + 10) }));
		const read = await readPage(page, { http, firecrawl });
		expect(read.text).toHaveLength(PAGE_TEXT_LIMIT);
		expect(read.truncated).toBe(true);
		expect(read.length).toBe(PAGE_TEXT_LIMIT + 10);
		// A cut never splits a surrogate pair.
		const emoji = fake(ok({ markdown: `${"a".repeat(9)}\u{1F600}bbb` }));
		const cut = await readPage(page, { http: emoji.http, firecrawl }, 10);
		expect(cut.text).toBe("a".repeat(9));
	});

	it.each([
		"https://www.linkedin.com/jobs/view/1",
		"https://LINKEDIN.com/in/someone",
		"https://br.linkedin.com./x",
		"https://lnkd.in/abc",
		"https://www.linkedin.com../jobs/view/1",
		"https://lnkd.in.../abc",
		"https://www.linkedin.com.%2e/x",
		"https://example..com/x",
		"http://127.0.0.1:4400/api/ping",
		"http://localhost/",
		"http://[::1]/",
		"http://10.0.0.5/",
		"http://192.168.1.1/",
		"http://169.254.169.254/latest/meta-data",
		"http://postgres:5432/",
		"http://printer.local/",
		"ftp://example.com/file",
		"file:///etc/passwd",
		"javascript:alert(1)",
		"https://user:pw@example.com/",
		"not an address",
	])("refuses %s without any connection", async (link) => {
		const { calls, http } = fake(ok({ markdown: "x" }));
		const error = await refusal(readPage(link, { http, firecrawl }));
		expect(error.kind).toBe("refused");
		expect(calls).toHaveLength(0);
	});

	it("drops a page that redirected to LinkedIn, unread", async () => {
		for (const final of [
			"https://www.linkedin.com/jobs/view/1",
			"https://lnkd.in/x",
		]) {
			const { http } = fake(
				ok({ markdown: "secret", metadata: { statusCode: 200, url: final } }),
			);
			const error = await refusal(readPage(page, { http, firecrawl }));
			expect(error.kind, final).toBe("refused");
			expect(error.message, final).toContain("LinkedIn");
			expect(error.message, final).not.toContain("secret");
		}
	});

	it("drops a page that redirected to a non-public address", async () => {
		const { http } = fake(
			ok({ markdown: "x", metadata: { url: "http://169.254.169.254/latest" } }),
		);
		const error = await refusal(readPage(page, { http, firecrawl }));
		expect(error.kind).toBe("refused");
		expect(error.message).toContain("redirected");
	});

	it("says when Firecrawl is not configured, without a call", async () => {
		const { calls, http } = fake(ok({ markdown: "x" }));
		const error = await refusal(readPage(page, { http, firecrawl: null }));
		expect(error.kind).toBe("not_configured");
		expect(calls).toHaveLength(0);
	});

	it("fails clearly when Firecrawl is down, answers an error, or the page does", async () => {
		const down: Http = async () => {
			throw new TypeError("fetch failed: connect ECONNREFUSED 127.0.0.1:3002");
		};
		await expect(readPage(page, { http: down, firecrawl })).rejects.toThrow(
			"ECONNREFUSED",
		);
		const bad = fake(() => new Response("upstream timed out", { status: 504 }));
		const error = await refusal(readPage(page, { http: bad.http, firecrawl }));
		expect(error.kind).toBe("failed");
		expect(error.message).toMatch(/HTTP 504.*upstream timed out/);
		const none = fake(() =>
			Response.json({ success: false, error: "Blocked" }),
		);
		expect(
			(await refusal(readPage(page, { http: none.http, firecrawl }))).message,
		).toContain("Blocked");
		const missing = fake(ok({ rawHtml: "<p>x</p>" }));
		expect(
			(await refusal(readPage(page, { http: missing.http, firecrawl })))
				.message,
		).toContain("no page");
		const gone = fake(
			ok({ markdown: "Not found", metadata: { statusCode: 404 } }),
		);
		const status = await refusal(
			readPage(page, { http: gone.http, firecrawl }),
		);
		expect(status.kind).toBe("page_status");
		expect(status.message).toContain("HTTP 404");
	});
});
