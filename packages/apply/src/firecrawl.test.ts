import { describe, expect, it } from "vitest";
import type { Http } from "./driver.ts";
import { CANNOT_ACT, createFirecrawlDriver } from "./firecrawl.ts";
import type { Plan } from "./plan.ts";

const PLAN: Plan = {
	url: "https://jobs.example.test/apply",
	steps: [
		{ kind: "fill", selector: "#n", value: "Ada" },
		{ kind: "select", selector: "#c", options: ["Brazil"] },
		{ kind: "choose", selector: "#r" },
		{ kind: "check", selector: "#t", checked: true },
	],
	submitSelector: "#go",
	unmatchedRequired: [],
	unusedFields: [],
	notes: [],
	problems: [],
};

type Call = { url: string; body: Record<string, unknown> };

function fake(answer: unknown, status = 200) {
	const calls: Call[] = [];
	const http: Http = async (input, init) => {
		calls.push({
			url: String(input),
			body: JSON.parse(String(init?.body ?? "{}")),
		});
		return Response.json(answer, { status });
	};
	return { http, calls };
}

const png = (text: string) =>
	`data:image/png;base64,${Buffer.from(text).toString("base64")}`;

function driver(http: Http, actions: boolean, token: string | null = "secret") {
	return createFirecrawlDriver({
		url: "http://127.0.0.1:3002/",
		token,
		http,
		capabilities: async () => ({ actions }),
	});
}

describe("the firecrawl driver", () => {
	it("answers that this Firecrawl cannot click or type, without calling it", async () => {
		const { http, calls } = fake({});
		const result = await driver(http, false).run(
			PLAN,
			{ preview: false, timeoutMs: 1000 },
			{ cvHtml: null, coverLetterHtml: null },
		);
		expect(result).toMatchObject({
			outcome: "failed",
			reason: CANNOT_ACT,
			before: null,
			after: null,
		});
		expect(calls).toEqual([]);
	});

	it("sends one scrape with the actions, the click last, and reads the evidence", async () => {
		const { http, calls } = fake({
			success: true,
			data: {
				markdown: "Thank you for applying",
				rawHtml: "<html><body><p>Thanks</p></body></html>",
				actions: { screenshots: [png("before"), png("after")] },
				metadata: { url: "https://jobs.example.test/thanks" },
			},
		});
		const result = await driver(http, true).run(
			PLAN,
			{ preview: false, timeoutMs: 60000 },
			{ cvHtml: null, coverLetterHtml: null },
		);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url).toBe("http://127.0.0.1:3002/v2/scrape");
		const body = calls[0]?.body as {
			url: string;
			actions: { type: string; selector?: string; text?: string }[];
		};
		expect(body.url).toBe(PLAN.url);
		expect(body.actions.map((a) => a.type)).toEqual([
			"click",
			"write",
			"executeJavascript",
			"click",
			"click",
			"screenshot",
			"click",
			"wait",
			"screenshot",
		]);
		expect(body.actions[6]).toEqual({ type: "click", selector: "#go" });
		expect(result.outcome).toBe("submitted");
		expect(result.finalUrl).toBe("https://jobs.example.test/thanks");
		expect(result.pageText).toBe("Thank you for applying");
		expect(Buffer.from(result.before ?? []).toString()).toBe("before");
		expect(Buffer.from(result.after ?? []).toString()).toBe("after");
	});

	it("a preview does not click the submit button", async () => {
		const { http, calls } = fake({
			success: true,
			data: { actions: { screenshots: [png("before")] } },
		});
		const result = await driver(http, true).run(
			PLAN,
			{ preview: true, timeoutMs: 60000 },
			{ cvHtml: null, coverLetterHtml: null },
		);
		const sent = calls[0]?.body as
			| { actions: { selector?: string }[] }
			| undefined;
		const actions = sent?.actions ?? [];
		expect(actions.some((a) => a.selector === "#go")).toBe(false);
		expect(result.outcome).toBe("previewed");
		expect(Buffer.from(result.before ?? []).toString()).toBe("before");
	});

	it("is failed, not submitted, when the form is still there after the click", async () => {
		const { http } = fake({
			success: true,
			data: {
				rawHtml: '<form><button id="go">Send</button></form>',
				metadata: { url: PLAN.url },
			},
		});
		const result = await driver(http, true).run(
			PLAN,
			{ preview: false, timeoutMs: 1000 },
			{ cvHtml: null, coverLetterHtml: null },
		);
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(/still on the page/);
	});

	it("fails a plan with an upload, saying a file cannot be expressed", async () => {
		const { http, calls } = fake({});
		const result = await driver(http, true).run(
			{
				...PLAN,
				steps: [
					{
						kind: "upload",
						selector: "#cv",
						file: { kind: "cv", name: "cv.pdf" },
					},
				],
			},
			{ preview: false, timeoutMs: 1000 },
			{ cvHtml: "<p>cv</p>", coverLetterHtml: null },
		);
		expect(result.outcome).toBe("failed");
		expect(result.reason).toMatch(/file upload/);
		expect(calls).toEqual([]);
	});

	it("never opens LinkedIn", async () => {
		const { http, calls } = fake({});
		const result = await driver(http, true).run(
			{ ...PLAN, url: "https://www.linkedin.com/jobs/view/1" },
			{ preview: false, timeoutMs: 1000 },
			{ cvHtml: null, coverLetterHtml: null },
		);
		expect(result.outcome).toBe("failed");
		await expect(
			driver(http, true).readPage("https://lnkd.in/abc", { timeoutMs: 1000 }),
		).rejects.toThrow(/LinkedIn/);
		expect(calls).toEqual([]);
	});

	it("never opens an address that is not public, before it calls Firecrawl", async () => {
		const { http, calls } = fake({});
		for (const url of [
			"http://127.0.0.1:4400/api/ping",
			"http://localhost./",
			"http://api:4400/",
			"http://169.254.169.254/latest",
		]) {
			await expect(
				driver(http, true).readPage(url, { timeoutMs: 1000 }),
			).rejects.toThrow(/not a public address/);
			const result = await driver(http, true).run(
				{ ...PLAN, url },
				{ preview: true, timeoutMs: 1000 },
				{ cvHtml: null, coverLetterHtml: null },
			);
			expect(result.outcome).toBe("failed");
			expect(result.reason).toMatch(/not a public address/);
		}
		expect(calls).toEqual([]);
	});

	it("drops a page that ended on LinkedIn or on an address that is not public after a redirect", async () => {
		for (const final of [
			"https://www.linkedin.com/jobs/view/1",
			"https://lnkd.in/x",
			"http://127.0.0.1:4400/",
			"http://api:4400/",
		]) {
			const { http } = fake({
				success: true,
				data: {
					rawHtml: "<form><input name=a></form>",
					metadata: { url: final, sourceURL: "https://x.test/a" },
				},
			});
			await expect(
				driver(http, false).readPage("https://x.test/a", { timeoutMs: 5000 }),
			).rejects.toThrow(/redirect/);
		}
	});

	it("keeps the service's error text when it answers a status that is not ok", async () => {
		const { http } = fake(
			{ success: false, error: "Blocked private address" },
			400,
		);
		await expect(
			driver(http, false).readPage("https://x.test/a", { timeoutMs: 5000 }),
		).rejects.toThrow(/HTTP 400.*Blocked private address/);
	});

	it("reads a page's HTML for the plan", async () => {
		const { http, calls } = fake({
			success: true,
			data: { rawHtml: "<form></form>", metadata: { url: "https://x.test/f" } },
		});
		const page = await driver(http, false).readPage("https://x.test/a", {
			timeoutMs: 5000,
		});
		expect(page).toEqual({
			html: "<form></form>",
			finalUrl: "https://x.test/f",
		});
		expect(calls[0]?.body).toMatchObject({
			url: "https://x.test/a",
			formats: ["rawHtml"],
		});
	});

	it("reports an HTTP error as a failed result", async () => {
		const { http } = fake({ error: "no" }, 500);
		const result = await driver(http, true).run(
			PLAN,
			{ preview: false, timeoutMs: 1000 },
			{ cvHtml: null, coverLetterHtml: null },
		);
		expect(result).toMatchObject({ outcome: "failed" });
		expect(result.reason).toMatch(/HTTP 500/);
	});
});
