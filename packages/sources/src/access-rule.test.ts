// The access rule's real enforcement (D57). `packages/sources/src/http.ts` is
// the only module in the packages and the worker that may open a network
// connection. The lint rule misses `globalThis.fetch(...)`, `child_process`
// and computed imports, so this test reads every source file and fails on any
// way to reach the network or start a process.
//
// Inside http.ts, LinkedIn is reached only through `providerFetch` to a
// Bright Data or Apify host. The second part checks that: the two host lists,
// the module's exports and its only two calls to the network.
//
// The third part is the one other place that opens a connection: the
// Playwright driver (S45), `packages/apply/src/playwright.ts`. It sends
// commands to a browser in the Playwright container over Playwright's own
// protocol, through `playwright-core`. The first part still scans that file
// (it is not exempt); the third part checks what the scan cannot: the
// connection target is only the configured address, checked against this
// machine and the `playwright` service, the library is imported nowhere else,
// the lint configuration allows it nowhere else, and the driver has no
// other way to make a request from this process.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	AccessRefusedError,
	APP_HOSTS,
	appFetch,
	FEED_HOSTS,
	type FetchLike,
	FIRECRAWL_HOSTS,
	FOSDEM_HOSTS,
	feedFetch,
	firecrawlFetch,
	isLinkedInHost,
	PROVIDER_HOSTS,
	providerFetch,
} from "./http.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const ALLOWED = new Set(["packages/sources/src/http.ts"]);
const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const TEST = /\.(test|spec)\.[a-z]+$/;

/** What is banned, and how to spot it in the text. */
const BANNED: readonly [string, RegExp][] = [
	["fetch(", /(?<![A-Za-z0-9_$])fetch\s*\(/],
	["globalThis.fetch", /globalThis\s*\.\s*fetch/],
	["globalThis[", /globalThis\s*\[/],
	["node:http", /node:http/],
	["node:https", /node:https/],
	["node:net", /node:net/],
	["node:tls", /node:tls/],
	["child_process", /child_process/],
	["node:worker_threads", /node:worker_threads/],
	["createRequire", /createRequire/],
	["undici", /undici/],
	["XMLHttpRequest", /XMLHttpRequest/],
	["WebSocket", /WebSocket/],
	// A built-in network module imported without the `node:` prefix.
	["a bare http, https, net or tls import", /["'](https?|http2|net|tls)["']/],
	// An import whose target is not one plain string cannot be checked by
	// reading it.
	[
		"a computed import(...)",
		/(?<![A-Za-z0-9_$.])import\s*\(\s*(?!(["'])[^"'`]*\1\s*\))/,
	],
];

function sourceFolders(): string[] {
	const packages = readdirSync(path.join(ROOT, "packages"), {
		withFileTypes: true,
	})
		.filter((entry) => entry.isDirectory())
		.map((entry) => path.join("packages", entry.name, "src"));
	return [...packages, path.join("apps", "worker", "src")];
}

function sourceFiles(): string[] {
	const files: string[] = [];
	for (const folder of sourceFolders()) {
		let entries: string[];
		try {
			entries = readdirSync(path.join(ROOT, folder), { recursive: true }).map(
				String,
			);
		} catch {
			continue; // A package without a src folder.
		}
		for (const entry of entries) {
			const file = path.join(folder, entry).split(path.sep).join("/");
			if (!SOURCE.test(file) || TEST.test(file)) continue;
			if (file.includes("/node_modules/") || ALLOWED.has(file)) continue;
			files.push(file);
		}
	}
	return files.sort();
}

/** Every banned use in one file's text, as `line N: what`. */
function violations(text: string): string[] {
	const found: string[] = [];
	text.split("\n").forEach((line, index) => {
		for (const [what, pattern] of BANNED) {
			if (pattern.test(line)) found.push(`line ${index + 1}: ${what}`);
		}
	});
	return found;
}

describe("the access rule", () => {
	it("finds the source files, the plugin among them", () => {
		const files = sourceFiles();
		expect(files).toContain("packages/sources/src/linkedin.brightdata.ts");
		expect(files).toContain("packages/sources/src/providers/brightdata.ts");
		expect(files).not.toContain("packages/sources/src/http.ts");
		expect(files.some((file) => file.startsWith("apps/worker/src/"))).toBe(
			true,
		);
		expect(files.some((file) => TEST.test(file))).toBe(false);
	});

	it("spots each banned use", () => {
		const samples = [
			'await fetch("https://www.linkedin.com/jobs")',
			'globalThis.fetch("https://x.test")',
			'globalThis["fet" + "ch"]("https://x.test")',
			'import http from "node:http";',
			'import https from "node:https";',
			'import { connect } from "node:net";',
			'import tls from "node:tls";',
			'import { exec } from "node:child_process";',
			'const cp = await import("child_process");',
			'import { Worker } from "node:worker_threads";',
			"const require = createRequire(import.meta.url);",
			'import { request } from "undici";',
			"new XMLHttpRequest()",
			'new WebSocket("wss://x.test")',
			'import https from "https";',
			"await import(name)",
			'await import("node:child" + "_process")',
			"await import(`./` + name)",
			"ctx.fetch(url)",
		];
		for (const sample of samples) {
			expect(violations(sample), sample).not.toEqual([]);
		}
	});

	it("lets ordinary code through", () => {
		const samples = [
			"return providerFetch(url, { ...init, headers }, { fetch: auth.fetch });",
			'load: () => import("./linkedin.brightdata.ts"),',
			'import { fileURLToPath } from "node:url";',
			"const fetched = records.length;",
		];
		for (const sample of samples) {
			expect(violations(sample), sample).toEqual([]);
		}
	});

	it("holds in every source file of the packages and the worker", () => {
		const broken = sourceFiles().flatMap((file) =>
			violations(readFileSync(path.join(ROOT, file), "utf8")).map(
				(found) => `${file} ${found}`,
			),
		);
		expect(broken).toEqual([]);
	});
});

/** Hosts of the providers that may fetch LinkedIn: Bright Data and Apify. */
const LINKEDIN_PROVIDER_HOSTS = new Set([
	"api.brightdata.com",
	"api.apify.com",
]);
const HTTP_TS = path.join(ROOT, "packages/sources/src/http.ts");

/** The text with comments removed, so a comment cannot hide or fake a match. */
function code(text: string): string {
	return text
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("LinkedIn is reached only through a provider", () => {
	it("allows only Bright Data and Apify hosts as providers", () => {
		expect(PROVIDER_HOSTS.size).toBeGreaterThan(0);
		for (const host of PROVIDER_HOSTS) {
			expect(LINKEDIN_PROVIDER_HOSTS.has(host), host).toBe(true);
		}
	});

	it("has no LinkedIn host on any list", () => {
		for (const host of [
			...PROVIDER_HOSTS,
			...FEED_HOSTS,
			...APP_HOSTS,
			...FIRECRAWL_HOSTS,
			...FOSDEM_HOSTS,
		]) {
			expect(isLinkedInHost(host), host).toBe(false);
		}
	});

	it("refuses LinkedIn in both fetchers before any request", async () => {
		const calls: string[] = [];
		const fake: FetchLike = async (input) => {
			calls.push(String(input));
			return new Response("ok");
		};
		for (const target of [
			"https://www.linkedin.com/jobs/view/1",
			"https://linkedin.com/jobs",
			"https://de.linkedin.com/jobs",
			"https://lnkd.in/abc",
		]) {
			await expect(feedFetch(target, {}, { fetch: fake })).rejects.toThrow(
				AccessRefusedError,
			);
			await expect(providerFetch(target, {}, { fetch: fake })).rejects.toThrow(
				AccessRefusedError,
			);
		}
		expect(calls).toEqual([]);
	});

	it("refuses LinkedIn through Firecrawl too, before any request", async () => {
		const calls: string[] = [];
		const fake: FetchLike = async (input) => {
			calls.push(String(input));
			return new Response("ok");
		};
		for (const page of [
			"https://www.linkedin.com/jobs/view/1",
			"https://de.linkedin.com/jobs",
			"https://lnkd.in/abc",
		]) {
			await expect(
				firecrawlFetch(
					"http://127.0.0.1:3002/v2/scrape",
					{ method: "POST", body: JSON.stringify({ url: page }) },
					{ fetch: fake },
				),
			).rejects.toThrow(AccessRefusedError);
		}
		expect(calls).toEqual([]);
	});

	it("keeps http.ts to the global fetch, called only by the fetchers", () => {
		const text = code(readFileSync(HTTP_TS, "utf8"));
		// No import at all: no Node network module, no client library.
		expect(text).not.toMatch(/(^|\n)\s*import\s/);
		expect(text).not.toMatch(/(?<![A-Za-z0-9_$.])import\s*\(/);
		expect(text).not.toMatch(/\brequire\s*\(/);
		// The network is reached through `globalThis.fetch`, once in each fetcher.
		expect(text.match(/globalThis\s*\.\s*fetch/g)).toHaveLength(5);
		expect(text).not.toMatch(/(?<![A-Za-z0-9_$.])fetch\s*\(/);
		const fetchers = [
			...text.matchAll(/export\s+async\s+function\s+(\w+)/g),
		].map((match) => match[1]);
		expect(fetchers.sort()).toEqual([
			"appFetch",
			"feedFetch",
			"firecrawlFetch",
			"fosdemFetch",
			"providerFetch",
		]);
		for (const name of fetchers) {
			const body = text.slice(
				text.indexOf(`function ${name}`),
				text.indexOf("\n}\n", text.indexOf(`function ${name}`)),
			);
			expect(body.match(/globalThis\s*\.\s*fetch/g) ?? [], name).toHaveLength(
				1,
			);
		}
		const functions = [...text.matchAll(/export\s+function\s+(\w+)/g)].map(
			(match) => match[1],
		);
		// Two pure host checks, no connection: LinkedIn, and a host that is not a public name.
		expect(functions).toEqual(["isLinkedInHost", "isNonPublicPageHost"]);
	});

	it("leaves the host lists to http.ts", () => {
		const users = sourceFiles().filter((file) =>
			/PROVIDER_HOSTS|FEED_HOSTS|FIRECRAWL_HOSTS/.test(
				readFileSync(path.join(ROOT, file), "utf8"),
			),
		);
		expect(users).toEqual([]);
	});
});

const DRIVER = "packages/apply/src/playwright.ts";

describe("the Playwright driver's connection", () => {
	const text = code(readFileSync(path.join(ROOT, DRIVER), "utf8"));

	it("is scanned like every other source file, with no exemption", () => {
		expect(sourceFiles()).toContain(DRIVER);
		expect(violations(readFileSync(path.join(ROOT, DRIVER), "utf8"))).toEqual(
			[],
		);
	});

	it("imports playwright-core only here, and nothing else that connects", () => {
		const importers = sourceFiles().filter((file) =>
			/from\s+["']playwright(-core)?["']|require\(\s*["']playwright/.test(
				readFileSync(path.join(ROOT, file), "utf8"),
			),
		);
		expect(importers).toEqual([DRIVER]);
		const imports = [
			...text.matchAll(/(?:^|\n)\s*import\s[^;]*?from\s+"([^"]+)"/g),
		]
			.map((match) => match[1])
			.filter((from) => !from?.startsWith("./"));
		expect(imports).toEqual(["playwright-core"]);
	});

	it("opens one connection, to the configured address, checked first", () => {
		expect(text.match(/\bchromium\s*\.\s*connect\s*\(/g)).toHaveLength(1);
		expect(text).toMatch(
			/chromium\.connect\(\s*checkBrowserAddress\(\s*wsUrl\s*\)/,
		);
		// No other way to start or reach a browser or make a request from here.
		for (const banned of [
			/\.launch\s*\(/,
			/launchPersistentContext/,
			/launchServer/,
			/connectOverCDP/,
			/\.request\s*\.\s*newContext/,
			/APIRequest/,
			/route\s*\.\s*fetch\s*\(/,
			/\bexposeNetwork\b/,
		]) {
			expect(text, String(banned)).not.toMatch(banned);
		}
	});

	it("takes only this machine and the playwright service as the browser's host", () => {
		const hosts = /PLAYWRIGHT_HOSTS[\s\S]*?\]\)/.exec(text);
		const list = [...(hosts?.[0] ?? "").matchAll(/"([^"]+)"/g)].map(
			(m) => m[1],
		);
		expect(list.sort()).toEqual([
			"127.0.0.1",
			"[::1]",
			"localhost",
			"playwright",
		]);
		for (const host of list)
			expect(isLinkedInHost(host ?? ""), host).toBe(false);
	});

	it("blocks LinkedIn inside the browser, not only in a route", () => {
		expect(text).toMatch(
			/--host-resolver-rules=MAP[^`]*\*\.linkedin\.com ~NOTFOUND/,
		);
		expect(text).toMatch(/x-playwright-launch-options/);
		expect(text).toMatch(/context\s*\.\s*route\(/);
	});

	it("is allowed to import playwright-core by the lint configuration nowhere else", () => {
		const config = JSON.parse(
			readFileSync(path.join(ROOT, "biome.json"), "utf8"),
		) as {
			overrides: {
				includes: string[];
				linter?: {
					rules?: {
						style?: {
							noRestrictedImports?: {
								options?: { paths?: Record<string, string> };
							};
						};
					};
				};
			}[];
		};
		const allowing = config.overrides.filter((override) => {
			const paths =
				override.linter?.rules?.style?.noRestrictedImports?.options?.paths;
			return paths !== undefined && !("playwright-core" in paths);
		});
		// http.ts is also free of the ban: it imports nothing at all (checked above).
		expect(allowing.map((override) => override.includes)).toEqual([
			["packages/sources/src/http.ts"],
			[DRIVER],
		]);
		// The one test that serves a page may import `node:http`, on loopback.
		const serving = config.overrides.filter((override) => {
			const paths =
				override.linter?.rules?.style?.noRestrictedImports?.options?.paths;
			return paths !== undefined && !("node:http" in paths);
		});
		expect(
			serving
				.map((override) => override.includes)
				.filter((includes) => includes.some((i) => i.startsWith("packages/"))),
		).toEqual([["packages/apply/src/playwright.test.ts"]]);
	});
});

describe("appFetch reaches only the app's own API", () => {
	it("sends to a loopback /api/ route and refuses anything else first", async () => {
		const calls: string[] = [];
		const fake: FetchLike = async (input) => {
			calls.push(String(input));
			return new Response("{}");
		};
		await appFetch(
			"http://127.0.0.1:4400/api/searches/1/run",
			{},
			{ fetch: fake },
		);
		await appFetch(
			"http://127.0.0.1:4400/agents/stream?chat=1",
			{},
			{ fetch: fake },
		);
		await appFetch(
			"http://127.0.0.1:4400/hooks/agents/smoke-hook",
			{},
			{ fetch: fake },
		);
		expect(calls).toEqual([
			"http://127.0.0.1:4400/api/searches/1/run",
			"http://127.0.0.1:4400/agents/stream?chat=1",
			"http://127.0.0.1:4400/hooks/agents/smoke-hook",
		]);
		for (const target of [
			"https://www.linkedin.com/api/jobs",
			"https://remotive.com/api/remote-jobs",
			"http://127.0.0.1.example.com/api/x",
			"http://127.0.0.1:4400/chat",
			"http://127.0.0.1:4400/agents/streams",
			"http://127.0.0.1:4400/hooks/agents/",
			"http://127.0.0.1:4400/hooks/agents/a/b",
			"http://127.0.0.1:4400/hooks/other",
			"file:///api/x",
		]) {
			await expect(
				appFetch(target, {}, { fetch: fake }),
				target,
			).rejects.toThrow(AccessRefusedError);
		}
		expect(calls).toHaveLength(3);
	});
});
