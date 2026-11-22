import { describe, expect, test } from "bun:test";
import { allowedHosts, checkOrigin } from "./origin.ts";

const allowed = allowedHosts(4400);

function check(headers: Record<string, string>) {
	return checkOrigin(new Headers(headers), allowed);
}

describe("the Host and Origin check", () => {
	test("accepts a request with no Origin", () => {
		expect(check({ host: "127.0.0.1:4400" })).toEqual({ ok: true });
		expect(check({ host: "localhost:4400" })).toEqual({ ok: true });
	});

	test("accepts the app's own origin", () => {
		expect(
			check({ host: "localhost:4400", origin: "http://localhost:4400" }),
		).toEqual({ ok: true });
		expect(
			check({ host: "127.0.0.1:4400", origin: "http://127.0.0.1:4400" }),
		).toEqual({ ok: true });
	});

	test("refuses another origin", () => {
		for (const origin of [
			"https://evil.example",
			"http://localhost:3000",
			"https://localhost:4400",
			"http://localhost:4400.evil.example",
			"null",
		]) {
			const result = check({ host: "localhost:4400", origin });
			expect(result.ok).toBe(false);
		}
	});

	test("refuses a wrong Host", () => {
		for (const host of ["evil.example", "evil.example:4400", "localhost"]) {
			expect(check({ host }).ok).toBe(false);
		}
		// Even with an origin that would be accepted.
		expect(
			check({ host: "evil.example:4400", origin: "http://localhost:4400" }).ok,
		).toBe(false);
	});

	test("refuses a request with no Host", () => {
		expect(check({}).ok).toBe(false);
	});

	test("accepts only the loopback names on the app's port", () => {
		expect(check({ host: "[::1]:4400" })).toEqual({ ok: true });
		for (const host of ["api:4400", "0.0.0.0:4400", "127.0.0.1:4401"]) {
			expect(check({ host }).ok).toBe(false);
		}
	});

	test("refuses a cross-site request that carries no Origin", () => {
		// What a browser sends for a link, an image or a GET form on another site.
		for (const site of ["cross-site", "same-site"]) {
			const result = check({ host: "localhost:4400", "sec-fetch-site": site });
			expect(result.ok).toBe(false);
		}
	});

	test("accepts Sec-Fetch-Site same-origin and none, and no Sec-Fetch-Site", () => {
		for (const site of ["same-origin", "none"]) {
			expect(check({ host: "localhost:4400", "sec-fetch-site": site })).toEqual(
				{ ok: true },
			);
		}
		expect(
			check({
				host: "localhost:4400",
				origin: "http://localhost:4400",
				"sec-fetch-site": "same-origin",
			}),
		).toEqual({ ok: true });
		// curl, the CLI and MCP clients send no Sec-Fetch-* headers.
		expect(check({ host: "localhost:4400" })).toEqual({ ok: true });
	});
});
