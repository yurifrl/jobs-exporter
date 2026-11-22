import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { allowedHosts } from "./origin.ts";
import { DEFAULT_STATIC_DIR, staticDirFromEnv } from "./static.ts";
import { testDeps } from "./test-deps.ts";

const BASE = "http://127.0.0.1:4400";
const HOST = { host: "127.0.0.1:4400" };
const INDEX = "<!doctype html><title>exporter test page</title>";

let parent: string;
let dist: string;

beforeAll(async () => {
	// `parent/secret.txt` sits beside `parent/dist`, as package.json sits
	// beside a real dist; traversal must not reach it.
	parent = await mkdtemp(join(tmpdir(), "exporter-static-"));
	dist = join(parent, "dist");
	await mkdir(join(dist, "assets"), { recursive: true });
	await writeFile(join(dist, "index.html"), INDEX);
	await writeFile(join(dist, "assets", "app.js"), "console.log(1);");
	await writeFile(join(dist, "assets", "app.css"), "body{}");
	await writeFile(join(parent, "secret.txt"), "secret");
});

afterAll(async () => {
	await rm(parent, { recursive: true, force: true });
});

function app(staticDir: string) {
	return createApp({
		...testDeps(async () => ({ reply: "pong", worker: "test" })),
		allowedHosts: allowedHosts(4400),
		staticDir,
	});
}

function get(staticDir: string, path: string, headers = {}) {
	return app(staticDir).fetch(
		new Request(`${BASE}${path}`, { headers: { ...HOST, ...headers } }),
	);
}

describe("the web page", () => {
	test("/ serves index.html", async () => {
		const response = await get(dist, "/");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toStartWith("text/html");
		expect(await response.text()).toBe(INDEX);
	});

	test("assets come with their content types", async () => {
		const js = await get(dist, "/assets/app.js");
		expect(js.status).toBe(200);
		expect(js.headers.get("content-type")).toContain("javascript");
		const css = await get(dist, "/assets/app.css");
		expect(css.headers.get("content-type")).toStartWith("text/css");
	});

	test("a client route serves index.html; a missing file is 404", async () => {
		expect(await (await get(dist, "/applications/42")).text()).toBe(INDEX);
		const missing = await get(dist, "/assets/nope.js");
		expect(missing.status).toBe(404);
		expect(((await missing.json()) as { code: string }).code).toBe("NOT_FOUND");
	});

	test("the not-built page when dist does not exist", async () => {
		const response = await get(join(parent, "missing"), "/");
		expect(response.status).toBe(200);
		const text = await response.text();
		expect(text).toContain("not built");
		expect(text).toContain("bun run build");
	});

	test("path traversal does not leave dist", async () => {
		for (const path of [
			"/../secret.txt",
			"/%2e%2e/secret.txt",
			"/assets/%2e%2e/%2e%2e/secret.txt",
			"/..%2fsecret.txt",
			"/%2e%2e%2fsecret.txt",
			"/..%5csecret.txt",
		]) {
			const response = await get(dist, path);
			const text = await response.text();
			expect(text).not.toContain("secret");
			expect(response.status === 404 || text === INDEX).toBe(true);
		}
	});

	test("/api/nope is still a JSON 404", async () => {
		const response = await get(dist, "/api/nope");
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({
			code: "NOT_FOUND",
			status: 404,
			message: expect.any(String),
		});
	});

	test("the page goes through the Host and Origin check", async () => {
		const wrongHost = await app(dist).fetch(
			new Request(`${BASE}/`, { headers: { host: "evil.example" } }),
		);
		expect(wrongHost.status).toBe(403);
		const crossSite = await get(dist, "/", { "sec-fetch-site": "cross-site" });
		expect(crossSite.status).toBe(403);
	});

	test("the folder comes from WEB_DIST_DIR, default apps/web/dist", () => {
		expect(staticDirFromEnv({})).toBe(DEFAULT_STATIC_DIR);
		expect(DEFAULT_STATIC_DIR).toEndWith(join("apps", "web", "dist"));
		expect(staticDirFromEnv({ WEB_DIST_DIR: dist })).toBe(dist);
	});
});
