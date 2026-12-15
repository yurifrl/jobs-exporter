// `ax.ts` against the fake ax: the server setting and the transport retries.

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { axEnvironment, createAx, TRANSPORT } from "./ax.ts";

const FAKE_AX = path.resolve(import.meta.dirname, "../test/fake-ax.ts");

describe("ax", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(path.join(tmpdir(), "ax-test-"));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	const servers = async () =>
		(await readFile(path.join(dir, "servers.log"), "utf8")).trim().split("\n");

	const contexts = async () =>
		(await readFile(path.join(dir, "contexts.log"), "utf8")).trim().split("\n");

	function ax(
		server: string | null,
		env: Record<string, string> = {},
		context: string | null = "fake",
	) {
		return createAx({
			path: FAKE_AX,
			context,
			server,
			env: { ...process.env, FAKE_AX_DIR: dir, ...env },
			pauseMs: () => 10,
		});
	}

	it("names AX_SERVER on every call when it is set", async () => {
		const withServer = ax("http://ax.example:18080");
		await withServer.run(["get", "tasks"]);
		await withServer.stream(["get", "tasks"], { onLine: () => {} });
		expect(await servers()).toEqual([
			"http://ax.example:18080",
			"http://ax.example:18080",
		]);
	});

	it("names no server when it is unset", async () => {
		await ax(null).run(["get", "tasks"]);
		expect(await servers()).toEqual(["-"]);
	});

	it("names the kube context when it is set, and none in the cluster", async () => {
		await ax(null).run(["get", "tasks"]);
		await ax(null, {}, null).run(["get", "tasks"]);
		await ax("http://ax.example:18080", {}, null).stream(["get", "tasks"], {
			onLine: () => {},
		});
		expect(await contexts()).toEqual(["fake", "-", "-"]);
		expect(await servers()).toEqual(["-", "-", "http://ax.example:18080"]);
	});

	it("retries when ax ssh's port-forward to the router does not open", async () => {
		const out = await ax(null, { FAKE_AX_FAIL: "router" }).run([
			"get",
			"tasks",
		]);
		expect(out).toContain("NAME");
		expect(await servers()).toHaveLength(2);
	});

	it("counts the router's errors as transport errors", () => {
		expect(
			TRANSPORT.test("timed out waiting for port-forward to svc/atenet-router"),
		).toBe(true);
		expect(
			TRANSPORT.test("Service atenet-router does not have a service port 80"),
		).toBe(true);
		expect(
			TRANSPORT.test(
				'fetching task "exporter-test-5": rpc error: code = DeadlineExceeded desc = context deadline exceeded while waiting for connections to become ready',
			),
		).toBe(true);
		expect(TRANSPORT.test("no worker has room for the actor")).toBe(false);
	});

	it("keeps AX_SERVER and drops proxy variables", () => {
		expect(
			axEnvironment({
				AX_SERVER: "http://ax.example:18080",
				HTTPS_PROXY: "http://proxy",
				no_proxy: "x",
				HOME: "/home",
			}),
		).toEqual({ AX_SERVER: "http://ax.example:18080", HOME: "/home" });
	});
});
