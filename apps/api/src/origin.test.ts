import { describe, expect, test } from "bun:test";
import { allowedHosts, checkOrigin, serverHosts } from "./origin.ts";

const allowed = allowedHosts(4400);

function check(headers: Record<string, string>) {
	return checkOrigin(new Headers(headers), allowed);
}

describe("the Host and Origin check", () => {
	test("accepts api:4400 from a program (the worker in Compose) only", () => {
		const servers = serverHosts(4400);
		const of = (headers: Record<string, string>) =>
			checkOrigin(new Headers(headers), allowed, servers);
		expect(of({ host: "api:4400" })).toEqual({ ok: true });
		const extras: Record<string, string>[] = [
			{ origin: "http://api:4400" },
			{ origin: "https://evil.example" },
			{ "sec-fetch-site": "none" },
			{ "sec-fetch-site": "same-origin" },
			{ "sec-fetch-mode": "navigate" },
			{ "sec-fetch-dest": "document" },
		];
		for (const extra of extras) {
			expect(of({ host: "api:4400", ...extra }).ok).toBe(false);
		}
		// Only with the server hosts passed in, and only on the API's port.
		expect(check({ host: "api:4400" }).ok).toBe(false);
		expect(of({ host: "api:3000" }).ok).toBe(false);
		expect(of({ host: "api" }).ok).toBe(false);
	});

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

	test("accepts configured public hosts, with either scheme", () => {
		const pub = allowedHosts(4400, "Exporter.Syscd.Tech, other.example:8443");
		const of = (headers: Record<string, string>) =>
			checkOrigin(new Headers(headers), pub);
		expect(of({ host: "exporter.syscd.tech" })).toEqual({ ok: true });
		expect(
			of({
				host: "exporter.syscd.tech",
				origin: "https://exporter.syscd.tech",
				"sec-fetch-site": "same-origin",
			}),
		).toEqual({ ok: true });
		expect(
			of({ host: "exporter.syscd.tech", origin: "http://exporter.syscd.tech" })
				.ok,
		).toBe(true);
		expect(
			of({ host: "other.example:8443", origin: "https://other.example:8443" })
				.ok,
		).toBe(true);
		// Sec-Fetch-Site and foreign origins are still refused.
		expect(
			of({ host: "exporter.syscd.tech", "sec-fetch-site": "cross-site" }).ok,
		).toBe(false);
		expect(
			of({ host: "exporter.syscd.tech", origin: "https://evil.example" }).ok,
		).toBe(false);
		expect(of({ host: "evil.example" }).ok).toBe(false);
		// Unset means today's behaviour.
		expect(check({ host: "exporter.syscd.tech" }).ok).toBe(false);
		expect(allowedHosts(4400, "").size).toBe(3);
	});

	test("accepts configured internal hosts from programs only", () => {
		const servers = serverHosts(
			4400,
			"exporter-api:4400, exporter-api.exporter.svc:4400",
		);
		const of = (headers: Record<string, string>) =>
			checkOrigin(new Headers(headers), allowed, servers);
		expect(of({ host: "exporter-api.exporter.svc:4400" })).toEqual({
			ok: true,
		});
		expect(of({ host: "exporter-api:4400" })).toEqual({ ok: true });
		expect(of({ host: "api:4400" })).toEqual({ ok: true });
		expect(
			of({ host: "exporter-api:4400", origin: "https://evil.example" }).ok,
		).toBe(false);
		expect(of({ host: "exporter-api:4400", "sec-fetch-mode": "cors" }).ok).toBe(
			false,
		);
		expect(of({ host: "exporter-api:9999" }).ok).toBe(false);
	});
});
