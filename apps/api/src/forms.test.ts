import { describe, expect, test } from "bun:test";
import { AccessRefusedError, type FetchLike } from "@exporter/sources";
import { formsHttp } from "./forms.ts";

function recorder() {
	const calls: { url: string; method: string | undefined }[] = [];
	const fake: FetchLike = async (input, init) => {
		calls.push({ url: String(input), method: init?.method });
		return new Response("{}");
	};
	return { calls, fake };
}

const settings = {
	firecrawlUrl: "http://127.0.0.1:3002",
	firecrawlToken: null,
};
const page = JSON.stringify({ url: "https://careers.acmewidgets.test/apply" });

describe("formsHttp", () => {
	test("sends Firecrawl's address through firecrawlFetch and Greenhouse through feedFetch", async () => {
		const { calls, fake } = recorder();
		const http = formsHttp(settings, fake);
		await http("http://127.0.0.1:3002/v2/scrape", {
			method: "POST",
			body: page,
		});
		await http(
			"https://boards-api.greenhouse.io/v1/boards/acmewidgets/jobs/1?questions=true",
		);
		expect(calls.map((call) => call.url)).toEqual([
			"http://127.0.0.1:3002/v2/scrape",
			"https://boards-api.greenhouse.io/v1/boards/acmewidgets/jobs/1?questions=true",
		]);
	});

	test("refuses every other host, LinkedIn among them", async () => {
		const { calls, fake } = recorder();
		const http = formsHttp(settings, fake);
		for (const target of [
			"https://www.linkedin.com/jobs/view/1",
			"https://careers.acmewidgets.test/apply",
			"http://127.0.0.1:4400/api/ping",
		]) {
			await expect(http(target)).rejects.toBeInstanceOf(AccessRefusedError);
		}
		expect(calls).toEqual([]);
	});

	test("without Firecrawl's address no request goes to it", async () => {
		const { calls, fake } = recorder();
		const http = formsHttp({ firecrawlUrl: null, firecrawlToken: null }, fake);
		await expect(
			http("http://127.0.0.1:3002/v2/scrape", { method: "POST", body: page }),
		).rejects.toBeInstanceOf(AccessRefusedError);
		expect(calls).toEqual([]);
	});
});
