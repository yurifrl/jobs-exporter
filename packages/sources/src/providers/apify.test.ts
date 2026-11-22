import { describe, expect, it } from "vitest";
import type { FetchLike } from "../http.ts";
import {
	ApifyError,
	apifyAuth,
	buildRunRequest,
	downloadRun,
	PAGE_SIZE,
	pollRun,
	startRun,
} from "./apify.ts";

const TOKEN = "apify_api_test_7c1d";

type Call = { url: URL; init: RequestInit };

/** A stand-in for the network: records each call and answers from a queue. */
function fake(...answers: (Response | Error)[]) {
	const calls: Call[] = [];
	const send: FetchLike = async (input, init) => {
		calls.push({ url: new URL(input), init: init ?? {} });
		const answer = answers.shift();
		if (answer === undefined) throw new Error("no answer queued");
		if (answer instanceof Error) throw answer;
		return answer;
	};
	return { calls, auth: { token: TOKEN, fetch: send } };
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status });
}

async function caught(promise: Promise<unknown>): Promise<ApifyError> {
	try {
		await promise;
	} catch (error) {
		expect(error).toBeInstanceOf(ApifyError);
		return error as ApifyError;
	}
	throw new Error("expected a rejection");
}

async function collect(items: AsyncIterable<unknown>): Promise<unknown[]> {
	const all: unknown[] = [];
	for await (const item of items) all.push(item);
	return all;
}

const args = {
	actorId: "someone~some-actor",
	input: { query: "staff engineer", maxResults: 5 },
	maxItems: 5,
};

describe("buildRunRequest", () => {
	it("puts the cap in maxItems and the input in the body, with no token", () => {
		expect(buildRunRequest(args)).toEqual({
			method: "POST",
			url: "https://api.apify.com/v2/acts/someone~some-actor/runs?maxItems=5",
			body: { query: "staff engineer", maxResults: 5 },
		});
	});

	it("refuses a bad actor ID and a bad cap", () => {
		expect(() => buildRunRequest({ ...args, actorId: "../x" })).toThrow(
			/not an actor ID/,
		);
		expect(() => buildRunRequest({ ...args, maxItems: 0 })).toThrow(
			/whole number/,
		);
	});
});

describe("startRun", () => {
	it("sends the documented request and returns the run ID", async () => {
		const { calls, auth } = fake(
			jsonResponse({ data: { id: "run_1", status: "READY" } }, 201),
		);
		expect(await startRun(args, auth)).toBe("run_1");
		const call = calls[0] as Call;
		expect(call.url.href).toBe(
			"https://api.apify.com/v2/acts/someone~some-actor/runs?maxItems=5",
		);
		expect(call.init.method).toBe("POST");
		expect(call.init.headers).toMatchObject({
			Authorization: `Bearer ${TOKEN}`,
			"Content-Type": "application/json",
		});
		expect(JSON.parse(String(call.init.body))).toEqual(args.input);
		expect(call.url.search).not.toContain(TOKEN);
	});

	it("reports an error answer without the token", async () => {
		const { auth } = fake(
			jsonResponse(
				{ error: { type: "invalid-token", message: `bad ${TOKEN}` } },
				401,
			),
		);
		const error = await caught(startRun(args, auth));
		expect(error.status).toBe(401);
		expect(error.message).toMatch(/HTTP 401/);
		expect(error.message).not.toContain(TOKEN);
	});

	it("fails when the answer has no run ID", async () => {
		const { auth } = fake(jsonResponse({ data: {} }, 201));
		expect((await caught(startRun(args, auth))).message).toMatch(/no data.id/);
	});

	it("reports no answer without the token", async () => {
		const { auth } = fake(new Error(`socket closed ${TOKEN}`));
		const error = await caught(startRun(args, auth));
		expect(error.status).toBe(0);
		expect(error.message).not.toContain(TOKEN);
	});
});

describe("pollRun", () => {
	it.each([
		["READY", "running"],
		["RUNNING", "running"],
		["TIMING-OUT", "running"],
		["ABORTING", "running"],
		["SUCCEEDED", "ready"],
		["TIMED-OUT", "ready"],
	])("maps %s to %s", async (status, expected) => {
		const { calls, auth } = fake(jsonResponse({ data: { status } }));
		expect((await pollRun("run_1", auth)).status).toBe(expected);
		expect((calls[0] as Call).url.href).toBe(
			"https://api.apify.com/v2/actor-runs/run_1",
		);
	});

	it("gives the status message of a failed run", async () => {
		const { auth } = fake(
			jsonResponse({ data: { status: "FAILED", statusMessage: "blocked" } }),
		);
		expect(await pollRun("run_1", auth)).toEqual({
			status: "failed",
			reason: "the Apify run failed: blocked",
		});
	});

	it("fails on an unknown status", async () => {
		const { auth } = fake(jsonResponse({ data: { status: "WEIRD" } }));
		expect((await caught(pollRun("run_1", auth))).message).toMatch(
			/unknown status/,
		);
	});
});

describe("downloadRun", () => {
	it("reads the run's dataset page by page until a short page", async () => {
		const full = Array.from({ length: PAGE_SIZE }, (_, i) => ({ i }));
		const { calls, auth } = fake(
			jsonResponse({ data: { status: "SUCCEEDED", defaultDatasetId: "ds_1" } }),
			jsonResponse(full),
			jsonResponse([{ i: PAGE_SIZE }]),
		);
		const items = await collect(downloadRun("run_1", auth));
		expect(items).toHaveLength(PAGE_SIZE + 1);
		expect(calls.map((c) => c.url.href)).toEqual([
			"https://api.apify.com/v2/actor-runs/run_1",
			`https://api.apify.com/v2/datasets/ds_1/items?format=json&clean=true&offset=0&limit=${PAGE_SIZE}`,
			`https://api.apify.com/v2/datasets/ds_1/items?format=json&clean=true&offset=${PAGE_SIZE}&limit=${PAGE_SIZE}`,
		]);
	});

	it("fails when the run has no dataset or the answer is not an array", async () => {
		const none = fake(jsonResponse({ data: { status: "SUCCEEDED" } }));
		expect(
			(await caught(collect(downloadRun("run_1", none.auth)))).message,
		).toMatch(/no default dataset/);
		const notArray = fake(
			jsonResponse({ data: { defaultDatasetId: "ds_1" } }),
			jsonResponse({ items: [] }),
		);
		expect(
			(await caught(collect(downloadRun("run_1", notArray.auth)))).message,
		).toMatch(/JSON array/);
	});
});

describe("apifyAuth", () => {
	it("names the plugin and the variable when the token is missing", () => {
		expect(() => apifyAuth("x.apify", { env: {} })).toThrow(
			"x.apify: APIFY_TOKEN is not set",
		);
		expect(() => apifyAuth("x.apify", { env: { APIFY_TOKEN: " " } })).toThrow(
			/APIFY_TOKEN is not set/,
		);
		expect(apifyAuth("x.apify", { env: { APIFY_TOKEN: "t" } })).toEqual({
			token: "t",
		});
	});
});
