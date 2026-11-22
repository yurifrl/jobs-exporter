// `weworkremotely.rss` and the RSS reader over a SYNTHETIC feed. No request
// is made: the network is a fake and the items are made up.

import { Posting } from "@exporter/postings";
import { describe, expect, it } from "vitest";
import { decodeXml, parseRssItems } from "./rss.ts";
import {
	collect,
	fakeNetwork,
	feedContext,
	fixtureText,
	xml,
} from "./test-plugins/fake-feed.ts";
import { FEED_URLS, normalize, plugin } from "./weworkremotely.rss.ts";

const FEED = fixtureText("weworkremotely.rss.synthetic.xml");
const items = parseRssItems(FEED);
const byTitle = (prefix: string) => {
	const found = items.find((item) => item.title?.startsWith(prefix));
	if (!found) throw new Error(`no synthetic item ${prefix}`);
	return found;
};
const SINCE = new Date("2026-11-10T00:00:00Z");

/** A second, SYNTHETIC feed: one item repeated from the first, one new. */
const SECOND_FEED = `<?xml version="1.0"?><rss version="2.0"><channel>
<item><title>Example Co: Senior Backend Engineer</title><region>Anywhere in the World</region>
<pubDate>Fri, 20 Nov 2026 10:00:00 +0000</pubDate>
<guid>https://weworkremotely.com/remote-jobs/example-co-senior-backend-engineer</guid>
<link>https://weworkremotely.com/remote-jobs/example-co-senior-backend-engineer</link></item>
<item><title>Second Feed Co: SRE</title><region>Latin America Only</region>
<pubDate>Sat, 21 Nov 2026 06:00:00 +0000</pubDate>
<guid>https://weworkremotely.com/remote-jobs/second-feed-co-sre</guid>
<link>https://weworkremotely.com/remote-jobs/second-feed-co-sre</link></item>
</channel></rss>`;

function network() {
	const [first = "", second = ""] = FEED_URLS;
	return fakeNetwork({
		[first]: () => xml(FEED),
		[second]: () => xml(SECOND_FEED),
		...Object.fromEntries(
			FEED_URLS.slice(2).map((url) => [
				url,
				() => xml('<rss version="2.0"><channel></channel></rss>'),
			]),
		),
	});
}

describe("the RSS reader", () => {
	it("reads every item's child elements", () => {
		expect(items).toHaveLength(5);
		expect(items[0]).toMatchObject({
			title: "Example Co: Senior Backend Engineer",
			region: "Anywhere in the World",
			country: "",
			type: "Full-Time",
			pubDate: "Fri, 20 Nov 2026 10:00:00 +0000",
			guid: "https://weworkremotely.com/remote-jobs/example-co-senior-backend-engineer",
			"media:content@url": "https://wwr.example.test/logo.png?a=1&b=2",
		});
		// The description is HTML after one round of XML decoding.
		expect(items[0]?.description).toContain("<script>");
	});

	it("keeps CDATA as written and decodes entities once", () => {
		expect(byTitle("Ops & Co")?.description).toBe(
			"<p>Run <em>Terraform</em> &amp; AWS.</p><script>document.cookie</script>",
		);
		expect(decodeXml("&amp;lt; &#65; &#x42; &unknown;")).toBe(
			"&lt; A B &unknown;",
		);
	});

	it("never expands a DOCTYPE entity", () => {
		expect(JSON.stringify(items)).not.toContain("must never be expanded");
		expect(byTitle("Euro Devs")?.description).toContain("&boom;");
	});

	it("reads nothing from text that is not RSS", () => {
		expect(parseRssItems("")).toEqual([]);
		expect(parseRssItems("<html><body>no</body></html>")).toEqual([]);
	});
});

describe("weworkremotely.rss", () => {
	it("declares itself", () => {
		expect(plugin).toMatchObject({
			name: "weworkremotely.rss",
			source: "weworkremotely",
			provider: "rss",
			kind: "feed",
			enforcesRecordLimit: "free",
			requiredEnv: [],
			maxRequests: FEED_URLS.length,
		});
		for (const url of FEED_URLS) {
			expect(new URL(url).hostname).toBe("weworkremotely.com");
		}
	});

	it("normalizes every synthetic item to a valid posting", () => {
		for (const item of items) {
			const posting = normalize(item);
			expect(Posting.safeParse(posting).success, item.title).toBe(true);
			expect(posting.description, item.title).not.toMatch(
				/<|alert|cookie|track/,
			);
		}
	});

	it("maps the full item", () => {
		expect(normalize(byTitle("Example Co"))).toEqual({
			source: "weworkremotely",
			sourcePostingId:
				"https://weworkremotely.com/remote-jobs/example-co-senior-backend-engineer",
			url: "https://weworkremotely.com/remote-jobs/example-co-senior-backend-engineer",
			applyUrl: null,
			title: "Senior Backend Engineer",
			company: "Example Co",
			locationText: "Anywhere in the World",
			workplace: "remote",
			postedAt: new Date("2026-11-20T10:00:00Z"),
			postedPrecision: "exact",
			payMin: null,
			payMax: null,
			payCurrency: null,
			payText: null,
			description: "Build APIs & services.",
		});
	});

	it("reads the edge cases", () => {
		expect(normalize(byTitle("Ops & Co"))).toMatchObject({
			company: "Ops & Co",
			title: "DevOps Engineer",
			locationText: "USA Only, California, United States",
			description: "Run Terraform & AWS.",
		});
		expect(normalize(byTitle("Euro Devs"))).toMatchObject({
			company: "Euro Devs",
			title: "Full-Stack Developer: TypeScript",
			locationText: "Europe Only, Germany",
			description: "Salary €70k – €90k. &boom;",
		});
		expect(normalize(byTitle("No Date Inc"))).toMatchObject({
			locationText: "North America Only, New York",
			postedAt: null,
			postedPrecision: null,
			description: "",
		});
	});

	it("throws for an item with no guid or link, or no company in the title", () => {
		expect(() => normalize({ title: "A: B" })).toThrow(/no guid or link/);
		expect(() =>
			normalize({
				title: "Just a title",
				guid: "https://weworkremotely.com/x",
			}),
		).toThrow();
	});

	it("reads the feeds in order, yields each guid once, and leaves out old items without stopping", async () => {
		const { calls, network: fake } = network();
		const ctx = feedContext(fake);
		const out = await collect(plugin.sync(SINCE, 2, ctx));
		expect(out.map((item) => (item as { title: string }).title)).toEqual([
			"Example Co: Senior Backend Engineer",
			"Ops & Co: DevOps Engineer",
			"Euro Devs: Full-Stack Developer: TypeScript",
			"No Date Inc: Product Manager",
			"Second Feed Co: SRE",
		]);
		expect(calls).toEqual(FEED_URLS.slice(0, 2));
		expect(ctx.pauses).toEqual([1_000]);
	});

	it("stops after maxRequests", async () => {
		const { calls, network: fake } = network();
		const out = await collect(plugin.sync(SINCE, 1, feedContext(fake)));
		expect(out).toHaveLength(4);
		expect(calls).toEqual(FEED_URLS.slice(0, 1));
	});

	it("reads every feed when maxRequests allows", async () => {
		const { calls, network: fake } = network();
		await collect(plugin.sync(SINCE, 50, feedContext(fake)));
		expect(calls).toEqual(FEED_URLS);
	});

	it("fails when an answer is not RSS", async () => {
		const [first = ""] = FEED_URLS;
		const { network: fake } = fakeNetwork({
			[first]: () => xml("<html>blocked</html>"),
		});
		await expect(
			collect(plugin.sync(SINCE, 1, feedContext(fake))),
		).rejects.toThrow(/not an RSS feed/);
	});

	it("syncs with no environment variable set", async () => {
		const { calls, network: fake } = network();
		await collect(plugin.sync(SINCE, 2, feedContext(fake, {})));
		expect(calls.length).toBeGreaterThan(0);
	});
});

describe("weworkremotely.rss on a trimmed REAL feed (2026-11-22)", () => {
	const real = parseRssItems(fixtureText("weworkremotely.rss.real.xml"));

	it("drops the flag from the country", () => {
		expect(normalize(real[0])).toMatchObject({
			company: "Datadog",
			title: "Major Account Manager (UK)",
			locationText:
				"Anywhere in the World, United Kingdom of Great Britain and Northern Ireland",
			workplace: "remote",
		});
	});

	it("reads the pay range stated in the description", () => {
		expect(normalize(real[1])).toMatchObject({
			company: "Coinbase",
			payMin: 212_330,
			payMax: 249_800,
			payCurrency: "USD",
		});
	});

	it("reads all ten category feeds after the all-jobs feed", () => {
		expect(FEED_URLS).toHaveLength(11);
		expect(new Set(FEED_URLS).size).toBe(11);
	});
});
