import { describe, expect, it } from "vitest";
import {
	AccessRefusedError,
	FEED_USER_AGENT,
	type FetchLike,
	FOSDEM_USER_AGENT,
	feedFetch,
	firecrawlFetch,
	fosdemFetch,
	isLinkedInHost,
	MAX_FEED_BYTES,
	MAX_VTT_BYTES,
	providerFetch,
} from "./http.ts";

function recorder(response: () => Response = () => new Response("ok")) {
	const calls: { url: string; init: RequestInit | undefined }[] = [];
	const fake: FetchLike = async (input, init) => {
		calls.push({ url: String(input), init });
		return response();
	};
	return { calls, fake };
}

describe("providerFetch", () => {
	it("sends to a provider host through the injected function", async () => {
		const { calls, fake } = recorder();
		const response = await providerFetch(
			"https://api.brightdata.com/datasets/v3/progress/s_1",
			{ method: "GET" },
			{ fetch: fake },
		);
		expect(await response.text()).toBe("ok");
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url).toBe(
			"https://api.brightdata.com/datasets/v3/progress/s_1",
		);
		expect(calls[0]?.init?.method).toBe("GET");
		expect(calls[0]?.init?.redirect).toBe("manual");
	});

	it.each([
		"https://www.linkedin.com/jobs/view/1",
		"https://linkedin.com/jobs/search",
		"https://lnkd.in/abc",
		"https://boards-api.greenhouse.io/v1/boards/acme/jobs",
		"https://job-boards.greenhouse.io/acme/jobs/1",
		"https://jobs.lever.co/acme",
		"https://jobs.ashbyhq.com/acme",
		"https://www.indeed.com/jobs",
		"https://himalayas.app/jobs/api",
		"https://remoteok.com/api",
		"https://brightdata.com/",
	])("refuses %s", async (target) => {
		const { calls, fake } = recorder();
		await expect(providerFetch(target, {}, { fetch: fake })).rejects.toThrow(
			AccessRefusedError,
		);
		expect(calls).toHaveLength(0);
	});

	it.each([
		"https://api.brightdata.com.evil.test/datasets/v3/trigger",
		"https://evil.test/api.brightdata.com",
		"https://xapi.brightdata.com/",
		"https://sub.api.brightdata.com/",
		"https://api.brightdata.com.:443/",
		"https://api.brightdata.com@evil.test/",
		"https://user:secret@api.brightdata.com/",
		"https://api.brightdata.com:8443/",
		"http://api.brightdata.com/datasets/v3/trigger",
		"not an address",
	])("refuses the look-alike %s", async (target) => {
		const { calls, fake } = recorder();
		await expect(providerFetch(target, {}, { fetch: fake })).rejects.toThrow(
			AccessRefusedError,
		);
		expect(calls).toHaveLength(0);
	});

	it("does not follow a redirect", async () => {
		const { fake } = recorder(
			() =>
				new Response(null, {
					status: 302,
					headers: { location: "https://www.linkedin.com/jobs" },
				}),
		);
		await expect(
			providerFetch("https://api.brightdata.com/x", {}, { fetch: fake }),
		).rejects.toThrow(/redirect/);
	});
});

const LINKEDIN = [
	"https://www.linkedin.com/jobs/view/1",
	"https://linkedin.com/jobs/search",
	"https://de.linkedin.com/jobs",
	"https://WWW.LinkedIn.com/jobs",
	"https://www.linkedin.com./jobs",
	"https://www.linkedin.com../jobs",
	"https://lnkd.in.../abc",
	"https://lnkd.in/abc",
];

describe("isLinkedInHost", () => {
	it("knows LinkedIn's hosts and nothing else", () => {
		for (const host of [
			"linkedin.com",
			"www.linkedin.com",
			"de.linkedin.com",
			"LINKEDIN.COM",
			"linkedin.com.",
			"lnkd.in",
		]) {
			expect(isLinkedInHost(host), host).toBe(true);
		}
		for (const host of [
			"notlinkedin.com",
			"linkedin.com.evil.test",
			"himalayas.app",
			"api.brightdata.com",
		]) {
			expect(isLinkedInHost(host), host).toBe(false);
		}
	});
});

describe("feedFetch", () => {
	it("sends a GET to a listed feed with a generic User-Agent", async () => {
		const { calls, fake } = recorder();
		const response = await feedFetch(
			"https://himalayas.app/jobs/api/search?sort=recent&page=1",
			{ headers: { accept: "application/json", "user-agent": "Yuri" } },
			{ fetch: fake },
		);
		expect(await response.text()).toBe("ok");
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url).toBe(
			"https://himalayas.app/jobs/api/search?sort=recent&page=1",
		);
		const init = calls[0]?.init;
		expect(init?.method).toBe("GET");
		expect(init?.redirect).toBe("manual");
		expect(init?.signal).toBeInstanceOf(AbortSignal);
		const headers = new Headers(init?.headers);
		expect(headers.get("accept")).toBe("application/json");
		expect(headers.get("user-agent")).toBe(FEED_USER_AGENT);
	});

	it.each([
		...LINKEDIN,
		"https://api.brightdata.com/datasets/v3/trigger",
		// The job pages are not the APIs: only the API hosts are listed.
		"https://job-boards.greenhouse.io/acme/jobs/1",
		"https://jobs.lever.co/acme",
		"https://jobs.ashbyhq.com/acme",
		"https://himalayas.app.evil.test/jobs/api",
		"https://sub.himalayas.app/jobs/api",
		"http://himalayas.app/jobs/api",
		"https://himalayas.app:8443/jobs/api",
		"https://user:secret@himalayas.app/jobs/api",
		"https://himalayas.app@evil.test/",
		"not an address",
	])("refuses %s", async (target) => {
		const { calls, fake } = recorder();
		await expect(feedFetch(target, {}, { fetch: fake })).rejects.toThrow(
			AccessRefusedError,
		);
		expect(calls).toHaveLength(0);
	});

	it.each(LINKEDIN)("names LinkedIn when it refuses %s", async (target) => {
		const { calls, fake } = recorder();
		await expect(feedFetch(target, {}, { fetch: fake })).rejects.toThrow(
			/LinkedIn/,
		);
		expect(calls).toHaveLength(0);
	});

	it.each(["POST", "put", "DELETE", "HEAD"])(
		"refuses the method %s",
		async (method) => {
			const { calls, fake } = recorder();
			await expect(
				feedFetch(
					"https://himalayas.app/jobs/api",
					{ method },
					{ fetch: fake },
				),
			).rejects.toThrow(/only GET/);
			expect(calls).toHaveLength(0);
		},
	);

	it("refuses a body", async () => {
		const { calls, fake } = recorder();
		await expect(
			feedFetch(
				"https://himalayas.app/jobs/api",
				{ body: "x" },
				{ fetch: fake },
			),
		).rejects.toThrow(AccessRefusedError);
		expect(calls).toHaveLength(0);
	});

	it.each(["https://www.linkedin.com/jobs", "https://remotive.com/elsewhere"])(
		"does not follow a redirect to %s",
		async (location) => {
			const { calls, fake } = recorder(
				() => new Response(null, { status: 301, headers: { location } }),
			);
			await expect(
				feedFetch("https://remotive.com/api/remote-jobs", {}, { fetch: fake }),
			).rejects.toThrow(/redirect/);
			expect(calls).toHaveLength(1);
		},
	);

	it("refuses an answer over the size cap", async () => {
		const chunk = new Uint8Array(1024 * 1024);
		let sent = 0;
		const { fake } = recorder(
			() =>
				new Response(
					new ReadableStream<Uint8Array>({
						pull(controller) {
							sent += chunk.byteLength;
							if (sent > MAX_FEED_BYTES + chunk.byteLength) controller.close();
							else controller.enqueue(chunk);
						},
					}),
				),
		);
		await expect(
			feedFetch("https://jobicy.com/api/v2/remote-jobs", {}, { fetch: fake }),
		).rejects.toThrow(/over/);
	});

	it("refuses an answer that declares a length over the cap", async () => {
		const { fake } = recorder(
			() =>
				new Response("small", {
					headers: { "content-length": String(MAX_FEED_BYTES + 1) },
				}),
		);
		await expect(
			feedFetch("https://jobicy.com/api/v2/remote-jobs", {}, { fetch: fake }),
		).rejects.toThrow(/over/);
	});

	it("passes the caller's abort on to the request", async () => {
		const controller = new AbortController();
		const fake: FetchLike = (_input, init) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () =>
					reject(init.signal?.reason),
				);
			});
		const pending = feedFetch(
			"https://remoteok.com/api",
			{ signal: controller.signal },
			{ fetch: fake },
		);
		controller.abort(new Error("stopped"));
		await expect(pending).rejects.toThrow(/stopped/);
	});
});

describe("firecrawlFetch", () => {
	const scrape = "http://127.0.0.1:3002/v2/scrape";
	const post = (url: string) => ({
		method: "POST",
		body: JSON.stringify({ url, formats: ["rawHtml"] }),
	});

	it("posts a scrape of a job site to a Firecrawl host", async () => {
		const { calls, fake } = recorder(() => new Response('{"success":true}'));
		for (const base of [
			"http://127.0.0.1:3002",
			"http://localhost:3002",
			"http://firecrawl:3002",
			"http://[::1]:3002",
		]) {
			const response = await firecrawlFetch(
				`${base}/v2/scrape`,
				post("https://careers.acmewidgets.test/apply"),
				{ fetch: fake },
			);
			expect(await response.text()).toBe('{"success":true}');
		}
		expect(calls).toHaveLength(4);
		expect(calls[0]?.init?.redirect).toBe("manual");
		expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
	});

	it.each([
		"https://api.firecrawl.dev/v2/scrape",
		"http://firecrawl.example.test:3002/v2/scrape",
		"http://127.0.0.1.example.test:3002/v2/scrape",
		"http://user:pw@127.0.0.1:3002/v2/scrape",
		"http://127.0.0.1:3002/v2/crawl",
		"http://127.0.0.1:3002/v2/scrape?x=1",
		"http://127.0.0.1:3002/",
		"ftp://127.0.0.1/v2/scrape",
		"not an address",
	])("refuses the address %s", async (target) => {
		const { calls, fake } = recorder();
		await expect(
			firecrawlFetch(target, post("https://acmewidgets.test/"), {
				fetch: fake,
			}),
		).rejects.toThrow(AccessRefusedError);
		expect(calls).toHaveLength(0);
	});

	it.each([
		"https://www.linkedin.com/jobs/view/1",
		"https://linkedin.com/jobs",
		"https://lnkd.in/abc",
		"https://br.linkedin.com/jobs",
		"https://WWW.LinkedIn.com./jobs/view/1",
		"https://www.lnkd.in/x",
		// An address, not a name: loopback, private, link-local, any spelling.
		"http://127.0.0.2/",
		"http://0.0.0.0/",
		"http://2130706433/",
		"http://0x7f.1/",
		"http://10.0.0.5/admin",
		"http://169.254.169.254/latest/meta-data",
		"http://[::1]/",
		"http://[::ffff:7f00:1]/",
		"http://[fd00::1]/",
		"https://8.8.8.8/",
		// localhost in any spelling, and names with no dot (compose services).
		"http://localhost./",
		"http://LOCALHOST/",
		"http://app.localhost/",
		"http://postgres:5432/",
		"http://temporal:7233/",
		"http://playwright:3000/",
		"http://example./",
		"http://printer.local/",
		"http://db.internal/",
		"http://127.0.0.1:4400/api/ping",
		"http://api:4400/api/ping",
		"http://firecrawl:3002/health",
		"https://user:pw@acmewidgets.test/",
		"file:///etc/passwd",
		"not an address",
	])("refuses to scrape %s", async (page) => {
		const { calls, fake } = recorder();
		await expect(
			firecrawlFetch(scrape, post(page), { fetch: fake }),
		).rejects.toThrow(AccessRefusedError);
		expect(calls).toHaveLength(0);
	});

	it("scrapes a public name, with a dot, a port and a trailing dot or capitals", async () => {
		const { calls, fake } = recorder(() => new Response("{}"));
		for (const page of [
			"https://careers.acmewidgets.test/apply",
			"https://Jobs.AcmeWidgets.test./apply",
			"http://acmewidgets.test:8080/x",
			"https://boards.greenhouse.io/acme/jobs/1",
		]) {
			await firecrawlFetch(scrape, post(page), { fetch: fake });
		}
		expect(calls).toHaveLength(4);
	});

	it("refuses another method and a body that is not a scrape request", async () => {
		const { calls, fake } = recorder();
		for (const init of [
			{},
			{ method: "GET" },
			{ method: "POST" },
			{ method: "POST", body: "not json" },
			{ method: "POST", body: "{}" },
			{ method: "POST", body: JSON.stringify({ url: 5 }) },
			{ method: "POST", body: new Uint8Array([1]) },
		]) {
			await expect(
				firecrawlFetch(scrape, init, { fetch: fake }),
			).rejects.toThrow(AccessRefusedError);
		}
		expect(calls).toHaveLength(0);
	});

	it("does not follow a redirect", async () => {
		const { fake } = recorder(
			() =>
				new Response(null, {
					status: 302,
					headers: { location: "https://www.linkedin.com/" },
				}),
		);
		await expect(
			firecrawlFetch(scrape, post("https://acmewidgets.test/"), {
				fetch: fake,
			}),
		).rejects.toThrow(/redirect/);
	});

	it("refuses an answer over the cap", async () => {
		const { fake } = recorder(
			() =>
				new Response("small", {
					headers: { "content-length": String(MAX_FEED_BYTES + 1) },
				}),
		);
		await expect(
			firecrawlFetch(scrape, post("https://acmewidgets.test/"), {
				fetch: fake,
			}),
		).rejects.toThrow(/firecrawlFetch.*over/);
	});
});

describe("fosdemFetch", () => {
	const vtt = "https://video.fosdem.org/2025/ud2120/talk.vtt";
	const mp4 = "https://video.fosdem.org/2025/ud2120/talk.av1.webm";

	it.each([
		["another host", "https://example.com/2025/r/talk.vtt", "GET"],
		["http", "http://video.fosdem.org/2025/r/talk.vtt", "GET"],
		["a port", "https://video.fosdem.org:8443/2025/r/talk.vtt", "GET"],
		["credentials", "https://u:p@video.fosdem.org/2025/r/talk.vtt", "GET"],
		["a query", "https://video.fosdem.org/2025/r/talk.vtt?x=1", "GET"],
		["a short path", "https://video.fosdem.org/talk.vtt", "GET"],
		["POST", vtt, "POST"],
		["GET on a video", "https://video.fosdem.org/2025/r/talk.mp4", "GET"],
		["GET on a webm", mp4, "GET"],
		["HEAD on a vtt", vtt, "HEAD"],
		["LinkedIn", "https://www.linkedin.com/2025/r/talk.vtt", "GET"],
	])("refuses %s before any request", async (_name, target, method) => {
		const { calls, fake } = recorder();
		await expect(
			fosdemFetch(target, { method: method as "GET" }, { fetch: fake }),
		).rejects.toBeInstanceOf(AccessRefusedError);
		expect(calls).toHaveLength(0);
	});

	it("returns a redirect without following it", async () => {
		const { calls, fake } = recorder(
			() =>
				new Response(null, {
					status: 302,
					headers: { location: "https://mirror.example.org/x.webm" },
				}),
		);
		const answer = await fosdemFetch(mp4, { method: "HEAD" }, { fetch: fake });
		expect(answer).toEqual({
			status: 302,
			location: "https://mirror.example.org/x.webm",
			body: null,
		});
		expect(calls).toHaveLength(1);
		expect(calls[0]?.init?.redirect).toBe("manual");
		expect(calls[0]?.init?.method).toBe("HEAD");
	});

	it("returns the body of a GET .vtt and sends the User-Agent", async () => {
		const { calls, fake } = recorder(() => new Response("WEBVTT\n"));
		const answer = await fosdemFetch(vtt, { method: "GET" }, { fetch: fake });
		expect(answer).toEqual({ status: 200, location: null, body: "WEBVTT\n" });
		expect(new Headers(calls[0]?.init?.headers).get("user-agent")).toBe(
			FOSDEM_USER_AGENT,
		);
		expect(calls[0]?.init?.body).toBeUndefined();
		expect(calls[0]?.init?.signal).toBeDefined();
	});

	it("does not read the body of a non-2xx GET", async () => {
		const { fake } = recorder(() => new Response("nope", { status: 404 }));
		const answer = await fosdemFetch(vtt, { method: "GET" }, { fetch: fake });
		expect(answer).toEqual({ status: 404, location: null, body: null });
	});

	it("throws when the subtitle file is over the cap", async () => {
		const { fake } = recorder(
			() => new Response(new Uint8Array(MAX_VTT_BYTES + 1)),
		);
		await expect(
			fosdemFetch(vtt, { method: "GET" }, { fetch: fake }),
		).rejects.toThrow(/over/);
	});
});
