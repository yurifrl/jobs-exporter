// Run with: bun test ./scripts
// No provider is called. The recording runs in this process against a fake
// network that answers like Bright Data, behind the real plugin and the real
// provider host check.

import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	checkLimits,
	type Deps,
	fileStamp,
	parseOptions,
	record,
	UsageError,
} from "./record-fixture.ts";

const full = [
	"--plugin",
	"linkedin.brightdata",
	"--title",
	"staff engineer",
	"--location",
	"Brazil",
	"--remote",
	"only",
	"--cap",
	"5",
	"--max-age-days",
	"7",
];

function without(flag: string): string[] {
	const at = full.indexOf(flag);
	return [...full.slice(0, at), ...full.slice(at + 2)];
}

// ---- Arguments ----

test("parses a full command line", () => {
	expect(parseOptions(full)).toStrictEqual({
		mode: "record",
		plugin: "linkedin.brightdata",
		cap: 5,
		search: {
			identifier: "record-fixture",
			title: "staff engineer",
			location: "Brazil",
			remote: "only",
			maxAgeDays: 7,
		},
	});
});

test("location is optional", () => {
	const options = parseOptions(without("--location"));
	if (options === "help" || options.mode !== "record") {
		throw new Error("expected a record command");
	}
	expect("location" in options.search).toBe(false);
});

test("the cap is required and has no default", () => {
	expect(() => parseOptions(without("--cap"))).toThrow(/--cap is required/);
});

for (const flag of ["--plugin", "--title", "--remote", "--max-age-days"]) {
	test(`${flag} is required`, () => {
		expect(() => parseOptions(without(flag))).toThrow(UsageError);
	});
}

for (const bad of ["0", "-3", "2.5", "ten", "", "1e3", "51", "900000000000"]) {
	test(`refuses the cap "${bad}"`, () => {
		const args = [...without("--cap"), `--cap=${bad}`];
		expect(() => parseOptions(args)).toThrow(UsageError);
	});
}

test("accepts the largest cap, 50", () => {
	const options = parseOptions([...without("--cap"), "--cap", "50"]);
	if (options === "help" || options.mode !== "record") {
		throw new Error("expected a record command");
	}
	expect(options.cap).toBe(50);
});

for (const bad of ["0", "31", "100000"]) {
	test(`refuses the maximum age "${bad}"`, () => {
		const args = [...without("--max-age-days"), `--max-age-days=${bad}`];
		expect(() => parseOptions(args)).toThrow(/from 1 to 30/);
	});
}

test("checks the cap and age again where the request is built", () => {
	const search = {
		identifier: "n",
		title: "t",
		remote: "any" as const,
		maxAgeDays: 7,
	};
	expect(checkLimits(search, 50)).toBe(50);
	expect(() => checkLimits(search, 51)).toThrow(/from 1 to 50/);
	expect(() => checkLimits(search, 900000000000)).toThrow(/from 1 to 50/);
	expect(() => checkLimits({ ...search, maxAgeDays: 31 }, 5)).toThrow(/days/);
});

test("refuses an unknown remote option, flag or positional", () => {
	expect(() =>
		parseOptions([...without("--remote"), "--remote", "hybrid"]),
	).toThrow(/"only" or "any"/);
	expect(() => parseOptions([...full, "--yes"])).toThrow(UsageError);
	expect(() => parseOptions([...full, "extra"])).toThrow(UsageError);
});

test("--snapshot takes only --plugin", () => {
	expect(
		parseOptions(["--plugin", "linkedin.brightdata", "--snapshot", "s_ab-1"]),
	).toStrictEqual({
		mode: "resume",
		plugin: "linkedin.brightdata",
		providerRunId: "s_ab-1",
	});
	expect(() => parseOptions([...full, "--snapshot", "s_1"])).toThrow(
		/takes only --plugin/,
	);
	expect(() => parseOptions(["--plugin", "p", "--snapshot", "../x"])).toThrow(
		/provider run ID/,
	);
	expect(() => parseOptions(["--snapshot", "s_1"])).toThrow(/--plugin/);
});

test("--help", () => {
	expect(parseOptions(["--help"])).toBe("help");
});

test("fileStamp has no colons", () => {
	expect(fileStamp(new Date("2026-11-21T19:30:05.123Z"))).toBe(
		"2026-11-21T19-30-05Z",
	);
});

test("refuses to run when stdin is not a terminal, even with every argument and the word typed", () => {
	const script = path.join(import.meta.dirname, "record-fixture.ts");
	for (const args of [
		full,
		["--plugin", "linkedin.brightdata", "--snapshot", "s_1"],
	]) {
		const run = Bun.spawnSync([process.execPath, script, ...args], {
			stdin: new TextEncoder().encode("record\n"),
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, BRIGHTDATA_API_TOKEN: "" },
		});
		const stderr = run.stderr.toString();
		expect(run.exitCode).toBe(2);
		expect(stderr).toMatch(/refused/);
		expect(stderr).toMatch(/only from a terminal/);
		expect(run.stdout.toString()).toBe("");
	}
});

// ---- A whole recording, against a fake network ----

const TOKEN = "tok-secret-7d41";
const API = "https://api.brightdata.com/datasets/v3";

type Answer = Response | Error | (() => Response | Promise<Response>);
type Call = { method: string; url: string };

const folders: string[] = [];
afterAll(async () => {
	for (const folder of folders) await rm(folder, { recursive: true });
});

/**
 * Answers by route from queues: `trigger`, `progress` and `snapshot`. The
 * last answer of a queue repeats. Unrouted requests fail the test.
 */
async function setup(
	routes: { trigger?: Answer[]; progress?: Answer[]; snapshot?: Answer[] },
	overrides: Partial<Deps> = {},
) {
	const fixturesDir = await mkdtemp(path.join(tmpdir(), "record-fixture-"));
	folders.push(fixturesDir);
	const calls: Call[] = [];
	const out: string[] = [];
	const err: string[] = [];
	let clock = Date.parse("2026-11-21T12:00:00Z");
	const answer = async (queue: Answer[] | undefined): Promise<Response> => {
		const next = queue && queue.length > 1 ? queue.shift() : queue?.[0];
		if (next === undefined) throw new Error("no answer queued");
		if (next instanceof Error) throw next;
		if (typeof next === "function") return next();
		// bun-types types clone() as undici's Response; at runtime it is Bun's.
		return next.clone() as Response;
	};
	const deps: Deps = {
		env: { BRIGHTDATA_API_TOKEN: TOKEN },
		isTerminal: true,
		ask: async () => "record",
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		async fetch(input, init) {
			const url = String(input);
			calls.push({ method: init?.method ?? "GET", url });
			if (url.startsWith(`${API}/trigger?`)) return answer(routes.trigger);
			if (url.startsWith(`${API}/progress/`)) return answer(routes.progress);
			if (url.startsWith(`${API}/snapshot/`)) return answer(routes.snapshot);
			throw new Error(`unexpected request to ${url}`);
		},
		now: () => clock,
		sleep: async (ms) => {
			clock += ms;
		},
		fixturesDir,
		...overrides,
	};
	const folder = path.join(fixturesDir, "linkedin.brightdata");
	const files = async () => {
		try {
			return (await readdir(folder)).sort();
		} catch {
			return [];
		}
	};
	const meta = async () => {
		const name = (await files()).find((f) => f.endsWith(".meta.json"));
		if (!name) throw new Error("no sidecar was written");
		return JSON.parse(await readFile(path.join(folder, name), "utf8"));
	};
	const records = async () => {
		const name = (await files()).find(
			(f) => f.endsWith(".json") && !f.endsWith(".meta.json"),
		);
		if (!name) throw new Error("no records file was written");
		return JSON.parse(await readFile(path.join(folder, name), "utf8"));
	};
	return {
		deps,
		calls,
		files,
		meta,
		records,
		out: () => out.join(""),
		err: () => err.join(""),
		triggers: () => calls.filter((c) => c.url.startsWith(`${API}/trigger?`)),
	};
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status });
const RECORDS = [{ job_posting_id: "1" }, { job_posting_id: "2" }];

test("records: trigger, poll, download, files written", async () => {
	let sidecarDuringTrigger: unknown;
	const t = await setup({
		trigger: [
			async () => {
				// The sidecar must exist before the billed call is made.
				sidecarDuringTrigger = await t.meta();
				return json({ snapshot_id: "s_1" });
			},
		],
		progress: [json({ status: "running" }), json({ status: "ready" })],
		snapshot: [json(RECORDS)],
	});
	expect(await record(full, t.deps), t.err()).toBe(0);

	expect(t.triggers().length).toBe(1);
	expect(t.triggers()[0]?.method).toBe("POST");
	expect(String(t.triggers()[0]?.url)).toMatch(/limit_multiple_results=5/);
	expect({
		status: (sidecarDuringTrigger as { status: string }).status,
		id: (sidecarDuringTrigger as { providerRunId: unknown }).providerRunId,
	}).toStrictEqual({ status: "triggering", id: null });
	expect(await t.records()).toStrictEqual(RECORDS);
	const meta = await t.meta();
	expect(meta.status).toBe("ok");
	expect(meta.providerRunId).toBe("s_1");
	expect(meta.cap).toBe(5);
	expect(meta.recordCount).toBe(2);
	expect(meta.capHit).toBe(false);
	expect(meta.triggerResponse).toStrictEqual({
		status: 200,
		body: '{"snapshot_id":"s_1"}',
	});
	expect((await t.files()).length).toBe(2);
	expect(JSON.stringify(meta)).not.toMatch(new RegExp(TOKEN));
});

test("a trigger answer without a run ID is kept in the sidecar and the error", async () => {
	const t = await setup({
		trigger: [json({ id: "s_elsewhere", echo: `Bearer ${TOKEN}` })],
	});
	expect(await record(full, t.deps)).toBe(1);

	const meta = await t.meta();
	expect(meta.status).toBe("trigger failed");
	expect(meta.providerRunId).toBe(null);
	expect(meta.triggerResponse.status).toBe(200);
	expect(meta.triggerResponse.body).toMatch(/s_elsewhere/);
	expect(meta.triggerResponse.body).toMatch(/\[token removed\]/);
	expect(meta.error).toMatch(/no snapshot_id.*s_elsewhere/);
	expect(t.err()).toMatch(/s_elsewhere/);
	expect(t.err()).toMatch(/Check its dashboard before triggering again/);
	expect(JSON.stringify(meta) + t.err()).not.toMatch(new RegExp(TOKEN));
	expect(t.calls.length, "no polling after a failed trigger").toBe(1);
});

test("an in-between or unknown status keeps polling until ready", async () => {
	const t = await setup({
		trigger: [json({ snapshot_id: "s_1" })],
		progress: [
			json({ status: "closing" }),
			json({ status: "mystery" }),
			json({ status: "ready" }),
		],
		snapshot: [json(RECORDS)],
	});
	expect(await record(full, t.deps), t.err()).toBe(0);
	// Both read as still running: not a failed poll.
	expect(t.out()).not.toMatch(/Poll failed/);
	expect((await t.meta()).status).toBe("ok");
});

test("a 503 or a network error while polling keeps polling until ready", async () => {
	const t = await setup({
		trigger: [json({ snapshot_id: "s_1" })],
		progress: [
			new Response("busy", { status: 503 }),
			new TypeError("fetch failed"),
			json({ status: "ready" }),
		],
		snapshot: [json(RECORDS)],
	});
	expect(await record(full, t.deps), t.err()).toBe(0);
	expect(t.out()).toMatch(/HTTP 503/);
	expect(t.out()).toMatch(/no answer \(fetch failed\)/);
	expect(t.triggers().length).toBe(1);
	expect(await t.records()).toStrictEqual(RECORDS);
});

test("--snapshot polls and downloads without triggering", async () => {
	const t = await setup({
		progress: [json({ status: "running" }), json({ status: "ready" })],
		snapshot: [json(RECORDS)],
	});
	const code = await record(
		["--plugin", "linkedin.brightdata", "--snapshot", "s_old"],
		t.deps,
	);
	expect(code, t.err()).toBe(0);
	expect(t.triggers().length).toBe(0);
	expect(t.calls.every((c) => c.url.includes("/s_old"))).toBe(true);
	const meta = await t.meta();
	expect(meta.mode).toBe("resume");
	expect(meta.providerRunId).toBe("s_old");
	expect(meta.status).toBe("ok");
	expect(await t.records()).toStrictEqual(RECORDS);
});

test("an explicit failed status ends polling", async () => {
	const t = await setup({
		trigger: [json({ snapshot_id: "s_1" })],
		progress: [json({ status: "failed", error_message: "No data found" })],
	});
	expect(await record(full, t.deps)).toBe(1);
	const meta = await t.meta();
	expect(meta.status).toBe("failed");
	expect(meta.failure).toBe("No data found");
});

test("a run still running at the deadline points at --snapshot", async () => {
	const t = await setup({
		trigger: [json({ snapshot_id: "s_1" })],
		progress: [json({ status: "running" })],
	});
	expect(await record(full, t.deps)).toBe(1);
	expect((await t.meta()).status).toBe("timed out while polling");
	expect(t.err()).toMatch(/--plugin linkedin\.brightdata --snapshot s_1/);
	expect(t.triggers().length).toBe(1);
});

test("a refused poll stops, keeps the run ID and points at --snapshot", async () => {
	const t = await setup({
		trigger: [json({ snapshot_id: "s_1" })],
		progress: [new Response("Unauthorized", { status: 401 })],
	});
	expect(await record(full, t.deps)).toBe(1);
	const meta = await t.meta();
	expect(meta.status).toBe("poll refused");
	expect(meta.providerRunId).toBe("s_1");
	expect(t.err()).toMatch(/--snapshot s_1/);
});

test("a failed download keeps the run ID and points at --snapshot", async () => {
	const t = await setup({
		trigger: [json({ snapshot_id: "s_1" })],
		progress: [json({ status: "ready" })],
		snapshot: [new Response("oops", { status: 500 })],
	});
	expect(await record(full, t.deps)).toBe(1);
	expect((await t.meta()).status).toBe("download failed");
	expect(t.err()).toMatch(/--snapshot s_1/);
});

test("sends nothing and writes nothing without the typed word", async () => {
	const t = await setup({}, { ask: async () => "yes" });
	expect(await record(full, t.deps)).toBe(2);
	expect(t.calls).toStrictEqual([]);
	expect(await t.files()).toStrictEqual([]);
});

test("sends nothing and leaves no file without the token", async () => {
	const t = await setup({}, { env: {} });
	expect(await record(full, t.deps)).toBe(2);
	expect(t.err()).toMatch(/BRIGHTDATA_API_TOKEN is not set.*Nothing was sent/);
	expect(t.calls).toStrictEqual([]);
	expect(await t.files()).toStrictEqual([]);
});

test("--snapshot sends nothing and leaves no file without the token", async () => {
	const t = await setup({}, { env: {} });
	const code = await record(
		["--plugin", "linkedin.brightdata", "--snapshot", "s_old"],
		t.deps,
	);
	expect(code).toBe(2);
	expect(t.err()).toMatch(/BRIGHTDATA_API_TOKEN is not set.*Nothing was sent/);
	expect(t.calls).toStrictEqual([]);
	expect(await t.files()).toStrictEqual([]);
});

test("sends nothing without a terminal", async () => {
	const t = await setup({}, { isTerminal: false });
	expect(await record(full, t.deps)).toBe(2);
	expect(t.calls).toStrictEqual([]);
	expect(await t.files()).toStrictEqual([]);
});

test("refuses a cap over 50 before anything else", async () => {
	const t = await setup({});
	const code = await record([...without("--cap"), "--cap", "51"], t.deps);
	expect(code).toBe(2);
	expect(t.err()).toMatch(/--cap must be a whole number from 1 to 50/);
	expect(t.calls).toStrictEqual([]);
});
