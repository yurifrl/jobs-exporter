// Size limits on study page writes: the schema caps and the request body
// limit of the study routes. All refused before the database is reached, so
// no database is needed (testDeps has an unreachable one).
import { describe, expect, test } from "bun:test";
import { createApp } from "./app.ts";
import { allowedHosts } from "./origin.ts";
import { testDeps } from "./test-deps.ts";

const BASE = "http://127.0.0.1:4400";
const HOST = { host: "127.0.0.1:4400" };

const app = createApp({
	...testDeps(async () => ({ reply: "pong", worker: "test" })),
	allowedHosts: allowedHosts(4400),
});

function send(method: string, path: string, body: string) {
	return app.fetch(
		new Request(`${BASE}/api${path}`, {
			method,
			headers: {
				...HOST,
				"content-type": "application/json",
				"x-exporter-started-by": "page",
			},
			body,
		}),
	);
}

describe("study write limits", () => {
	test("a 100,000-element page is refused quickly with a small error", async () => {
		const elements = Object.fromEntries(
			Array.from({ length: 100_000 }, (_, i) => [`e${i}`, {}]),
		);
		const body = JSON.stringify({ document: { root: "page", elements } });
		const started = performance.now();
		const response = await send(
			"PUT",
			"/study/topics/k8s-networking/page",
			body,
		);
		expect(performance.now() - started).toBeLessThan(2000);
		expect(response.status).toBe(400);
		expect((await response.text()).length).toBeLessThan(4000);
	});

	test("a patch of more than 50 ops, or with a path over 512 characters, is refused", async () => {
		const op = { op: "test", path: "/elements/page/props/topic", value: "x" };
		const many = await send(
			"PATCH",
			"/study/topics/k8s-networking/page",
			JSON.stringify({ ops: Array.from({ length: 51 }, () => op) }),
		);
		expect(many.status).toBe(400);
		const long = await send(
			"PATCH",
			"/study/topics/k8s-networking/page",
			JSON.stringify({
				ops: [{ ...op, path: `/elements/${"a".repeat(512)}` }],
			}),
		);
		expect(long.status).toBe(400);
	});

	test("a study request body over 2 MB is refused as too large", async () => {
		const body = JSON.stringify({
			document: {
				root: "page",
				elements: { page: { x: "a".repeat(2_200_000) } },
			},
		});
		const response = await send(
			"PUT",
			"/study/topics/k8s-networking/page",
			body,
		);
		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
	});
});
